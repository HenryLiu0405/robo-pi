import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import type { TerminalCapabilities } from "@earendil-works/pi-tui";
import type { ImageMode } from "../components/camera.ts";

/** The JSON that 'python -m pi_embodied doctor --json' prints (integrations/embodied/pi_embodied/doctor.py). */
export type CheckStatus = "ok" | "fail" | "warn" | "skip";

export interface DoctorCheck {
	id: string;
	label: string;
	status: CheckStatus;
	detail: string;
	cause?: string;
	fix?: string[];
	note?: string;
}

export interface DoctorGroup {
	id: "recorded" | "live" | "profiles" | "optional" | "terminal" | string;
	title: string;
	subtitle: string;
	unlocks: string;
	checks: DoctorCheck[];
}

export interface DoctorReport {
	version: number;
	host: { name: string; os: string; arch: string };
	elapsed_seconds: number;
	groups: DoctorGroup[];
	summary: { recorded_ready: boolean; live_blockers: string[]; profiles_ready: string[] };
}

export function parseDoctorReport(text: string): DoctorReport {
	const value = JSON.parse(text) as DoctorReport;
	if (value.version !== 1 || !Array.isArray(value.groups)) throw new Error("Unsupported doctor report");
	return value;
}

export function loadDoctorReport(path: string): DoctorReport {
	return parseDoctorReport(readFileSync(path, "utf8"));
}

/** Python executables to try, in order. ROBO_PI_PYTHON wins when set. */
export function pythonCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
	return env.ROBO_PI_PYTHON ? [env.ROBO_PI_PYTHON] : ["python3.12", "python3", "python"];
}

function runOnce(python: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(python, ["-m", "pi_embodied", ...args], {
			cwd,
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (code) => {
			try {
				if (code !== 0) throw new Error(stderr.trim().split("\n").at(-1) || `${python} exited with ${code}`);
				resolvePromise(stdout);
			} catch (error) {
				reject(error);
			}
		});
	});
}

/**
 * Run 'python -m pi_embodied ARGS' from integrations/embodied, so it works without installing pi_embodied, and
 * return its stdout. Tries each candidate interpreter and reports the last failure.
 */
export async function runPiEmbodied(
	args: readonly string[],
	embodiedDirectory: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
	let failure: unknown;
	for (const python of pythonCandidates(env)) {
		try {
			return await runOnce(python, args, embodiedDirectory, env);
		} catch (error) {
			failure = error;
		}
	}
	throw failure instanceof Error ? failure : new Error(String(failure));
}

export async function runDoctor(
	embodiedDirectory: string,
	env: NodeJS.ProcessEnv = process.env,
	profiles?: string,
): Promise<DoctorReport> {
	return parseDoctorReport(
		await runPiEmbodied(["doctor", "--json", ...(profiles ? ["--profiles", profiles] : [])], embodiedDirectory, env),
	);
}

/** The terminal group as pi-tui sees this terminal, which is more accurate than Python reading the environment. */
export function withTerminalChecks(
	report: DoctorReport,
	capabilities: TerminalCapabilities,
	images: ImageMode,
): DoctorReport {
	const color: DoctorCheck = capabilities.trueColor
		? { id: "truecolor", label: "Truecolor", status: "ok", detail: "24-bit color" }
		: {
				id: "truecolor",
				label: "Truecolor",
				status: "warn",
				detail: "256 colors · camera frames show as text",
				cause: "The terminal does not announce 24-bit color.",
				fix: ["export COLORTERM=truecolor"],
			};
	const drawn = {
		kitty: "full camera frames",
		iterm2: "full camera frames",
		halfblock: "half-block thumbnails",
		text: "text placeholders",
	}[images];
	const protocol: DoctorCheck = capabilities.images
		? {
				id: "images",
				label: "Image protocol",
				status: "ok",
				detail: `${capabilities.images} · Robo-Pi draws ${drawn}`,
			}
		: {
				id: "images",
				label: "Image protocol",
				status: "skip",
				detail: `none · ${drawn}`,
				note: "Kitty, Ghostty, WezTerm and iTerm2 draw full camera frames.",
			};
	const terminal: DoctorGroup = {
		id: "terminal",
		title: "Terminal",
		subtitle: "",
		unlocks: "Colors and camera frames in the TUI.",
		checks: [color, protocol],
	};
	return { ...report, groups: [...report.groups.filter((group) => group.id !== "terminal"), terminal] };
}
