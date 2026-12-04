import { inflateSync } from "node:zlib";

/** Decoded 8-bit image as rows of [r, g, b] pixels. */
export interface RgbImage {
	width: number;
	height: number;
	/** width * height * 3 bytes, row-major. */
	pixels: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Decode a non-interlaced 8-bit PNG, the format pi_embodied saves camera frames in. Returns undefined for
 * anything else so callers can fall back to a text placeholder.
 */
export function decodePng(data: Buffer): RgbImage | undefined {
	if (data.length < 8 || !data.subarray(0, 8).equals(SIGNATURE)) return undefined;
	let offset = 8;
	let width = 0;
	let height = 0;
	let colorType = -1;
	let palette: Buffer | undefined;
	const chunks: Buffer[] = [];
	while (offset + 8 <= data.length) {
		const length = data.readUInt32BE(offset);
		const type = data.toString("ascii", offset + 4, offset + 8);
		const body = data.subarray(offset + 8, offset + 8 + length);
		offset += 12 + length;
		if (type === "IHDR") {
			width = body.readUInt32BE(0);
			height = body.readUInt32BE(4);
			const depth = body[8];
			colorType = body[9]!;
			if (depth !== 8 || body[12] !== 0 || CHANNELS[colorType] === undefined) return undefined;
		} else if (type === "PLTE") {
			palette = body;
		} else if (type === "IDAT") {
			chunks.push(body);
		} else if (type === "IEND") {
			break;
		}
	}
	const channels = CHANNELS[colorType];
	if (!width || !height || channels === undefined || (colorType === 3 && !palette)) return undefined;
	let raw: Buffer;
	try {
		raw = inflateSync(Buffer.concat(chunks));
	} catch {
		return undefined;
	}
	const stride = width * channels;
	if (raw.length < height * (stride + 1)) return undefined;
	const rows = new Uint8Array(height * stride);
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		const source = y * (stride + 1) + 1;
		for (let x = 0; x < stride; x++) {
			const left = x >= channels ? rows[y * stride + x - channels]! : 0;
			const up = y > 0 ? rows[(y - 1) * stride + x]! : 0;
			const corner = x >= channels && y > 0 ? rows[(y - 1) * stride + x - channels]! : 0;
			const value = raw[source + x]!;
			const predicted =
				filter === 1
					? left
					: filter === 2
						? up
						: filter === 3
							? (left + up) >> 1
							: filter === 4
								? paeth(left, up, corner)
								: 0;
			rows[y * stride + x] = (value + predicted) & 0xff;
		}
	}
	const pixels = new Uint8Array(width * height * 3);
	for (let i = 0; i < width * height; i++) {
		const at = i * channels;
		if (colorType === 3) {
			const index = rows[at]! * 3;
			pixels.set([palette![index]!, palette![index + 1]!, palette![index + 2]!], i * 3);
		} else if (channels <= 2) {
			pixels.set([rows[at]!, rows[at]!, rows[at]!], i * 3);
		} else {
			pixels.set([rows[at]!, rows[at + 1]!, rows[at + 2]!], i * 3);
		}
	}
	return { width, height, pixels };
}

/** Build an image from the nested [row][column][r, g, b] arrays that recorded observations store. */
export function imageFromRgbRows(rows: readonly (readonly (readonly number[])[])[]): RgbImage | undefined {
	const height = rows.length;
	const width = rows[0]?.length ?? 0;
	if (!height || !width) return undefined;
	const pixels = new Uint8Array(width * height * 3);
	rows.forEach((row, y) => {
		row.forEach((pixel, x) => {
			pixels.set([pixel[0] ?? 0, pixel[1] ?? 0, pixel[2] ?? 0], (y * width + x) * 3);
		});
	});
	return { width, height, pixels };
}
