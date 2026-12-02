import {
	appendFileSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { isObject, type JsonObject, locateEvidence, num, obj, sessionFile, str } from "./trial.ts";

/**
 * Dev mode for the live view: replays a finished trial into a new directory over time, so watch can be built and
 * tested without a simulator. Rows are appended in the order and at the times the trial wrote them, as far as the
 * files record it: session entries, receipts and observations carry timestamps; a cell row lands just before its
 * tool result, a model request just before its assistant message, and harness-result.json and the verifier last.
 */

interface PlayerEvent {
	/** Unix seconds in the source trial. */
	at: number;
	/** Path relative to the target trial directory. */
	file: string;
	/** One JSONL row to append, or a whole file to write. */
	line?: string;
	content?: Buffer;
}

function lines(path: string): string[] {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim());
}

function parse(line: string): JsonObject {
	try {
		const value: unknown = JSON.parse(line);
		return isObject(value) ? value : {};
	} catch {
		return {};
	}
}

export class TrialPlayer {
	/** The directory being written, in Harbor trial layout: agent/pi-embodied/ and verifier/. */
	readonly directory: string;
	/** Time of the first and last event in the source trial, in Unix seconds. */
	readonly start: number;
	readonly end: number;
	private readonly events: PlayerEvent[];
	private next = 0;
	private timer: NodeJS.Timeout | undefined;
	private playClock: (() => number) | undefined;

	/** Prepare target (which must not exist yet) and write the files a trial has before its first step. */
	constructor(source: string, target: string) {
		const { evidence, verifier } = locateEvidence(source);
		this.directory = resolve(target);
		const agent = join("agent", "pi-embodied");
		mkdirSync(join(this.directory, agent, "resources"), { recursive: true });
		const events: PlayerEvent[] = [];
		const add = (at: number | null, file: string, line: string) => {
			if (at !== null) events.push({ at, file, line });
		};

		const session = sessionFile(evidence);
		const sessionTarget = session ? join(agent, relative(evidence, session)) : null;
		const assistantTimes: number[] = [];
		const callTimes = new Map<string, number>();
		const resultTimes = new Map<string, number>();
		const callOrder: string[] = [];
		let at: number | null = null;
		for (const line of session ? lines(session) : []) {
			const entry = parse(line);
			const stamp = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) / 1000 : Number.NaN;
			if (Number.isFinite(stamp)) at = stamp;
			if (at === null) continue;
			add(at, sessionTarget!, line);
			const message = obj(entry.message);
			if (message.role === "assistant") {
				assistantTimes.push(at);
				for (const part of Array.isArray(message.content) ? message.content : []) {
					if (obj(part).type !== "toolCall" || obj(part).name !== "python") continue;
					const id = str(obj(part).id) ?? `#${callOrder.length}`;
					callOrder.push(id);
					callTimes.set(id, at);
				}
			}
			if (message.role === "toolResult" && message.toolName === "python") {
				const id = str(message.toolCallId) ?? `#${resultTimes.size}`;
				resultTimes.set(id, at);
			}
		}
		const cellTime = (cell: number): number | null => {
			const id = callOrder[cell - 1];
			if (!id) return null;
			const done = resultTimes.get(id);
			return done !== undefined ? done - 0.002 : (callTimes.get(id) ?? null);
		};

		const resources = join(evidence, "resources");
		const cellOf = new Map<string, number>();
		for (const line of lines(join(resources, "repl-cells.jsonl"))) {
			const row = parse(line);
			const cell = num(row.cell);
			if (cell === null) continue;
			add(cellTime(cell), join(agent, "resources/repl-cells.jsonl"), line);
			for (const action of Array.isArray(row.actions) ? row.actions : []) {
				const request = str(obj(action).request_id);
				if (request) cellOf.set(request, cell);
			}
		}
		for (const line of lines(join(resources, "tool-calls.jsonl"))) {
			const cell = num(parse(line).cell);
			add(cell === null ? null : (cellTime(cell) ?? 0) - 0.001, join(agent, "resources/tool-calls.jsonl"), line);
		}
		const receiptTimes = new Map<string, number>();
		for (const line of lines(join(resources, "receipts.jsonl"))) {
			const row = parse(line);
			const time = num(row.at);
			const request = str(row.request_id);
			if (request && time !== null) receiptTimes.set(request, time);
			add(time, join(agent, "resources/receipts.jsonl"), line);
		}
		for (const line of lines(join(resources, "repl-actions.jsonl"))) {
			const request = str(parse(line).request_id) ?? "";
			const cell = cellOf.get(request);
			add(
				receiptTimes.get(request) ?? (cell === undefined ? null : cellTime(cell)),
				join(agent, "resources/repl-actions.jsonl"),
				line,
			);
		}
		for (const line of lines(join(resources, "observations.jsonl"))) {
			add(num(parse(line).captured_at), join(agent, "resources/observations.jsonl"), line);
		}
		lines(join(evidence, "model-requests.jsonl")).forEach((line, index) => {
			const time = assistantTimes[index];
			add(time === undefined ? null : time - 0.003, join(agent, "model-requests.jsonl"), line);
		});
		let starts = 0;
		let ends = 0;
		let messages = 0;
		const rpc = lines(join(evidence, "rpc-events.jsonl"));
		const rpcTimes = rpc.map((line) => {
			const type = parse(line).type;
			if (type === "message_end") return assistantTimes[messages++] ?? null;
			if (type === "tool_execution_start") {
				const time = callTimes.get(callOrder[starts++] ?? "");
				return time === undefined ? null : time + 0.001;
			}
			if (type === "tool_execution_end") return resultTimes.get(callOrder[ends++] ?? "") ?? null;
			return null;
		});

		const times = events.map((event) => event.at);
		this.start = times.length ? Math.min(...times) : 0;
		const last = times.length ? Math.max(...times) : 0;
		rpc.forEach((line, index) => {
			events.push({ at: rpcTimes[index] ?? last + 0.001, file: join(agent, "rpc-events.jsonl"), line });
		});
		for (const line of lines(join(resources, "resources.jsonl"))) {
			events.push({ at: this.start, file: join(agent, "resources/resources.jsonl"), line });
		}
		const harness = join(evidence, "harness-result.json");
		if (existsSync(harness))
			events.push({ at: last + 0.01, file: join(agent, "harness-result.json"), content: readFileSync(harness) });
		for (const name of existsSync(verifier) ? readdirSync(verifier) : []) {
			const path = join(verifier, name);
			if (statSync(path).isFile())
				events.push({ at: last + 0.02, file: join("verifier", name), content: readFileSync(path) });
		}
		this.end = Math.max(last + 0.02, this.start);
		this.events = events
			.map((event, index) => ({ event, index }))
			.sort((a, b) => a.event.at - b.event.at || a.index - b.index)
			.map(({ event }) => event);

		// Files a trial has from the start: its settings, the Tool inventory and saved outputs and frames. Frames show only
		// once an observation names them, so copying them up front changes nothing on screen.
		const root = dirname(dirname(evidence));
		if (basename(evidence) === "pi-embodied" && existsSync(join(root, "config.json"))) {
			copyFileSync(join(root, "config.json"), join(this.directory, "config.json"));
		}
		if (existsSync(join(evidence, "tools.json")))
			copyFileSync(join(evidence, "tools.json"), join(this.directory, agent, "tools.json"));
		for (const name of existsSync(resources) ? readdirSync(resources) : []) {
			const path = join(resources, name);
			if (!name.endsWith(".jsonl") && statSync(path).isFile())
				copyFileSync(path, join(this.directory, agent, "resources", name));
		}
		if (sessionTarget) mkdirSync(join(this.directory, dirname(sessionTarget)), { recursive: true });
	}

	/** Events written so far and in total. */
	get position(): { written: number; total: number } {
		return { written: this.next, total: this.events.length };
	}

	get done(): boolean {
		return this.next >= this.events.length;
	}

	/** Source time of the last event written, or of the playback clock while playing. */
	clock(): number {
		if (this.playClock) return Math.min(this.end, this.playClock());
		return this.next ? this.events[this.next - 1]!.at : this.start;
	}

	/** Write the next event. Returns false when the trial is fully written. */
	step(): boolean {
		const event = this.events[this.next];
		if (!event) return false;
		this.next++;
		const path = join(this.directory, event.file);
		mkdirSync(dirname(path), { recursive: true });
		if (event.content) writeFileSync(path, event.content);
		else appendFileSync(path, `${event.line}\n`);
		return true;
	}

	/** Write every event up to a source time. */
	advanceTo(time: number): void {
		while (!this.done && this.events[this.next]!.at <= time) this.step();
	}

	/** Write events in real time, speed times faster than the trial ran, starting from where the player stands. */
	play(speed: number, interval = 100): void {
		const from = this.clock();
		const started = Date.now();
		this.playClock = () => from + ((Date.now() - started) / 1000) * speed;
		this.timer = setInterval(() => {
			this.advanceTo(this.clock());
			if (this.done) this.stop();
		}, interval);
	}

	stop(): void {
		clearInterval(this.timer);
		this.timer = undefined;
	}
}
