import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { detectCapabilities } from "@earendil-works/pi-tui";
import { PhotonImage } from "@silvia-odwyer/photon-node";
import { placeImages } from "../app.ts";
import { camera, nativeCells, resample } from "../components/camera.ts";
import { decodeImageFile, readImageFile } from "../data/image.ts";
import { loadTrial } from "../data/trial.ts";
import { resolveImageMode } from "../launch.ts";
import { createTheme } from "../theme/palette.ts";
import { FIXTURES } from "./helpers.ts";

const ENV_KEYS = [
	"TERM",
	"TERM_PROGRAM",
	"TERMINAL_EMULATOR",
	"COLORTERM",
	"TMUX",
	"KITTY_WINDOW_ID",
	"GHOSTTY_RESOURCES_DIR",
	"WEZTERM_PANE",
	"ITERM_SESSION_ID",
	"WT_SESSION",
	"WARP_SESSION_ID",
	"WARP_TERMINAL_SESSION_UUID",
	"PI_HYPERLINKS",
	"PI_IMAGE_PROTOCOL",
	"PI_TRUE_COLOR",
];

/** What auto picks in a terminal with exactly this environment. */
function autoMode(env: Record<string, string>): string {
	const saved = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
	for (const key of ENV_KEYS) delete process.env[key];
	Object.assign(process.env, env);
	try {
		return resolveImageMode(
			"auto",
			detectCapabilities(() => false),
		);
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

const RESOURCES = join(FIXTURES, "trials/c3_3a-retrieve-meat/agent/pi-embodied/resources");
const JPEG_NAME = readFileSync(join(RESOURCES, "resources.jsonl"), "utf8").match(/resources\/(\w+\.jpg)/)?.[1] ?? "";
const JPEG_FRAME = join(RESOURCES, JPEG_NAME);

/** The bundled JPEG frame written as PNG, the format pi_embodied records frames in. */
function pngFrame(): string {
	const path = join(mkdtempSync(join(tmpdir(), "robo-png-")), "frame.png");
	const image = PhotonImage.new_from_byteslice(new Uint8Array(readFileSync(JPEG_FRAME)));
	writeFileSync(path, image.get_bytes());
	image.free();
	return path;
}

/** A one-observation trial whose frame is the bundled JPEG. */
function jpegTrial(): string {
	const directory = mkdtempSync(join(tmpdir(), "robo-jpeg-"));
	mkdirSync(join(directory, "resources"));
	writeFileSync(join(directory, "resources", "frame.jpg"), readFileSync(JPEG_FRAME));
	const images = [{ camera: "front", path: "/logs/agent/pi-embodied/resources/frame.jpg" }];
	writeFileSync(join(directory, "resources", "observations.jsonl"), `${JSON.stringify({ id: "o1", images })}\n`);
	writeFileSync(join(directory, "harness-result.json"), "{}");
	return directory;
}

const CELL = { widthPx: 9, heightPx: 18 };

describe("image mode detection", () => {
	it("sends real images in graphics terminals", () => {
		assert.equal(autoMode({ TERM_PROGRAM: "iTerm.app", TERM: "xterm-256color" }), "iterm2");
		assert.equal(autoMode({ ITERM_SESSION_ID: "w0t0p0:1" }), "iterm2");
		assert.equal(autoMode({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" }), "kitty");
		assert.equal(autoMode({ TERM: "xterm-kitty" }), "kitty");
		assert.equal(autoMode({ TERM_PROGRAM: "ghostty", TERM: "xterm-ghostty" }), "kitty");
		assert.equal(
			autoMode({ GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app/Contents/Resources/ghostty" }),
			"kitty",
		);
		assert.equal(autoMode({ TERM_PROGRAM: "WezTerm" }), "kitty");
		assert.equal(autoMode({ WEZTERM_PANE: "0" }), "kitty");
	});

	it("falls back to half blocks, then text, elsewhere", () => {
		assert.equal(autoMode({ TERM: "xterm-256color", COLORTERM: "truecolor" }), "halfblock");
		assert.equal(autoMode({ TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color" }), "text");
		assert.equal(autoMode({ TMUX: "/tmp/tmux", TERM: "tmux-256color", COLORTERM: "truecolor" }), "halfblock");
	});

	it("keeps an explicit --images choice", () => {
		assert.equal(resolveImageMode("halfblock", { images: "kitty", trueColor: true, hyperlinks: true }), "halfblock");
	});
});

describe("graphics placement", () => {
	it("never gives an image more cells than its pixels fill", () => {
		assert.deepEqual(nativeCells(160, 120, 48, 14, CELL), [17, 6]);
		assert.deepEqual(nativeCells(1280, 960, 48, 14, CELL), [37, 14]);
		assert.deepEqual(nativeCells(1280, 960, 20, 14, CELL), [20, 7]);
	});

	it("leaves the cells blank and places the real file", () => {
		const block = camera(
			createTheme("dark"),
			{ camera: "front", observation: null, path: JPEG_FRAME },
			48,
			14,
			"kitty",
			"",
		);
		assert.deepEqual(block.image, { row: 0, col: 5, columns: 37, rows: 14, path: JPEG_FRAME });
		assert.ok(block.rows.every((row) => row.trim() === ""));
	});

	it("emits Kitty graphics on the first row, converting JPEG to PNG", () => {
		const jpeg = join(jpegTrial(), "resources", "frame.jpg");
		for (const path of [pngFrame(), jpeg]) {
			const lines = placeImages(
				{ lines: ["a", "b", "c", "d"], images: [{ row: 1, col: 4, columns: 17, rows: 2, path }] },
				"kitty",
			);
			assert.equal(lines[0], "a");
			assert.ok(
				lines[1]!.startsWith("b\x1b[5G\x1b_Ga=T,f=100,q=2,C=1,c=17,r=2,i="),
				JSON.stringify(lines[1]!.slice(0, 60)),
			);
			const payload = lines[1]!.match(/;([A-Za-z0-9+/=]+)\x1b\\/)?.[1] ?? "";
			assert.deepEqual([...Buffer.from(payload, "base64").subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
			assert.equal(lines[2], "c");
		}
	});

	it("emits an iTerm2 inline image on the last covered row, drawn upwards", () => {
		const jpeg = join(jpegTrial(), "resources", "frame.jpg");
		const lines = placeImages(
			{ lines: ["a", "b", "c", "d"], images: [{ row: 0, col: 2, columns: 17, rows: 3, path: jpeg }] },
			"iterm2",
		);
		assert.deepEqual(lines.slice(0, 2), ["a", "b"]);
		const size = readFileSync(jpeg).length;
		assert.ok(lines[2]!.startsWith(`c\x1b[3G\x1b[2A\x1b]1337;File=inline=1;size=${size};width=17;height=3:`));
		assert.ok(lines[2]!.endsWith(`${readFileSync(jpeg).toString("base64")}\x07`));
	});
});

describe("frame files", () => {
	it("loads JPEG frames for replay and half blocks", () => {
		const trial = loadTrial(jpegTrial());
		const frame = trial.observations.o1?.frames[0] ?? null;
		const path = frame?.path ?? "";
		assert.ok(path.endsWith("frame.jpg"));
		const file = readImageFile(path);
		assert.deepEqual([file?.mime, file?.width, file?.height], ["image/jpeg", 640, 480]);
		assert.equal(decodeImageFile(path)?.pixels.length, 640 * 480 * 3);
		const block = camera(createTheme("dark"), frame, 40, 10, "halfblock", "");
		assert.ok(block.rows.some((row) => row.includes("▀")));
		assert.equal(block.image, undefined);
	});

	it("averages area in linear light when shrinking and interpolates when enlarging", () => {
		const stripes = { width: 2, height: 1, pixels: Uint8Array.from([0, 0, 0, 255, 255, 255]) };
		assert.deepEqual([...resample(stripes, 1, 1)], [188, 188, 188]);
		assert.deepEqual(
			[...resample(stripes, 4, 1)].filter((_, index) => index % 3 === 0),
			[0, 137, 225, 255],
		);
	});
});
