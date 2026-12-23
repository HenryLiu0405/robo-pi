import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { pythonCandidates } from "./doctor.ts";
import { type CommandStep, expandArgument } from "./newrun.ts";

/** How a run ended: the exit code or signal of the step that ended it, or why it could not start. */
export interface RunExit {
	code: number | null;
	signal: string | null;
	error: string | null;
}

export interface RunHandlers {
	/** A chunk of the child's stdout or stderr, as it arrives. */
	output(text: string): void;
	/** Step index started. */
	step(index: number): void;
	exit(result: RunExit): void;
}

export interface RunHandle {
	/** Interrupt the running step (SIGINT to its process group), then terminate it if it does not stop. */
	stop(): void;
	/** Terminate at once, for leaving the app. */
	kill(): void;
}

export interface RunOptions {
	/** Where the user started Robo-Pi; relative paths in the command resolve here, as in the preview. */
	cwd: string;
	/** Repository root: integrations/embodied goes on PYTHONPATH so 'python -m pi_embodied' needs no install. */
	root: string;
	env?: NodeJS.ProcessEnv;
	/** Hide credentials even if a failed provider or child command echoes them across chunks. */
	redact?: string[];
	/** Milliseconds between the interrupt and the terminate signal. */
	graceMs?: number;
}

/** Harbor from the same environment as ROBO_PI_PYTHON when there is one, else from PATH. */
function harborProgram(env: NodeJS.ProcessEnv): string {
	const python = env.ROBO_PI_PYTHON;
	const beside = python ? join(dirname(python), "harbor") : null;
	return beside && existsSync(beside) ? beside : "harbor";
}

/**
 * Run the steps in order as child processes in their own process group, streaming output to the handlers. "python"
 * tries each interpreter doctor tries; a missing interpreter falls through to the next. Arguments get the same ~/
 * and $NAME expansion the shell would apply to the previewed command.
 */
export function startRun(steps: readonly CommandStep[], options: RunOptions, handlers: RunHandlers): RunHandle {
	const base = options.env ?? process.env;
	const embodied = join(options.root, "integrations", "embodied");
	const env: NodeJS.ProcessEnv = {
		...base,
		PYTHONPATH: base.PYTHONPATH ? embodied + delimiter + base.PYTHONPATH : embodied,
		PYTHONUNBUFFERED: "1",
	};
	const cwd = resolve(options.cwd.replace(/^~(?=$|\/)/, homedir()));
	// Only Harbor (or batch, which starts Harbor) needs a saved key. Never expand it into arguments.
	const publicEnv = { ...env };
	for (const name of Object.keys(publicEnv)) {
		if (name.startsWith("ROBO_PI_MODEL_KEY_") || name.startsWith("ROBO_PI_LOGIN_")) delete publicEnv[name];
	}
	const grace = options.graceMs ?? 5000;
	let child: ChildProcess | undefined;
	let stopped = false;
	let done = false;
	let killTimer: NodeJS.Timeout | undefined;
	const finish = (result: RunExit) => {
		if (done) return;
		done = true;
		clearTimeout(killTimer);
		handlers.exit(result);
	};
	const signal = (name: NodeJS.Signals) => {
		if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
		try {
			process.kill(-child.pid, name);
		} catch {
			child.kill(name);
		}
	};
	const runStep = (index: number) => {
		const step = steps[index];
		if (!step) {
			finish({ code: 0, signal: null, error: null });
			return;
		}
		handlers.step(index);
		const args = step.args.map((arg) => expandArgument(arg, publicEnv).value);
		const stepEnv = step.program === "harbor" || step.args[2] === "batch" ? env : publicEnv;
		const programs = step.program === "python" ? pythonCandidates(base) : [harborProgram(base)];
		const attempt = (candidate: number) => {
			const program = programs[candidate]!;
			const current = spawn(program, args, { cwd, env: stepEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
			child = current;
			let started = false;
			current.on("spawn", () => {
				started = true;
			});
			for (const pipe of [current.stdout, current.stderr]) {
				if (!pipe) continue;
				const secrets = options.redact ?? [];
				let pending = "";
				const emit = (line: string) =>
					handlers.output(secrets.reduce((text, key) => text.replaceAll(key, "[hidden]"), line));
				pipe.setEncoding("utf8").on("data", (chunk: string) => {
					if (!secrets.length) return handlers.output(chunk);
					pending += chunk;
					const end = Math.max(pending.lastIndexOf("\n"), pending.lastIndexOf("\r")) + 1;
					if (end) {
						emit(pending.slice(0, end));
						pending = pending.slice(end);
					}
				});
				pipe.on("end", () => {
					if (pending) emit(pending);
				});
			}
			current.on("error", (error: NodeJS.ErrnoException) => {
				if (started) return;
				if (error.code === "ENOENT" && candidate + 1 < programs.length) attempt(candidate + 1);
				else finish({ code: null, signal: null, error: `${program}: ${error.message}` });
			});
			current.on("close", (code, closeSignal) => {
				if (!started) return;
				if (code === 0 && !stopped) runStep(index + 1);
				else finish({ code, signal: closeSignal, error: null });
			});
		};
		attempt(0);
	};
	runStep(0);
	return {
		stop() {
			if (done || stopped) return;
			stopped = true;
			signal("SIGINT");
			killTimer = setTimeout(() => signal("SIGTERM"), grace);
		},
		kill() {
			stopped = true;
			signal("SIGTERM");
		},
	};
}

const SEQUENCES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/**
 * Add streamed output to the lines shown so far. The last line stays open until a newline ends it; a carriage
 * return starts that line over, as a progress bar expects. Escape sequences are dropped so output cannot restyle
 * the screen.
 */
export function appendOutput(lines: readonly string[], text: string, limit = 2000): string[] {
	const out = [...lines];
	let current = out.pop() ?? "";
	const clean = text.replace(SEQUENCES, "").replace(/\r\n/g, "\n").replace(/\t/g, "    ").replace(CONTROL, "");
	clean.split("\n").forEach((part, index) => {
		if (index > 0) {
			out.push(current);
			current = "";
		}
		const reset = part.lastIndexOf("\r");
		current = reset >= 0 ? part.slice(reset + 1) : current + part;
	});
	out.push(current);
	return out.slice(-limit);
}
