/**
 * Rebuild a fixture trial's camera frames from a source trial as JPEG files within a byte budget.
 *
 *   node integrations/embodied/tui/scripts/fixture-frames.ts SOURCE FIXTURE [--budget BYTES] [--max-width PX]
 *
 * SOURCE is a Harbor trial (or its agent/pi-embodied folder) holding the full-size frames, for example the
 * c3_3a bundle or an HD re-render of it. FIXTURE is the bundled trial whose frames are replaced. Each image the
 * fixture's resources.jsonl lists is found in SOURCE by resource ID, else by observation and camera, shrunk to
 * --max-width with Lanczos3 if wider, and encoded as JPEG. Quality steps down from 90, then the width shrinks by a
 * quarter, until all frames together fit --budget (default 400000). Files are named by their SHA-256; every
 * reference in observations.jsonl, receipts.jsonl and resources.jsonl is rewritten in place and old files removed.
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
	process.stderr.write("usage: fixture-frames.ts SOURCE FIXTURE [--budget BYTES] [--max-width PX]\n");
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

interface Frame {
	old: string;
	source: string;
}
const frames: Frame[] = [];
for (const row of rows(join(fixture, "resources.jsonl"))) {
	if (!row.camera) continue;
	const found = sourceFiles.get(text(row.id)) ?? sourceFiles.get(`${text(row.observation)}|${text(row.camera)}`);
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
process.stdout.write(`${chosen}\n`);
