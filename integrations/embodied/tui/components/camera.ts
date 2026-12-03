import { getCellDimensions } from "@earendil-works/pi-tui";
import { decodeImageFile, readImageFile } from "../data/image.ts";
import { imageFromRgbRows, type RgbImage } from "../data/png.ts";
import type { Frame } from "../data/trial.ts";
import type { Theme } from "../theme/palette.ts";
import { fit } from "./text.ts";

/**
 * How camera frames are drawn, best first: the real image file through the Kitty or iTerm2 graphics protocol, a
 * half-block thumbnail (two pixels per cell with ▀) on truecolor terminals, or a text placeholder.
 */
export type ImageMode = "kitty" | "iterm2" | "halfblock" | "text";

/** Modes that send the real image file to the terminal instead of drawing it with characters. */
export type GraphicsMode = "kitty" | "iterm2";

export function isGraphics(mode: ImageMode): mode is GraphicsMode {
	return mode === "kitty" || mode === "iterm2";
}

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

/**
 * Cell box for a real image inside width x height: as large as fits, but never more cells than the image's own
 * pixels fill, so the terminal only ever scales it down. Small frames stay small and sharp.
 */
export function nativeCells(
	pixelWidth: number,
	pixelHeight: number,
	width: number,
	height: number,
	cell = getCellDimensions(),
): [number, number] {
	const scale = Math.min(1, (width * cell.widthPx) / pixelWidth, (height * cell.heightPx) / pixelHeight);
	return [
		Math.max(1, Math.floor((pixelWidth * scale) / cell.widthPx)),
		Math.max(1, Math.floor((pixelHeight * scale) / cell.heightPx)),
	];
}

const LINEAR = Float64Array.from({ length: 256 }, (_, value) => {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function srgb(linear: number): number {
	const c = linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
	return Math.round(Math.max(0, Math.min(1, c)) * 255);
}

/**
 * Resample to columns x pixelRows. Each target pixel is a box over the source at least one source pixel wide,
 * centred on the target pixel, and averages in linear light every source pixel weighted by how much of it the box
 * covers. Shrinking this is an exact area average; enlarging it is bilinear interpolation, never repeated pixels.
 */
export function resample(image: RgbImage, columns: number, pixelRows: number): Uint8Array {
	const out = new Uint8Array(columns * pixelRows * 3);
	const scaleX = image.width / columns;
	const scaleY = image.height / pixelRows;
	const halfX = Math.max(1, scaleX) / 2;
	const halfY = Math.max(1, scaleY) / 2;
	const sum = [0, 0, 0];
	for (let y = 0; y < pixelRows; y++) {
		const centerY = (y + 0.5) * scaleY;
		const top = Math.max(0, centerY - halfY);
		const bottom = Math.min(image.height, centerY + halfY);
		for (let x = 0; x < columns; x++) {
			const centerX = (x + 0.5) * scaleX;
			const left = Math.max(0, centerX - halfX);
			const right = Math.min(image.width, centerX + halfX);
			sum.fill(0);
			let total = 0;
			for (let sy = Math.floor(top); sy < Math.ceil(bottom); sy++) {
				const wy = Math.min(bottom, sy + 1) - Math.max(top, sy);
				for (let sx = Math.floor(left); sx < Math.ceil(right); sx++) {
					const weight = wy * (Math.min(right, sx + 1) - Math.max(left, sx));
					const at = (sy * image.width + sx) * 3;
					sum[0]! += LINEAR[image.pixels[at]!]! * weight;
					sum[1]! += LINEAR[image.pixels[at + 1]!]! * weight;
					sum[2]! += LINEAR[image.pixels[at + 2]!]! * weight;
					total += weight;
				}
			}
			const at = (y * columns + x) * 3;
			for (let channel = 0; channel < 3; channel++) out[at + channel] = srgb(sum[channel]! / total);
		}
	}
	return out;
}

/** Half-block thumbnail: each cell shows two vertically stacked pixels, the top as ▀ foreground, the bottom as background. */
export function halfBlocks(image: RgbImage, columns: number, rows: number): string[] {
	const pixels = resample(image, columns, rows * 2);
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
	const blank = () => Array.from({ length: height }, () => " ".repeat(width));
	const file = frame.path ? readImageFile(frame.path) : undefined;
	if (isGraphics(mode) && file && frame.path) {
		const [columns, rows] = nativeCells(file.width, file.height, width, height);
		const row = Math.floor((height - rows) / 2);
		const col = Math.floor((width - columns) / 2);
		return { rows: blank(), image: { row, col, columns, rows, path: frame.path } };
	}
	if (mode === "text") {
		const size = file
			? ` · ${file.width}×${file.height}`
			: frame.rgb
				? ` · ${frame.rgb[0]?.length ?? 0}×${frame.rgb.length}`
				: "";
		return {
			rows: placeholder(
				theme,
				`frame · ${frame.camera}${size}`,
				"camera frames need Kitty, Ghostty, WezTerm, iTerm2 or truecolor",
				width,
				height,
			),
		};
	}
	const image = frame.rgb ? imageFromRgbRows(frame.rgb) : frame.path ? decodeImageFile(frame.path) : undefined;
	if (!image)
		return { rows: placeholder(theme, `frame · ${frame.camera}`, "image could not be decoded", width, height) };
	const [columns, rows] = fitCells(image.width, image.height, width, height);
	const left = Math.floor((width - columns) / 2);
	const top = Math.floor((height - rows) / 2);
	const block = blank();
	halfBlocks(image, columns, rows).forEach((line, index) => {
		block[top + index] = " ".repeat(left) + line + " ".repeat(width - left - columns);
	});
	return { rows: block };
}
