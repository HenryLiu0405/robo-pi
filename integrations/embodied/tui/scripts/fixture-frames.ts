/**
 * Rebuild a fixture trial's camera frames from a source trial as JPEG files within a byte budget.
 *
 *   node integrations/embodied/tui/scripts/fixture-frames.ts SOURCE FIXTURE [--stills DIR] [--budget BYTES]
 *     [--max-width PX]
 *
 * SOURCE is a Harbor trial (or its agent/pi-embodied folder) holding the full-size frames, for example the
 * c3_3a bundle or an HD re-render of it. FIXTURE is the bundled trial whose frames are replaced. Each image the
 * fixture's resources.jsonl lists is found in SOURCE by resource ID, else by observation and camera, shrunk to
 * --max-width with Lanczos3 if wider, and encoded as JPEG. Quality steps down from 90, then the width shrinks by a
 * quarter, until all frames together fit --budget (default 400000). Files are named by their SHA-256; every
 * reference in observations.jsonl, receipts.jsonl and resources.jsonl is rewritten in place and old files removed.
 *
 * --stills DIR takes a camera's frames from a re-render instead: DIR/timeline.json plus DIR/stills/ holding
 * start_CAMERA.png (control step 0), key_callNN_stepSSSS_CAMERA.png and end_CAMERA.png (the last control step).
 * A fixture frame of that camera uses the still at its observation's control_steps. The still's call must end at
 * that step in timeline.json, and the cell that submitted the observation's request must be the call's cell, or the
 * script stops. Cameras without stills still come from SOURCE.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { PhotonImage, resize, SamplingFilter } from "@silvia-odwyer/photon-node";
import { locateEvidence } from "../data/trial.ts";

type Row = Record<string, unknown>;

function rows(path: string): Row[] {
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as Row);
}

function text(value: unknown): string {
	return typeof value === "string" ? value : "";
}

const [sourceArg, fixtureArg, ...flags] = process.argv.slice(2);
if (!sourceArg || !fixtureArg) {
	process.stderr.write("usage: fixture-frames.ts SOURCE FIXTURE [--stills DIR] [--budget BYTES] [--max-width PX]\n");
	process.exit(2);
}
const flag = (name: string, fallback: number) => {
	const index = flags.indexOf(name);
	return index < 0 ? fallback : Number(flags[index + 1]);
};
const budget = flag("--budget", 400_000);
const maxWidth = flag("--max-width", 640);

const source = join(locateEvidence(sourceArg).evidence, "resources");
const fixture = join(locateEvidence(fixtureArg).evidence, "resources");

const sourceFiles = new Map<string, string>();
for (const row of rows(join(source, "resources.jsonl"))) {
	const path = join(source, basename(text(row.path)));
	sourceFiles.set(text(row.id), path);
	if (row.camera) sourceFiles.set(`${text(row.observation)}|${text(row.camera)}`, path);
}
for (const row of rows(join(source, "observations.jsonl"))) {
	for (const image of Array.isArray(row.images) ? (row.images as Row[]) : []) {
		const key = `${text(row.id)}|${text(image.camera)}`;
		if (!sourceFiles.has(key)) sourceFiles.set(key, join(source, basename(text(image.path))));
	}
}

const stills = new Map<string, string>();
const stepOf = new Map<string, number>();
const stillsArg = flags.includes("--stills") ? flags[flags.indexOf("--stills") + 1] : undefined;
if (stillsArg) {
	const timeline = JSON.parse(readFileSync(join(stillsArg, "timeline.json"), "utf8")) as Row;
	const calls = (Array.isArray(timeline.calls) ? (timeline.calls as Row[]) : []).map((call) => ({
		call: Number(call.call),
		step: Number(call.rows_total),
		cell: Number(call.cell),
	}));
	const lastStep = Number((timeline.meta as Row).control_steps);
	for (const name of readdirSync(join(stillsArg, "stills"))) {
		const match = /^(?:start|end|key_call(\d+)_step(\d+))_(.+)\.png$/.exec(name);
		if (!match) continue;
		const step = name.startsWith("start_") ? 0 : name.startsWith("end_") ? lastStep : Number(match[2]);
		if (match[1] && calls.find((call) => call.call === Number(match[1]))?.step !== step) {
			throw new Error(`${name}: timeline.json does not end call ${match[1]} at step ${step}`);
		}
		stills.set(`${match[3]}|${step}`, join(stillsArg, "stills", name));
	}
	const cellOfRequest = new Map<string, number>();
	for (const cell of rows(join(fixture, "repl-cells.jsonl"))) {
		for (const action of Array.isArray(cell.actions) ? (cell.actions as Row[]) : []) {
			cellOfRequest.set(text(action.request_id), Number(cell.cell));
		}
	}
	for (const observation of rows(join(fixture, "observations.jsonl"))) {
		const step = Number((observation.meta as Row | undefined)?.control_steps);
		const call = calls.find((entry) => entry.step === step);
		const cell = cellOfRequest.get(text(observation.request_id));
		if (call && cell !== undefined && cell !== call.cell) {
			throw new Error(
				`${text(observation.id)}: step ${step} ends call ${call.call} in cell ${call.cell}, not cell ${cell}`,
			);
		}
		stepOf.set(text(observation.id), step);
	}
}

interface Frame {
	old: string;
	source: string;
}
const frames: Frame[] = [];
for (const row of rows(join(fixture, "resources.jsonl"))) {
	if (!row.camera) continue;
	const found =
		stills.get(`${text(row.camera)}|${stepOf.get(text(row.observation))}`) ??
		sourceFiles.get(text(row.id)) ??
		sourceFiles.get(`${text(row.observation)}|${text(row.camera)}`);
	if (!found) throw new Error(`no source frame for ${text(row.id)} (${text(row.camera)})`);
	frames.push({ old: basename(text(row.path)), source: found });
}

function encode(path: string, width: number, quality: number): Uint8Array {
	const image = PhotonImage.new_from_byteslice(new Uint8Array(readFileSync(path)));
	try {
		if (image.get_width() <= width) return image.get_bytes_jpeg(quality);
		const height = Math.round((image.get_height() * width) / image.get_width());
		const small = resize(image, width, height, SamplingFilter.Lanczos3);
		try {
			return small.get_bytes_jpeg(quality);
		} finally {
			small.free();
		}
	} finally {
		image.free();
	}
}

let encoded: Uint8Array[] = [];
let chosen = "";
search: for (let width = maxWidth; width >= 160; width = Math.round(width * 0.75)) {
	for (const quality of [90, 85, 80, 75, 70, 65, 60]) {
		encoded = frames.map((frame) => encode(frame.source, width, quality));
		const total = encoded.reduce((sum, bytes) => sum + bytes.length, 0);
		chosen = `${frames.length} frames, width <= ${width} px, quality ${quality}, ${total} bytes`;
		if (total <= budget) break search;
	}
}
if (encoded.reduce((sum, bytes) => sum + bytes.length, 0) > budget) throw new Error(`over budget: ${chosen}`);

const renamed = new Map<string, { name: string; sha256: string; bytes: number }>();
frames.forEach((frame, index) => {
	const bytes = encoded[index]!;
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	writeFileSync(join(fixture, `${sha256}.jpg`), bytes);
	renamed.set(frame.old, { name: `${sha256}.jpg`, sha256, bytes: bytes.length });
});

/** Rewrite references as text so the rest of each recorded row keeps its exact formatting. */
function rewrite(file: string, line: (raw: string) => string): void {
	const path = join(fixture, file);
	const lines = readFileSync(path, "utf8").split("\n");
	writeFileSync(path, lines.map((raw) => (raw.trim() ? line(raw) : raw)).join("\n"));
}
const renamePaths = (raw: string) => {
	let out = raw;
	for (const [old, next] of renamed) out = out.split(`resources/${old}`).join(`resources/${next.name}`);
	return out === raw ? raw : out.split('"mimeType":"image/png"').join('"mimeType":"image/jpeg"');
};
rewrite("observations.jsonl", renamePaths);
rewrite("receipts.jsonl", renamePaths);
rewrite("resources.jsonl", (raw) => {
	const next = renamed.get(basename(text((JSON.parse(raw) as Row).path)));
	if (!next) return raw;
	const old = basename(text((JSON.parse(raw) as Row).path)).replace(/\.\w+$/, "");
	return renamePaths(raw)
		.replace(/"bytes":\d+/, `"bytes":${next.bytes}`)
		.replace('"codec":"png"', '"codec":"jpeg"')
		.split(`"sha256":"${old}"`)
		.join(`"sha256":"${next.sha256}"`);
});

const kept = new Set([...renamed.values()].map((next) => next.name));
for (const name of readdirSync(fixture)) {
	if (/\.(png|jpe?g)$/.test(name) && !kept.has(name)) rmSync(join(fixture, name));
}
const fromStills = frames.filter((frame) => [...stills.values()].includes(frame.source)).length;
process.stdout.write(`${chosen}; ${fromStills} from --stills, ${frames.length - fromStills} from SOURCE\n`);
