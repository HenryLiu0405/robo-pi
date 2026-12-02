import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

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

function runOnce(python: string, cwd: string): Promise<DoctorReport> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(python, ["-m", "pi_embodied", "doctor", "--json"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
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
				if (code !== 0) throw new Error(stderr.trim().split("\n").at(-1) || python + " exited with " + code);
				resolvePromise(parseDoctorReport(stdout));
			} catch (error) {
				reject(error);
			}
		});
	});
}

/**
 * Run the Python doctor from integrations/embodied, so it works without installing pi_embodied.
 * Tries each candidate interpreter and reports the last failure.
 */
export async function runDoctor(embodiedDirectory: string, env: NodeJS.ProcessEnv = process.env): Promise<DoctorReport> {
	let failure: unknown;
	for (const python of pythonCandidates(env)) {
		try {
			return await runOnce(python, embodiedDirectory);
		} catch (error) {
			failure = error;
		}
	}
	throw failure instanceof Error ? failure : new Error(String(failure));
}
