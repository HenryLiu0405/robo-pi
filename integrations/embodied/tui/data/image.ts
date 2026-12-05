import { readFileSync } from "node:fs";
import { getJpegDimensions, getPngDimensions } from "@earendil-works/pi-tui";
import { PhotonImage } from "@silvia-odwyer/photon-node";
import { decodePng, type RgbImage } from "./png.ts";

/** A camera frame file as the terminal receives it: the original bytes plus their size in pixels. */
export interface ImageFile {
	mime: "image/png" | "image/jpeg";
	base64: string;
	width: number;
	height: number;
}

const files = new Map<string, ImageFile | undefined>();
const pixels = new Map<string, RgbImage | undefined>();
const pngs = new Map<string, string | undefined>();

function mimeOf(bytes: Buffer): ImageFile["mime"] | undefined {
	if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
	if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
	return undefined;
}

/** Read a PNG or JPEG frame once. Anything else, or a file that cannot be read, is undefined. */
export function readImageFile(path: string): ImageFile | undefined {
	if (files.has(path)) return files.get(path);
	let file: ImageFile | undefined;
	try {
		const bytes = readFileSync(path);
		const mime = mimeOf(bytes);
		const base64 = bytes.toString("base64");
		const size =
			mime === "image/png" ? getPngDimensions(base64) : mime === "image/jpeg" ? getJpegDimensions(base64) : null;
		if (mime && size) file = { mime, base64, width: size.widthPx, height: size.heightPx };
	} catch {
		file = undefined;
	}
	files.set(path, file);
	return file;
}

/** Run fn on the frame decoded by photon, freeing the wasm image afterwards. */
function withPhoton<T>(file: ImageFile, fn: (image: PhotonImage) => T): T | undefined {
	let image: PhotonImage | undefined;
	try {
		image = PhotonImage.new_from_byteslice(new Uint8Array(Buffer.from(file.base64, "base64")));
		return fn(image);
	} catch {
		return undefined;
	} finally {
		image?.free();
	}
}

/** Pixels of a frame for the half-block thumbnail. PNG decodes here; JPEG goes through photon. */
export function decodeImageFile(path: string): RgbImage | undefined {
	if (pixels.has(path)) return pixels.get(path);
	const file = readImageFile(path);
	let image: RgbImage | undefined;
	if (file?.mime === "image/png") {
		image = decodePng(Buffer.from(file.base64, "base64"));
	} else if (file) {
		image = withPhoton(file, (photon) => {
			const width = photon.get_width();
			const height = photon.get_height();
			const rgba = photon.get_raw_pixels();
			const rgb = new Uint8Array(width * height * 3);
			for (let i = 0; i < width * height; i++) rgb.set(rgba.subarray(i * 4, i * 4 + 3), i * 3);
			return { width, height, pixels: rgb };
		});
	}
	pixels.set(path, image);
	return image;
}

/** The frame as base64 PNG, which is all the Kitty graphics protocol accepts. JPEG is converted losslessly. */
export function pngBase64(path: string): string | undefined {
	if (pngs.has(path)) return pngs.get(path);
	const file = readImageFile(path);
	const png =
		file?.mime === "image/png"
			? file.base64
			: file
				? withPhoton(file, (photon) => Buffer.from(photon.get_bytes()).toString("base64"))
				: undefined;
	pngs.set(path, png);
	return png;
}
