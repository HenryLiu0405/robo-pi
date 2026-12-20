import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { locateEvidence, type Outcome, readOutcome } from "./trial.ts";

/** One run directory found on disk, read cheaply: no session or receipts are parsed. */
export interface RunSummary {
	name: string;
	path: string;
	/** "trial" for a Harbor trial with a model, "local" for a 'pi_embodied local --output' directory. */
	kind: "trial" | "local";
	task: string | null;
	model: string | null;
	reward: number | null;
	outcome?: Outcome;
	cells: number;
	/** ISO date the run started: from the session file name, else the evidence directory's modification time. */
	started: string | null;
	bundled: boolean;
}

export interface RunList {
	directory: string;
	/** Where the directory came from: --runs, ROBO_PI_RUNS, or the default. */
	source: "flag" | "env" | "default";
	exists: boolean;
	runs: RunSummary[];
}

export const DEFAULT_RUNS_DIRECTORY = "~/.robo-pi/runs";

/** --runs DIR, else ROBO_PI_RUNS, else ~/.robo-pi/runs. */
export function runsDirectory(
	flag: string | undefined,
	env: NodeJS.ProcessEnv = process.env,
): { directory: string; source: RunList["source"] } {
	if (flag) return { directory: resolve(flag), source: "flag" };
	if (env.ROBO_PI_RUNS) return { directory: resolve(env.ROBO_PI_RUNS), source: "env" };
	return { directory: join(homedir(), ".robo-pi", "runs"), source: "default" };
}

function readJson(path: string): Record<string, unknown> {
	try {
		const value: unknown = JSON.parse(readFileSync(path, "utf8"));
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

function text(value: unknown): string | null {
	return typeof value === "string" && value ? value : null;
}

function lineCount(path: string): number {
	try {
		return readFileSync(path, "utf8")
			.split("\n")
			.filter((line) => line.trim()).length;
	} catch {
		return 0;
	}
}

function startedAt(evidence: string): string | null {
	const sessions = join(evidence, "sessions");
	const first = existsSync(sessions)
		? readdirSync(sessions)
				.filter((name) => name.endsWith(".jsonl"))
				.sort()[0]
		: undefined;
	const stamp = first?.match(/^(\d{4}-\d{2}-\d{2})T/);
	if (stamp) return stamp[1]!;
	try {
		return new Date(statSync(evidence).mtimeMs).toISOString().slice(0, 10);
	} catch {
		return null;
	}
}

/** Summarize a run directory, or null when it holds no trial evidence. */
export function summarizeRun(directory: string, bundled = false): RunSummary | null {
	let located: { evidence: string; verifier: string };
	try {
		located = locateEvidence(directory);
	} catch {
		return null;
	}
	const { evidence, verifier } = located;
	const harness = readJson(join(evidence, "harness-result.json"));
	const outcome = readOutcome(verifier, harness);
	const local =
		evidence === resolve(directory) && !existsSync(join(evidence, "sessions")) && !Object.keys(harness).length;
	return {
		name: basename(resolve(directory)),
		path: resolve(directory),
		kind: local ? "local" : "trial",
		task: text(harness.task),
		model: text(harness.model),
		outcome,
		reward: outcome.reason ? null : outcome.rawReward,
		cells: lineCount(join(evidence, "resources", "repl-cells.jsonl")),
		started: startedAt(evidence),
		bundled,
	};
}

const SKIP = new Set([
	"node_modules",
	"resources",
	"sessions",
	"workspace",
	"verifier",
	"agent",
	"artifacts",
	"image",
	"embodied-first-exam",
	"tasks",
]);

/**
 * Find run directories under a folder, newest first. A folder that is a run is not searched further, so a Harbor
 * job directory with jobs/TASK/TRIAL inside is found within the depth limit.
 */
export function scanRuns(directory: string, maxDepth = 6, limit = 200): RunSummary[] {
	const found: RunSummary[] = [];
	const visit = (folder: string, depth: number) => {
		if (existsSync(join(folder, "agent-image.json"))) return;
		const run = summarizeRun(folder);
		if (run) {
			found.push(run);
			return;
		}
		if (depth >= maxDepth) return;
		if (existsSync(join(folder, "job.json"))) {
			visit(join(folder, "jobs"), depth + 1);
			return;
		}
		let names: string[];
		try {
			names = readdirSync(folder, { withFileTypes: true })
				.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !SKIP.has(entry.name))
				.map((entry) => entry.name)
				.sort();
		} catch {
			return;
		}
		for (const name of names) visit(join(folder, name), depth + 1);
	};
	if (existsSync(directory)) {
		let names: string[] = [];
		try {
			names = readdirSync(directory, { withFileTypes: true })
				.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
				.map((entry) => entry.name)
				.sort();
		} catch {
			names = [];
		}
		for (const name of names) visit(join(directory, name), 1);
	}
	return found
		.sort((a, b) => (b.started ?? "").localeCompare(a.started ?? "") || a.name.localeCompare(b.name))
		.slice(0, limit);
}

export function listRuns(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): RunList {
	const { directory, source } = runsDirectory(flag, env);
	return { directory, source, exists: existsSync(directory), runs: scanRuns(directory) };
}
