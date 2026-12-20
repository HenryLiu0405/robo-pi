import { closeSync, existsSync, type FSWatcher, openSync, readdirSync, readSync, statSync, watch } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
	buildTrial,
	isObject,
	type JsonObject,
	locateEvidence,
	num,
	type Outcome,
	obj,
	readJson,
	readOutcome,
	sessionFile,
	str,
	type Trial,
	type TrialRows,
} from "./trial.ts";

/**
 * A trial read while it runs. The same evidence files as replay, tailed as they grow: each JSONL file is read from
 * where the last read stopped, so a long trial costs only its new rows. Anything the view shows comes from those files
 * or from the trial's own settings (config.json, job.json, manifest.json); a value the files do not hold is null.
 */

/** A used amount against its limit. Either side is null when the trial's files do not record it. */
export interface Gauge {
	used: number | null;
	limit: number | null;
}

export interface LiveBudgets {
	/** Control steps the simulator ran, against spec.max_control_steps or control_steps_left. */
	controlSteps: Gauge;
	/** Images in the latest model request, against the profile's max_images. */
	images: Gauge;
	/** Input tokens of the latest model request, against the profile's max_input_tokens. */
	inputTokens: Gauge;
	/** The cutoff in seconds. Time used depends on the clock, so the screen works it out from startedAt. */
	wallClock: { limit: number | null; startedAt: number | null; endedAt: number | null };
	/** Resets left and allowed in this episode. */
	resets: { left: number | null; total: number | null };
}

export interface LiveView {
	/** The directory the user asked to watch. */
	directory: string;
	/** The trial's evidence directory, or null while the trial has not written one yet. */
	evidence: string | null;
	/** The trial so far, or null while waiting for its first files. */
	trial: Trial | null;
	/** The harness wrote its result or the verifier scored the trial. */
	finished: boolean;
	/** Pi reported agent_settled in rpc-events.jsonl: the model is done and the harness is wrapping up. */
	settled: boolean;
	/** The Python cell that has started but not finished, with its start in Unix seconds when known. */
	running: { cell: number; since: number | null } | null;
	/** "evaluation" or "regression" from the trial's settings, when recorded. */
	trialKind: string | null;
	budgets: LiveBudgets;
}

/** What a live screen reads from: a watcher on a running trial, or one fed by the fixture player in dev mode. */
export interface LiveFeed {
	/** Read what changed. Returns a new view when anything did, undefined otherwise. Throws when the directory is gone. */
	refresh(): LiveView | undefined;
	/** The current time in Unix seconds: the real clock, or the player's clock in dev mode. */
	now(): number;
	/** Call back when the files change, so the host can refresh before its next poll. */
	watch(onChange: () => void): void;
	dispose(): void;
}

/** A JSONL file read from where the last read stopped. A partial last line waits until its writer finishes it. */
class JsonlTail {
	readonly rows: JsonObject[] = [];
	private readonly path: string;
	private offset = 0;
	private pending = Buffer.alloc(0);

	constructor(path: string) {
		this.path = path;
	}

	/** Read appended bytes and return true when new rows arrived. A file that shrank was rewritten: start over. */
	read(): boolean {
		let size: number;
		try {
			size = statSync(this.path).size;
		} catch {
			return false;
		}
		if (size < this.offset) {
			this.rows.length = 0;
			this.offset = 0;
			this.pending = Buffer.alloc(0);
		}
		if (size === this.offset) return false;
		const chunk = Buffer.alloc(size - this.offset);
		const fd = openSync(this.path, "r");
		try {
			readSync(fd, chunk, 0, chunk.length, this.offset);
		} finally {
			closeSync(fd);
		}
		this.offset = size;
		// Split on the newline byte so a multi-byte character cut by the writer is decoded once it is whole.
		const bytes = Buffer.concat([this.pending, chunk]);
		const end = bytes.lastIndexOf(0x0a);
		this.pending = end < 0 ? bytes : bytes.subarray(end + 1);
		const before = this.rows.length;
		const lines = end < 0 ? [] : bytes.subarray(0, end).toString("utf8").split("\n");
		for (const line of lines) this.push(line);
		if (this.pending.length && this.push(this.pending.toString("utf8"))) this.pending = Buffer.alloc(0);
		return this.rows.length > before;
	}

	private push(line: string): boolean {
		if (!line.trim()) return false;
		try {
			const value: unknown = JSON.parse(line);
			if (!isObject(value)) return false;
			this.rows.push(value);
			return true;
		} catch {
			return false;
		}
	}
}

/** A JSON file read again only when its size or modification time changes. */
class JsonFile {
	value: unknown;
	private readonly path: string;
	private stamp = "";

	constructor(path: string) {
		this.path = path;
	}

	read(): boolean {
		let stamp = "";
		try {
			const stat = statSync(this.path);
			stamp = `${stat.size}:${stat.mtimeMs}`;
		} catch {
			stamp = "";
		}
		if (stamp === this.stamp) return false;
		this.stamp = stamp;
		this.value = stamp ? readJson(this.path) : undefined;
		return true;
	}
}

const FILES = {
	cells: "resources/repl-cells.jsonl",
	calls: "resources/tool-calls.jsonl",
	actions: "resources/repl-actions.jsonl",
	receipts: "resources/receipts.jsonl",
	observations: "resources/observations.jsonl",
	resources: "resources/resources.jsonl",
	requests: "model-requests.jsonl",
	rpc: "rpc-events.jsonl",
} as const;

type Tailed = keyof typeof FILES;

/**
 * Where a live trial keeps its evidence. Besides the layouts replay accepts, a Harbor job or 'prepare --output'
 * directory works before its trial exists: the newest trial below it with agent/pi-embodied/ is used once it appears.
 * Returns null while there is nothing to read yet.
 */
export function locateLive(directory: string): { root: string; evidence: string; verifier: string } | null {
	const root = resolve(directory);
	if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`Not a directory: ${directory}`);
	const found = (path: string) => {
		try {
			const located = locateEvidence(path);
			return { root: path, ...located };
		} catch {
			return null;
		}
	};
	const direct = found(root);
	if (direct) return direct;
	const candidates: { path: string; time: number }[] = [];
	const scan = (path: string, depth: number) => {
		let names: string[];
		try {
			names = readdirSync(path);
		} catch {
			return;
		}
		for (const name of names) {
			const child = join(path, name);
			if (!statSync(child, { throwIfNoEntry: false })?.isDirectory()) continue;
			const harbor = join(child, "agent", "pi-embodied");
			if (existsSync(harbor)) candidates.push({ path: child, time: statSync(harbor).mtimeMs });
			else if (depth > 1) scan(child, depth - 1);
		}
	};
	scan(root, 3);
	const newest = candidates.sort((a, b) => b.time - a.time)[0];
	return newest ? found(newest.path) : null;
}

interface Settings {
	profile: JsonObject;
	cutoff: number | null;
	trialKind: string | null;
	task: string | null;
}

/**
 * The model profile, cutoff, kind and task the trial was prepared with. A Harbor trial has config.json with the
 * agent's kwargs; a 'prepare --output' directory has job.json and manifest.json a few levels above the trial.
 */
function readSettings(root: string): Settings {
	const settings: Settings = { profile: {}, cutoff: null, trialKind: null, task: null };
	let directory = root;
	for (let level = 0; level < 4; level++) {
		for (const name of ["config.json", "job.json", "manifest.json"]) {
			const file = obj(readJson(join(directory, name)));
			const agents = Array.isArray(file.agents) ? file.agents : [];
			const kwargs = obj(obj(file.agent).kwargs ?? obj(agents[0]).kwargs);
			const manifest = name === "manifest.json" ? file : obj(kwargs.manifest);
			const profile = { ...obj(manifest.model), ...obj(kwargs.profile) };
			settings.profile = { ...profile, ...settings.profile };
			settings.cutoff ??= num(kwargs.cutoff_seconds) ?? num(manifest.cutoff_seconds);
			settings.trialKind ??= str(manifest.trial_kind);
			settings.task ??= str(kwargs.task) ?? str(manifest.task);
		}
		const parent = dirname(directory);
		if (parent === directory) break;
		directory = parent;
	}
	return settings;
}

function last<T>(rows: readonly T[], pick: (row: T) => number | null): number | null {
	for (let index = rows.length - 1; index >= 0; index--) {
		const value = pick(rows[index]!);
		if (value !== null) return value;
	}
	return null;
}

/** Budgets from the rows so far. Each value names its source field; none is estimated. */
export function liveBudgets(rows: TrialRows, settings: Settings, trial: Trial, finished: boolean): LiveBudgets {
	const feedback = (row: JsonObject) => obj(row.feedback);
	const meta = (row: JsonObject) => obj(row.meta);
	const spec = obj(rows.observations.findLast((row) => isObject(row.spec))?.spec);
	const budget = obj(spec.budget);
	const steps = rows.receipts.map((row) => num(feedback(row).control_steps)).filter((value) => value !== null);
	const stepsUsed = steps.length
		? Math.max(...steps)
		: (last(rows.observations, (row) => num(meta(row).control_steps)) ??
			num(obj(rows.harness.public_status).control_steps));
	const stepsLeft = rows.receipts.findLast((row) => num(feedback(row).control_steps_left) !== null);
	const stepsLimit =
		num(spec.max_control_steps) ??
		(stepsLeft
			? (num(feedback(stepsLeft).control_steps) ?? 0) + (num(feedback(stepsLeft).control_steps_left) ?? 0)
			: null);
	const usage = (row: JsonObject) => obj(row.usage);
	const clock = rows.receipts.findLast(
		(row) => num(feedback(row).time_s) !== null && num(feedback(row).time_left_s) !== null,
	);
	const resetsTotal = num(budget.reset);
	const resetsDone = rows.receipts.filter(
		(row) => str(row.operation)?.replace(/^\//, "") === "reset" && str(row.status) === "completed",
	).length;
	const resetsLeft =
		last(rows.receipts, (row) => num(feedback(row).resets_left)) ??
		last(rows.observations, (row) => num(meta(row).resets_left)) ??
		(resetsTotal === null ? null : Math.max(0, resetsTotal - resetsDone));
	return {
		controlSteps: { used: stepsUsed, limit: stepsLimit },
		images: {
			used: last(rows.requests, (row) => num(row.images_sent)),
			limit: num(settings.profile.max_images) ?? last(rows.cells, (row) => num(row.image_limit)),
		},
		inputTokens: {
			used: last(
				rows.requests,
				(row) => num(usage(row).input_tokens) ?? num(usage(row).promptTokenCount) ?? num(usage(row).input),
			),
			limit: num(settings.profile.max_input_tokens),
		},
		wallClock: {
			limit:
				settings.cutoff ??
				num(budget.wall_clock_s) ??
				(clock ? (num(feedback(clock).time_s) ?? 0) + (num(feedback(clock).time_left_s) ?? 0) : null),
			startedAt: trial.startedAt,
			endedAt:
				finished && trial.startedAt !== null && trial.durationSeconds !== null
					? trial.startedAt + trial.durationSeconds
					: null,
		},
		resets: { left: resetsLeft, total: resetsTotal },
	};
}

const NO_BUDGETS: LiveBudgets = {
	controlSteps: { used: null, limit: null },
	images: { used: null, limit: null },
	inputTokens: { used: null, limit: null },
	wallClock: { limit: null, startedAt: null, endedAt: null },
	resets: { left: null, total: null },
};

/** Tails one trial directory. refresh() is cheap when nothing changed: a stat per file. */
export class TrialWatcher implements LiveFeed {
	private readonly directory: string;
	private readonly clock: () => number;
	private located: { root: string; evidence: string; verifier: string } | null = null;
	private tails = new Map<Tailed, JsonlTail>();
	private session: JsonlTail | null = null;
	private harness: JsonFile | null = null;
	private settings: Settings | null = null;
	private outcome?: Outcome;
	private watcher: FSWatcher | undefined;
	private first = true;

	constructor(directory: string, clock: () => number = () => Date.now() / 1000) {
		this.directory = resolve(directory);
		this.clock = clock;
	}

	now(): number {
		return this.clock();
	}

	refresh(): LiveView | undefined {
		let first = this.first;
		this.first = false;
		if (!this.located) {
			this.located = locateLive(this.directory);
			if (!this.located) return first ? this.view(null) : undefined;
			for (const [key, file] of Object.entries(FILES) as [Tailed, string][]) {
				this.tails.set(key, new JsonlTail(join(this.located.evidence, file)));
			}
			this.harness = new JsonFile(join(this.located.evidence, "harness-result.json"));
			first = true;
		}
		const located = this.located;
		if (!this.session) {
			const file = sessionFile(located.evidence);
			if (file) this.session = new JsonlTail(file);
		}
		let changed = first;
		for (const tail of this.tails.values()) changed = tail.read() || changed;
		if (this.session) changed = this.session.read() || changed;
		if (this.harness?.read()) changed = true;
		const outcome = readOutcome(located.verifier, obj(this.harness?.value));
		if (outcome.rawReward !== this.outcome?.rawReward || outcome.reason !== this.outcome?.reason) changed = true;
		this.outcome = outcome;
		if (!changed) return undefined;
		this.settings = readSettings(located.root);
		return this.view(located);
	}

	watch(onChange: () => void): void {
		try {
			this.watcher = watch(this.directory, { recursive: true }, () => onChange());
			this.watcher.on("error", () => this.watcher?.close());
		} catch {
			// Polling alone still picks up every change.
		}
	}

	dispose(): void {
		this.watcher?.close();
		this.watcher = undefined;
	}

	private view(located: { root: string; evidence: string } | null): LiveView {
		const base = { directory: this.directory, evidence: located?.evidence ?? null, trialKind: null };
		if (!located) {
			return { ...base, trial: null, finished: false, settled: false, running: null, budgets: NO_BUDGETS };
		}
		const rows = (key: Tailed) => this.tails.get(key)?.rows ?? [];
		const harness = obj(this.harness?.value);
		const trialRows: TrialRows = {
			harness,
			session: this.session?.rows ?? null,
			cells: rows("cells"),
			calls: rows("calls"),
			actions: rows("actions"),
			receipts: rows("receipts"),
			observations: rows("observations"),
			resources: rows("resources"),
			requests: rows("requests"),
			outcome: this.outcome,
			reward: this.outcome?.rawReward ?? null,
		};
		const finished =
			str(harness.termination) !== null || trialRows.reward !== null || this.outcome?.status === "ERROR";
		const built = buildTrial(this.directory, located.evidence, trialRows, [], { pending: !finished });
		const settings = this.settings ?? { profile: {}, cutoff: null, trialKind: null, task: null };
		const trial: Trial = {
			...built,
			name:
				located.root === located.evidence && basename(located.evidence) === "pi-embodied"
					? basename(dirname(dirname(located.evidence)))
					: basename(located.root),
			task: built.task ?? settings.task,
			model:
				built.model ??
				str(settings.profile.model) ??
				rows("requests")
					.map((row) => str(row.model))
					.findLast((model) => model !== null) ??
				null,
		};
		const rpc = rows("rpc");
		const starts = rpc.filter((event) => event.type === "tool_execution_start").length;
		const ends = rpc.filter((event) => event.type === "tool_execution_end").length;
		const pending = finished ? undefined : trial.cells.findLast((cell) => cell.status === "running");
		const step = pending ? trial.steps.find((each) => each.kind === "cell" && each.cell === pending.cell) : undefined;
		const executing = !rpc.length || starts > ends;
		return {
			...base,
			trialKind: settings.trialKind ?? str(harness.trial_kind),
			trial,
			finished,
			settled: rpc.some((event) => event.type === "agent_settled"),
			running:
				pending && executing
					? {
							cell: pending.cell,
							since: trial.startedAt !== null && step?.at != null ? trial.startedAt + step.at : null,
						}
					: null,
			budgets: liveBudgets(trialRows, settings, trial, finished),
		};
	}
}
