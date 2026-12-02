import { okhslColor } from "../../../packages/tui/src/colors.ts";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "../../../packages/tui/src/utils.ts";

const hex = (h: number, s: number, l: number) => {
	const c = okhslColor(h, s / 100, l / 100) as unknown as { r: number; g: number; b: number };
	return [c.r, c.g, c.b].map((v) => Math.round(v <= 1 && !Number.isInteger(v) ? v * 255 : v)) as [number, number, number];
};

// Pi dark theme tokens (packages/coding-agent/src/modes/interactive/theme/dark.json) plus two surfaces.
export const C = {
	text: hex(234, 3, 89),
	muted: hex(229, 6, 67),
	dim: hex(229, 8, 52),
	faint: hex(237, 7, 33),
	violet: hex(295, 50, 67),
	blue: hex(232, 54, 67),
	cyan: hex(202, 58, 67),
	green: hex(159, 59, 67),
	red: hex(20, 72, 67),
	yellow: hex(83, 88, 67),
	orange: hex(52, 67, 67),
	bg: hex(262, 12, 11),
	surface: hex(262, 11, 14),
	raised: hex(262, 11, 18),
	selBg: hex(233, 41, 24),
	okBg: hex(158, 46, 20),
	errBg: hex(19, 54, 21),
	violetBg: hex(295, 42, 22),
};
type RGB = [number, number, number];
const sgr = (open: string, close: string) => (s: string) => "\x1b[" + open + "m" + s + "\x1b[" + close + "m";
export const fg = (c: RGB) => sgr("38;2;" + c.join(";"), "39");
export const bgc = (c: RGB) => (s: string) => "\x1b[48;2;" + c.join(";") + "m" + s.replaceAll("\x1b[49m", "\x1b[48;2;" + c.join(";") + "m") + "\x1b[49m";
export const bold = sgr("1", "22");
export const dim = sgr("2", "22");
export const italic = sgr("3", "23");
export const under = sgr("4", "24");
export const t = {
	text: fg(C.text), muted: fg(C.muted), dim: fg(C.dim), faint: fg(C.faint), violet: fg(C.violet), blue: fg(C.blue),
	cyan: fg(C.cyan), green: fg(C.green), red: fg(C.red), yellow: fg(C.yellow), orange: fg(C.orange),
};
export { visibleWidth, wrapTextWithAnsi };

export function fit(s: string, w: number): string {
	const cut = visibleWidth(s) > w ? truncateToWidth(s, w, "…") : s;
	return cut + " ".repeat(Math.max(0, w - visibleWidth(cut)));
}
export const right = (l: string, r: string, w: number) => fit(l + " ".repeat(Math.max(1, w - visibleWidth(l) - visibleWidth(r))) + r, w);
export const center = (s: string, w: number) => fit(" ".repeat(Math.max(0, Math.floor((w - visibleWidth(s)) / 2))) + s, w);

export interface Img { x: number; y: number; w: number; h: number; path: string }
export interface Screen { lines: string[]; images: Img[] }

// A rounded panel. Focused panels draw their border in the accent; others in a faint rule.
export function panel(title: string, body: string[], w: number, h: number, opts: { focus?: boolean; meta?: string; pad?: number } = {}): string[] {
	const b = opts.focus ? t.violet : t.faint;
	const pad = opts.pad ?? 1;
	const inner = w - 2 - pad * 2;
	const head = title ? " " + (opts.focus ? bold(t.text(title)) : t.muted(title)) + " " : "";
	const meta = opts.meta ? " " + opts.meta + " " : "";
	const fill = Math.max(0, w - 3 - visibleWidth(head) - visibleWidth(meta) - 1);
	const top = b("╭─") + head + b("─".repeat(fill)) + meta + b("─╮");
	const rows = body.slice(0, h - 2);
	while (rows.length < h - 2) rows.push("");
	return [top, ...rows.map((r) => b("│") + " ".repeat(pad) + fit(r, inner) + " ".repeat(pad) + b("│")), b("╰" + "─".repeat(w - 2) + "╯")];
}

export function hjoin(cols: string[][], widths: number[], gap = 1): string[] {
	const h = Math.max(...cols.map((c) => c.length));
	const out: string[] = [];
	for (let i = 0; i < h; i++) out.push(cols.map((c, j) => fit(c[i] ?? "", widths[j]!)).join(" ".repeat(gap)));
	return out;
}

export function keys(pairs: [string, string][]): string {
	return pairs.map(([k, v]) => bold(t.text(k)) + " " + t.dim(v)).join(t.faint("  ·  "));
}

export function header(crumbs: string[], rightText: string, w: number): string {
	const logo = t.violet("◆") + " " + bold(t.text("robo-pi"));
	const path = crumbs.map((c, i) => (i === crumbs.length - 1 ? t.text(c) : t.muted(c))).join(t.faint(" › "));
	return bgc(C.surface)(right(" " + logo + t.faint("  │  ") + path, rightText + " ", w));
}

export function footer(pairs: [string, string][], w: number, status = ""): string {
	return bgc(C.surface)(right(" " + keys(pairs), status + " ", w));
}

export function frame(screen: string[], w: number, h: number): string[] {
	const out = screen.slice(0, h).map((l) => fit(l, w));
	while (out.length < h) out.push(" ".repeat(w));
	return out;
}

// Half-block thumbnail from an RGB array: two pixel rows per terminal row; works in any truecolor terminal.
export function halfBlocks(rgb: number[][][], scale = 1): string[] {
	const rows: string[] = [];
	const H = rgb.length, W = rgb[0]!.length;
	for (let y = 0; y < H * scale; y += 2) {
		let line = "";
		for (let x = 0; x < W * scale; x++) {
			const top = rgb[Math.floor(y / scale)]![Math.floor(x / scale)]! as RGB;
			const bot = (rgb[Math.floor((y + 1) / scale)] ?? rgb[H - 1]!)[Math.floor(x / scale)]! as RGB;
			line += "\x1b[38;2;" + top.join(";") + "m\x1b[48;2;" + bot.join(";") + "m▀\x1b[39m\x1b[49m";
		}
		rows.push(line);
	}
	return rows;
}

