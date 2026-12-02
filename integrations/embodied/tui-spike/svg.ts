// Convert ANSI screens to SVG on a strict cell grid, with image placements drawn where a Kitty/iTerm2 terminal would draw them.
import { readFileSync } from "node:fs";
import { visibleWidth } from "../../../packages/tui/src/utils.ts";
import { C, type Img } from "./kit.ts";

const CW = 9.6, CH = 21, FS = 15.5, PADX = 22, PADY = 16, BAR = 34;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const rgb = (c: number[]) => "rgb(" + c.join(",") + ")";

export function toSvg(lines: string[], images: Img[], cols: number, title: string): string {
	const W = cols * CW + PADX * 2, H = lines.length * CH + PADY * 2 + BAR;
	const bgs: string[] = [], texts: string[] = [];
	const seg = new Intl.Segmenter();
	lines.forEach((line, row) => {
		let fgc: number[] | null = null, bgcol: number[] | null = null, b = false, d = false, it = false, u = false;
		let col = 0;
		const y = PADY + BAR + row * CH;
		for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
			if (!part) continue;
			if (part.startsWith("\x1b[")) {
				const codes = part.slice(2, -1).split(";").map(Number);
				for (let i = 0; i < codes.length; i++) {
					const k = codes[i]!;
					if (k === 0) { fgc = bgcol = null; b = d = it = u = false; }
					else if (k === 1) b = true; else if (k === 2) d = true; else if (k === 3) it = true; else if (k === 4) u = true;
					else if (k === 22) b = d = false; else if (k === 23) it = false; else if (k === 24) u = false;
					else if (k === 39) fgc = null; else if (k === 49) bgcol = null;
					else if ((k === 38 || k === 48) && codes[i + 1] === 2) { const c = codes.slice(i + 2, i + 5); if (k === 38) fgc = c; else bgcol = c; i += 4; }
				}
				continue;
			}
			for (const { segment } of seg.segment(part)) {
				const w = Math.max(1, visibleWidth(segment));
				const x = PADX + col * CW;
				if (bgcol) bgs.push('<rect x="' + x.toFixed(1) + '" y="' + y + '" width="' + (w * CW + 0.6).toFixed(1) + '" height="' + (CH + 0.5) + '" fill="' + rgb(bgcol) + '"/>');
				const color = fgc ?? C.text;
				if (segment === "▀" || segment === "▄" || segment === "█") {
					const top = segment === "▄" ? CH / 2 : 0, hh = segment === "█" ? CH : CH / 2;
					bgs.push('<rect x="' + x.toFixed(1) + '" y="' + (y + top) + '" width="' + (CW + 0.6).toFixed(1) + '" height="' + (hh + 0.5) + '" fill="' + rgb(color) + '"/>');
				} else if (segment.trim()) {
					const op = d ? ' opacity="0.6"' : "";
					texts.push('<text x="' + x.toFixed(1) + '" y="' + (y + CH * 0.74).toFixed(1) + '" fill="' + rgb(color) + '"' + (b ? ' font-weight="700"' : "") + (it ? ' font-style="italic"' : "") + op + (u ? ' text-decoration="underline"' : "") + ' textLength="' + (w * CW).toFixed(1) + '" lengthAdjust="spacingAndGlyphs">' + esc(segment) + "</text>");
				}
				col += w;
			}
		}
	});
	const imgs = images.map((im) => {
		const data = readFileSync(im.path).toString("base64");
		const mime = im.path.endsWith(".png") ? "image/png" : "image/jpeg";
		return '<image x="' + (PADX + im.x * CW) + '" y="' + (PADY + BAR + im.y * CH) + '" width="' + im.w * CW + '" height="' + im.h * CH + '" preserveAspectRatio="xMidYMid meet" href="data:' + mime + ";base64," + data + '"/>';
	});
	const chrome = '<rect width="' + W + '" height="' + H + '" rx="12" fill="' + rgb(C.bg) + '"/>' +
		'<rect width="' + W + '" height="' + BAR + '" rx="12" fill="rgb(38,36,46)"/><rect y="' + (BAR - 12) + '" width="' + W + '" height="12" fill="rgb(38,36,46)"/>' +
		[0, 1, 2].map((i) => '<circle cx="' + (22 + i * 20) + '" cy="17" r="6" fill="' + ["#ff5f57", "#febc2e", "#28c840"][i] + '"/>').join("") +
		'<text x="' + W / 2 + '" y="22" fill="rgb(150,150,160)" font-size="13" text-anchor="middle" font-family="-apple-system, Helvetica">' + esc(title) + "</text>";
	return '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '">' +
		'<style>text{font-family:"MonoLisa","JetBrains Mono","Menlo",monospace;font-size:' + FS + 'px;white-space:pre}</style>' +
		chrome + bgs.join("") + texts.join("") + imgs.join("") + "</svg>";
}

