import { readFileSync } from "node:fs";
import { decodePng, imageFromRgbRows, type RgbImage } from "../data/png.ts";
import type { Frame } from "../data/trial.ts";
import type { Theme } from "../theme/palette.ts";
import { fit } from "./text.ts";

/**
 * How camera frames are drawn, best first: a real image through the Kitty graphics protocol, a half-block
 * thumbnail (two pixels per cell with ▀) on truecolor terminals, or a text placeholder.
 */
export type ImageMode = "kitty" | "halfblock" | "text";

/** Where the app should draw a real image after the text frame, in screen cells. */
export interface ImagePlacement {
	row: number;
	col: number;
	columns: number;
	rows: number;
	path: string;
}

export interface CameraBlock {
	rows: string[];
	/** Placement relative to the block's top-left corner. */
	image?: ImagePlacement;
}

const decoded = new Map<string, RgbImage | undefined>();

function imageOf(frame: Frame): RgbImage | undefined {
	if (frame.rgb) return imageFromRgbRows(frame.rgb);
	if (!frame.path) return undefined;
	if (!decoded.has(frame.path)) {
		let image: RgbImage | undefined;
		try {
			image = decodePng(readFileSync(frame.path));
		} catch {
			image = undefined;
		}
		decoded.set(frame.path, image);
	}
	return decoded.get(frame.path);
}

/** Largest cell box with the image's aspect ratio inside width x height. Cells are about twice as tall as wide. */
export function fitCells(pixelWidth: number, pixelHeight: number, width: number, height: number): [number, number] {
	let columns = width;
	let rows = Math.max(1, Math.round((columns * pixelHeight) / pixelWidth / 2));
	if (rows > height) {
		rows = height;
		columns = Math.max(1, Math.min(width, Math.round((rows * 2 * pixelWidth) / pixelHeight)));
	}
	return [columns, rows];
}

/** Average the source pixels that fall in each target pixel. */
function sample(image: RgbImage, columns: number, pixelRows: number): Uint8Array {
	const out = new Uint8Array(columns * pixelRows * 3);
	for (let y = 0; y < pixelRows; y++) {
		const y0 = Math.floor((y * image.height) / pixelRows);
		const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * image.height) / pixelRows));
		for (let x = 0; x < columns; x++) {
			const x0 = Math.floor((x * image.width) / columns);
			const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * image.width) / columns));
			const sum = [0, 0, 0];
			for (let sy = y0; sy < y1; sy++) {
				for (let sx = x0; sx < x1; sx++) {
					const at = (sy * image.width + sx) * 3;
					sum[0]! += image.pixels[at];
					sum[1]! += image.pixels[at + 1];
					sum[2]! += image.pixels[at + 2];
				}
			}
			const count = (y1 - y0) * (x1 - x0);
			out.set(
				sum.map((value) => Math.round(value / count)),
				(y * columns + x) * 3,
			);
		}
	}
	return out;
}

/** Half-block thumbnail: each cell shows two vertically stacked pixels, the top as ▀ foreground, the bottom as background. */
export function halfBlocks(image: RgbImage, columns: number, rows: number): string[] {
	const pixels = sample(image, columns, rows * 2);
	const rgb = (x: number, y: number) => {
		const at = (y * columns + x) * 3;
		return `${pixels[at]};${pixels[at + 1]};${pixels[at + 2]}`;
	};
	const lines: string[] = [];
	for (let row = 0; row < rows; row++) {
		let line = "";
		for (let x = 0; x < columns; x++) {
			line += `\x1b[38;2;${rgb(x, row * 2)}m\x1b[48;2;${rgb(x, row * 2 + 1)}m▀`;
		}
		lines.push(`${line}\x1b[39m\x1b[49m`);
	}
	return lines;
}

function placeholder(theme: Theme, text: string, hint: string, width: number, height: number): string[] {
	const rows: string[] = [];
	const middle = Math.max(0, Math.floor((height - 2) / 2));
	for (let row = 0; row < height; row++) {
		const content = row === middle ? text : row === middle + 1 ? hint : "";
		const pad = Math.max(0, Math.floor((width - content.length) / 2));
		const styled = row === middle ? theme.fg("muted", content) : theme.fg("dim", content);
		rows.push(theme.bg("surface", fit(" ".repeat(pad) + styled, width)));
	}
	return rows;
}

/** Draw a camera frame into a width x height block of cells, centered. */
export function camera(
	theme: Theme,
	frame: Frame | null,
	width: number,
	height: number,
	mode: ImageMode,
	emptyText: string,
): CameraBlock {
	if (!frame) return { rows: placeholder(theme, emptyText, "", width, height) };
	const image = imageOf(frame);
	if (!image)
		return { rows: placeholder(theme, `frame · ${frame.camera}`, "image could not be decoded", width, height) };
	const [columns, rows] = fitCells(image.width, image.height, width, height);
	const left = Math.floor((width - columns) / 2);
	const top = Math.floor((height - rows) / 2);
	if (mode === "text") {
		const size = `${image.width}×${image.height}`;
		return {
			rows: placeholder(
				theme,
				`frame · ${frame.camera} · ${size}`,
				"real frames need Kitty, Ghostty or truecolor",
				width,
				height,
			),
		};
	}
	const block: string[] = Array.from({ length: height }, () => " ".repeat(width));
	if (mode === "kitty" && frame.path) {
		return { rows: block, image: { row: top, col: left, columns, rows, path: frame.path } };
	}
	const thumbnail = halfBlocks(image, columns, rows);
	thumbnail.forEach((line, index) => {
		block[top + index] = " ".repeat(left) + line + " ".repeat(width - left - columns);
	});
	return { rows: block };
}
