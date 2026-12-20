import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

/**
 * A trial directory turned into one model the screens can render. It reads the files pi_embodied writes
 * (trial.py, repl.py, tools.py, robot.py, resources.py, gateway.py) and Pi's session JSONL. Every file is
 * optional: a 'python -m pi_embodied local' run has no session, receipts or verifier, and the model says so.
 */

export type JsonObject = Record<string, unknown>;

export interface ToolCall {
	tool: string;
	callId: string | null;
	parentCallId: string | null;
	cell: number | null;
	source: string | null;
	version: string | null;
	isError: boolean;
	operation?: string;
	requestId?: string;
	proposalId?: string;
	arguments?: JsonObject;
	/** Resource ID of the saved output of an external Tool. */
	output?: string;
	/** The saved output itself, when its resource file is present. */
	outputValue?: unknown;
}

export interface Action {
	operation: string;
	/** "action" moves the robot, "observe" only reads sensors. */
	effect: string | null;
	callId: string | null;
	requestId: string | null;
	status: string;
	actionType: string | null;
	proposalId: string | null;
	submittedRows: number[][];
	feedback: JsonObject;
	eeResidual: JsonObject | null;
	before: string | null;
	after: string | null;
}

export interface Receipt {
	requestId: string;
	tool: string;
	operation: string;
	status: string;
	effect: string | null;
	at: number | null;
	feedback: JsonObject;
	observation: string | null;
	error: string | null;
}

export interface Frame {
	camera: string;
	observation: string | null;
	/** PNG or JPEG file inside the trial directory. */
	path?: string;
	/** Inline [row][column][r, g, b] pixels, as in a recorded observation.json. */
	rgb?: number[][][];
}

export interface Observation {
	id: string;
	requestId: string | null;
	capturedAt: number | null;
	frames: Frame[];
	/** Measured TCP position in metres, from tcp_*, eef_* or eef_right_* in the observation's proprioception. */
	tcp: number[] | null;
}

export interface Cell {
	cell: number;
	code: string | null;
	status: string;
	stdout: string;
	stderr: string;
	error: string | null;
	elapsedSeconds: number | null;
	tools: Record<string, { calls: number; errors: number }>;
	methods: string[];
	actions: Action[];
	toolCalls: ToolCall[];
}

export type Step =
	| { kind: "think"; text: string; at: number | null }
	| { kind: "say"; text: string; at: number | null }
	| { kind: "cell"; cell: number; at: number | null }
	| { kind: "verifier"; reward: number; passed: boolean; at: number | null };

export interface Trial {
	name: string;
	directory: string;
	evidenceDirectory: string;
	/** A Harbor setup failure is still a trial, even if no model session started. */
	kind: "trial" | "local";
	synthetic: boolean;
	task: string | null;
	model: string | null;
	termination: string | null;
	outcome: Outcome;
	/** Only valid verifier scores are used by the timeline and counters. */
	reward: number | null;
	durationSeconds: number | null;
	inputTokens: number | null;
	steps: Step[];
	cells: Cell[];
	receipts: Record<string, Receipt>;
	observations: Record<string, Observation>;
	/** The recording a local run mounted as workspace/observation.json. */
	recordedFrame: Frame | null;
	tools: string[];
	/** Unix seconds of the first session entry, when the trial has a session. */
	startedAt: number | null;
	/** False for trials written before resources/tool-calls.jsonl existed; Tool use then comes from cell counts. */
	toolCallsRecorded: boolean;
	/** Evidence files that were not found. Screens use this to explain empty panes. */
	missing: string[];
}

export function isObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

export function num(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function obj(value: unknown): JsonObject {
	return isObject(value) ? value : {};
}

export function readJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

/** Read a JSONL file, skipping lines that do not parse, as an interrupted writer can leave a partial last line. */
function readJsonl(path: string): JsonObject[] {
	if (!existsSync(path)) return [];
	const rows: JsonObject[] = [];
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const value: unknown = JSON.parse(line);
			if (isObject(value)) rows.push(value);
		} catch {
			// Partial line.
		}
	}
	return rows;
}

function isDirectory(path: string): boolean {
	return existsSync(path) && statSync(path).isDirectory();
}

/** Accept a Harbor trial directory, its agent/pi-embodied output, or a 'local --output' directory. */
export function locateEvidence(directory: string): { evidence: string; verifier: string } {
	const root = resolve(directory);
	if (!isDirectory(root)) throw new Error(`Not a directory: ${directory}`);
	const harbor = join(root, "agent", "pi-embodied");
	const result = obj(readJson(join(root, "result.json")));
	const verifier = join(root, "verifier");
	if (isDirectory(harbor)) return { evidence: harbor, verifier };
	if (existsSync(join(root, "exception.txt")) || isDirectory(verifier) || result.trial_name || result.exception_info) {
		return { evidence: existsSync(join(root, "harness-result.json")) ? root : harbor, verifier };
	}
	const known = ["resources", "sessions", "harness-result.json", "rpc-events.jsonl", "tools.json"];
	if (known.some((name) => existsSync(join(root, name)))) {
		const nested = basename(root) === "pi-embodied" && basename(join(root, "..")) === "agent";
		return { evidence: root, verifier: nested ? join(root, "..", "..", "verifier") : verifier };
	}
	throw new Error(
		`No trial evidence in ${directory}. Expected agent/pi-embodied/, resources/ or harness-result.json.`,
	);
}

/** Saved paths are absolute on the machine that ran the trial. Resolve them by file name inside resources/. */
function resourcePath(evidence: string, saved: unknown): string | undefined {
	const name = str(saved);
	if (!name) return undefined;
	const local = join(evidence, "resources", basename(name));
	return existsSync(local) ? local : undefined;
}

export function readReward(verifier: string): number | null {
	const text = join(verifier, "reward.txt");
	if (existsSync(text)) {
		const value = readFileSync(text, "utf8").trim();
		return value ? num(Number(value)) : null;
	}
	const json = readJson(join(verifier, "reward.json"));
	if (typeof json === "number") return json;
	return num(obj(json).reward ?? obj(json).success);
}

export interface Outcome {
	status: "ERROR" | "UNSCORED" | "PASSED" | "FAILED";
	rawReward: number | null;
	reason: string | null;
}

/** Harbor can return a numeric grade for a setup failure. Keep the score but exclude it from verdicts. */
export function readOutcome(verifier: string, harness: JsonObject, rawReward = readReward(verifier)): Outcome {
	const result = obj(readJson(join(verifier, "..", "result.json")));
	const grade = obj(readJson(join(verifier, "reward.json")));
	const termination = str(harness.termination);
	const failure = ["infra_error", "grader_error", "sim_error", "instance_mismatch"].find(
		(key) => grade[key] === 1 || grade[key] === true,
	);
	const exception = result.exception_info || existsSync(join(verifier, "..", "exception.txt"));
	const reason =
		termination === "integration_error" || termination === "model_request_failed"
			? termination
			: exception
				? str(obj(exception).exception_type) || "harbor_exception"
				: failure;
	if (reason) return { status: "ERROR", rawReward, reason };
	if (
		rawReward === null ||
		grade.no_verdict ||
		grade.missing_log ||
		grade.finalized === 0 ||
		grade.finalized === false
	) {
		return { status: "UNSCORED", rawReward, reason: rawReward === null ? "missing_or_invalid_reward" : "no_verdict" };
	}
	return { status: rawReward >= 1 ? "PASSED" : "FAILED", rawReward, reason: null };
}

/** Gripper tip readings go by tcp_x, eef_x or eef_right_x depending on the robot; the first complete set wins. */
const TCP_PREFIXES = ["tcp_", "eef_", "eef_right_", "eef_left_"];

function tcpFrom(observation: JsonObject): number[] | null {
	const proprio = obj(obj(observation.meta).proprio);
	const declared = obj(observation.spec).proprio_layout;
	const layout = Array.isArray(declared) ? declared : proprio.layout;
	const now = proprio.now;
	if (!Array.isArray(layout) || !Array.isArray(now)) return null;
	for (const prefix of TCP_PREFIXES) {
		const values = ["x", "y", "z"].map((axis) => {
			const index = layout.indexOf(prefix + axis);
			return index < 0 ? null : num(now[index]);
		});
		if (values.every((value) => value !== null)) return values as number[];
	}
	return null;
}

function parseAction(row: JsonObject): Action {
	const rows = row.submitted_rows;
	return {
		operation: str(row.operation) ?? "submit",
		effect: str(row.effect),
		callId: str(row.call_id),
		requestId: str(row.request_id),
		status: str(row.status) ?? "unknown",
		actionType: str(row.action_type),
		proposalId: str(row.proposal_id),
		submittedRows: Array.isArray(rows) ? rows.filter(Array.isArray).map((r) => r.map(Number)) : [],
		feedback: obj(row.feedback),
		eeResidual: isObject(row.ee_residual) ? row.ee_residual : null,
		before: str(row.before),
		after: str(row.after),
	};
}

interface SessionStep {
	steps: Step[];
	code: string[];
	start: number | null;
	end: number | null;
}

/** Pi's session file: the first .jsonl in sessions/, since a trial runs one session. */
export function sessionFile(evidence: string): string | null {
	const directory = join(evidence, "sessions");
	if (!isDirectory(directory)) return null;
	const file = readdirSync(directory)
		.filter((name) => name.endsWith(".jsonl"))
		.sort()[0];
	return file ? join(directory, file) : null;
}

function parseSession(entries: readonly JsonObject[]): SessionStep {
	const steps: Step[] = [];
	const code: string[] = [];
	let start: number | null = null;
	let end: number | null = null;
	for (const entry of entries) {
		const stamp = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) / 1000 : Number.NaN;
		if (Number.isFinite(stamp)) {
			start ??= stamp;
			end = stamp;
		}
		const message = obj(entry.message);
		if (entry.type !== "message" || message.role !== "assistant" || !Array.isArray(message.content)) continue;
		const at = Number.isFinite(stamp) && start !== null ? stamp - start : null;
		for (const part of message.content) {
			if (!isObject(part)) continue;
			if (part.type === "thinking" && typeof part.thinking === "string" && part.thinking.trim() && !part.redacted) {
				steps.push({ kind: "think", text: part.thinking.trim(), at });
			} else if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
				steps.push({ kind: "say", text: part.text.trim(), at });
			} else if (part.type === "toolCall" && part.name === "python") {
				code.push(str(obj(part.arguments).code) ?? "");
				steps.push({ kind: "cell", cell: code.length, at });
			}
		}
	}
	return { steps, code, start, end };
}

/** The parsed rows of every evidence file. A live view fills them as the files grow. */
export interface TrialRows {
	harness: JsonObject;
	/** Session entries, or null when the trial has no session file. */
	session: JsonObject[] | null;
	cells: JsonObject[];
	calls: JsonObject[];
	actions: JsonObject[];
	receipts: JsonObject[];
	observations: JsonObject[];
	resources: JsonObject[];
	requests: JsonObject[];
	outcome?: Outcome;
	reward: number | null;
}

export function loadTrial(directory: string): Trial {
	const { evidence, verifier } = locateEvidence(directory);
	const resourcesDirectory = join(evidence, "resources");
	const missing: string[] = [];
	const expect = (relative: string, base = evidence) => {
		const path = join(base, relative);
		if (!existsSync(path)) missing.push(relative);
		return path;
	};
	const harness = obj(readJson(expect("harness-result.json")));
	const file = sessionFile(evidence);
	if (!file) missing.push("sessions/");
	const rows: TrialRows = {
		harness,
		session: file ? readJsonl(file) : null,
		cells: readJsonl(expect("resources/repl-cells.jsonl")),
		calls: readJsonl(join(resourcesDirectory, "tool-calls.jsonl")),
		actions: readJsonl(join(resourcesDirectory, "repl-actions.jsonl")),
		receipts: readJsonl(expect("resources/receipts.jsonl")),
		observations: readJsonl(expect("resources/observations.jsonl")),
		resources: readJsonl(join(resourcesDirectory, "resources.jsonl")),
		requests: readJsonl(join(evidence, "model-requests.jsonl")),
		reward: readReward(verifier),
	};
	rows.outcome = readOutcome(verifier, harness, rows.reward);
	if (rows.reward === null) missing.push("verifier/reward.txt");
	return buildTrial(directory, evidence, rows, missing);
}

/**
 * Turn parsed evidence rows into a Trial. With pending, a Python cell the session started but repl-cells.jsonl has
 * not recorded yet stays in the steps as a cell with status "running", which is what a live trial shows.
 */
export function buildTrial(
	directory: string,
	evidence: string,
	rows: TrialRows,
	missing: string[],
	options: { pending?: boolean } = {},
): Trial {
	const resourcesDirectory = join(evidence, "resources");
	const {
		harness,
		cells: cellRows,
		calls: callRows,
		actions: actionRows,
		receipts: receiptRows,
		observations: observationRows,
		resources: resourceRows,
		requests,
	} = rows;
	const outcome = rows.outcome ?? readOutcome(join(directory, "verifier"), harness, rows.reward);
	const reward = outcome.reason ? null : outcome.rawReward;
	const session = rows.session ? parseSession(rows.session) : null;

	const resourcePaths = new Map<string, string>();
	for (const row of resourceRows) {
		const id = str(row.id);
		const path = resourcePath(evidence, row.path);
		if (id && path) resourcePaths.set(id, path);
	}

	const receipts: Record<string, Receipt> = {};
	for (const row of receiptRows) {
		const requestId = str(row.request_id);
		if (!requestId) continue;
		// The writer appends a pending row before the request and the final row after it; the last one wins.
		receipts[requestId] = {
			requestId,
			tool: str(row.tool) ?? "action",
			operation: str(row.operation) ?? "",
			status: str(row.status) ?? "unknown",
			effect: str(row.effect),
			at: num(row.at),
			feedback: obj(row.feedback),
			observation: str(row.observation),
			error: str(row.error),
		};
	}

	const observations: Record<string, Observation> = {};
	for (const row of observationRows) {
		const id = str(row.id);
		if (!id) continue;
		const frames: Frame[] = [];
		for (const image of Array.isArray(row.images) ? row.images : []) {
			const path = resourcePath(evidence, obj(image).path);
			if (path) frames.push({ camera: str(obj(image).camera) ?? "camera", observation: id, path });
		}
		observations[id] = {
			id,
			requestId: str(row.request_id),
			capturedAt: num(row.captured_at),
			frames,
			tcp: tcpFrom(row),
		};
	}

	const actionsByRequest = new Map<string, JsonObject>();
	for (const row of actionRows) {
		const requestId = str(row.request_id);
		if (requestId) actionsByRequest.set(requestId, row);
	}

	const calls: ToolCall[] = callRows.map((row) => {
		const output = str(row.output) ?? undefined;
		const outputPath = output ? resourcePaths.get(output) : undefined;
		return {
			tool: str(row.tool) ?? "tool",
			callId: str(row.call_id),
			parentCallId: str(row.parent_call_id),
			cell: num(row.cell),
			source: str(row.source),
			version: str(row.version),
			isError: row.is_error === true,
			operation: str(row.operation) ?? undefined,
			requestId: str(row.request_id) ?? undefined,
			proposalId: str(row.proposal_id) ?? undefined,
			arguments: isObject(row.arguments) ? row.arguments : undefined,
			output,
			outputValue: outputPath ? readJson(outputPath) : undefined,
		};
	});

	const cells: Cell[] = cellRows.map((row) => {
		const cell = num(row.cell) ?? 0;
		const actions = (Array.isArray(row.actions) ? row.actions : []).filter(isObject).map((action) => {
			const requestId = str(action.request_id);
			const recorded = requestId ? actionsByRequest.get(requestId) : undefined;
			return parseAction({ ...action, ...recorded });
		});
		return {
			cell,
			code: session?.code[cell - 1] ?? null,
			status: str(row.status) ?? "unknown",
			stdout: str(row.stdout) ?? "",
			stderr: str(row.stderr) ?? "",
			error: str(row.error),
			elapsedSeconds: num(row.elapsed_seconds),
			tools: Object.fromEntries(
				Object.entries(obj(row.robotics_tools)).map(([name, counts]) => [
					name,
					{ calls: num(obj(counts).calls) ?? 0, errors: num(obj(counts).errors) ?? 0 },
				]),
			),
			methods: (Array.isArray(row.methods) ? row.methods : []).filter((name) => typeof name === "string"),
			actions,
			toolCalls: calls.filter((call) => call.cell === cell),
		};
	});

	if (options.pending && session) {
		for (const step of session.steps) {
			if (step.kind !== "cell" || cells.some((cell) => cell.cell === step.cell)) continue;
			cells.push({
				cell: step.cell,
				code: session.code[step.cell - 1] ?? null,
				status: "running",
				stdout: "",
				stderr: "",
				error: null,
				elapsedSeconds: null,
				tools: {},
				methods: [],
				actions: [],
				toolCalls: [],
			});
		}
	}
	const steps: Step[] = session?.steps.length
		? session.steps.filter((step) => step.kind !== "cell" || cells.some((cell) => cell.cell === step.cell))
		: cells.map((cell) => ({ kind: "cell" as const, cell: cell.cell, at: null }));
	const receiptTimes = Object.values(receipts)
		.map((receipt) => receipt.at)
		.filter((at): at is number => at !== null);
	const durationSeconds =
		session?.start != null && session.end != null && session.end > session.start
			? session.end - session.start
			: receiptTimes.length > 1
				? Math.max(...receiptTimes) - Math.min(...receiptTimes)
				: cells.length
					? cells.reduce((sum, cell) => sum + (cell.elapsedSeconds ?? 0), 0)
					: null;
	if (reward !== null) steps.push({ kind: "verifier", reward, passed: reward >= 1, at: durationSeconds });

	const usage = requests.map((row) => obj(row.usage)).filter((row) => Object.keys(row).length);
	const inputTokens = usage.length
		? usage.reduce((sum, row) => sum + (num(row.input_tokens) ?? num(row.promptTokenCount) ?? 0), 0)
		: null;

	const recording = obj(readJson(join(evidence, "workspace", "observation.json")));
	const rgb = recording.rgb;
	const inventory = readJson(join(evidence, "tools.json")) ?? harness.tools;
	const readme = join(resolve(directory), "README.md");

	return {
		name: basename(resolve(directory)),
		directory: resolve(directory),
		evidenceDirectory: evidence,
		kind:
			session || Object.keys(harness).length || outcome.status !== "UNSCORED" || basename(evidence) === "pi-embodied"
				? "trial"
				: "local",
		outcome,
		synthetic: existsSync(readme) && /synthetic/i.test(readFileSync(readme, "utf8").split("\n")[0] ?? ""),
		task: str(harness.task) ?? str(recording.task),
		model: str(harness.model) ?? str(obj(harness.assistant).model),
		termination: str(harness.termination),
		reward,
		durationSeconds,
		inputTokens,
		startedAt: session?.start ?? null,
		steps,
		cells,
		receipts,
		observations,
		recordedFrame: Array.isArray(rgb)
			? { camera: str(recording.camera) ?? "camera", observation: null, rgb: rgb as number[][][] }
			: null,
		tools: (Array.isArray(inventory) ? inventory : [])
			.map((item) => str(obj(item).name))
			.filter((name) => name !== null),
		toolCallsRecorded: existsSync(join(resourcesDirectory, "tool-calls.jsonl")),
		missing,
	};
}
