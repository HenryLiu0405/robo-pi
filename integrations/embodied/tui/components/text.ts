import { sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export { visibleWidth, wrapTextWithAnsi };

/** Pad or cut a styled string to exactly width columns. */
export function fit(text: string, width: number): string {
	if (width <= 0) return "";
	const cut = visibleWidth(text) > width ? truncateToWidth(text, width, "…") : text;
	return cut + " ".repeat(Math.max(0, width - visibleWidth(cut)));
}

/** Left text and right text on one row of exactly width columns. The left side gives way first. */
export function spread(left: string, right: string, width: number): string {
	const room = width - visibleWidth(right) - 1;
	if (room < 1) return fit(right, width);
	return fit(`${fit(left, room)} ${right}`, width);
}

/** Lay columns side by side. Every column is padded to its width so rows line up. */
export function columns(blocks: string[][], widths: number[], gap = 1): string[] {
	const height = Math.max(0, ...blocks.map((block) => block.length));
	const rows: string[] = [];
	for (let row = 0; row < height; row++) {
		rows.push(blocks.map((block, index) => fit(block[row] ?? "", widths[index]!)).join(" ".repeat(gap)));
	}
	return rows;
}

/** Pad or cut a list of rows to exactly height rows of width columns. */
export function frameRows(rows: string[], width: number, height: number): string[] {
	const out = rows.slice(0, height).map((row) => fit(row, width));
	while (out.length < height) out.push(" ".repeat(width));
	return out;
}

/** Wrap plain or styled text to width and indent continuation rows. */
export function wrap(text: string, width: number, indent = ""): string[] {
	const lines = wrapTextWithAnsi(text, Math.max(1, width - visibleWidth(indent)));
	return lines.map((line, index) => (index === 0 ? line : indent + line));
}

/**
 * Wrap plain text to width with a hanging indent: the first row keeps the full width and later rows start with
 * indent. A word longer than a row, like a path, breaks after a "/" so no folder name is split. Style the rows
 * afterwards; the text must not contain escape codes.
 */
export function hang(text: string, width: number, indent: string): string[] {
	const lines: string[] = [];
	let rest = text;
	while (rest) {
		const room = Math.max(1, lines.length ? width - visibleWidth(indent) : width);
		const [line = ""] = wrapTextWithAnsi(rest, room);
		if (!line) break;
		let take = line.length;
		const next = rest[take];
		if (next !== undefined && next !== " " && !line.endsWith(" ")) {
			const cut = Math.max(line.lastIndexOf("/"), line.lastIndexOf(" ")) + 1;
			if (cut > 1) take = cut;
		}
		const row = rest.slice(0, take).trimEnd();
		lines.push(lines.length ? indent + row : row);
		rest = rest.slice(take).replace(/^ +/, "");
	}
	return lines.length ? lines : [""];
}

/** Draw box rows over base rows with the box's top-left corner at (row, col). */
export function overlay(base: string[], box: string[], row: number, col: number, width: number): string[] {
	const out = [...base];
	box.forEach((line, index) => {
		const target = row + index;
		if (target < 0 || target >= out.length) return;
		const under = out[target]!;
		const boxWidth = visibleWidth(line);
		out[target] =
			sliceByColumn(under, 0, col, true) +
			"\x1b[0m" +
			line +
			"\x1b[0m" +
			sliceByColumn(under, col + boxWidth, Math.max(0, width - col - boxWidth), true);
	});
	return out;
}

/** Shorten a long identifier to its head and tail: 2415779e…37c7. */
export function shortId(value: string | null | undefined, head = 4, tail = 4): string {
	if (!value) return "—";
	const bare = value.replace(/^(resource|observation):/, "");
	return bare.length <= head + tail + 1 ? bare : `${bare.slice(0, head)}…${bare.slice(-tail)}`;
}

export function formatSeconds(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return "—";
	if (seconds < 0.1) return "<0.1 s";
	if (seconds < 9.95) return `${seconds.toFixed(1)} s`;
	const whole = Math.round(seconds);
	return whole < 60 ? `${whole} s` : formatClock(whole);
}

/** m:ss, or h:mm:ss from an hour on when the display has room for hours. */
export function formatClock(seconds: number, largestUnit: "hours" | "minutes" = "hours"): string {
	const whole = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
	const minutes = Math.floor(whole / 60);
	const rest = String(whole % 60).padStart(2, "0");
	if (largestUnit === "minutes" || minutes < 60) return `${minutes}:${rest}`;
	return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${rest}`;
}

export function formatNumber(value: number, digits = 3): string {
	return Number.isInteger(value) ? String(value) : value.toFixed(digits);
}

export function formatVector(values: readonly number[], digits = 3): string {
	return values
		.map((value) => (value < 0 ? `−${formatNumber(-value, digits)}` : formatNumber(value, digits)))
		.join(" ");
}

/** 950, 12.3k, 3.59M: three significant figures from a thousand on. */
export function formatTokens(count: number): string {
	if (!Number.isFinite(count)) return "—";
	const whole = Math.round(count);
	const short = (value: number) =>
		value
			.toPrecision(3)
			.replace(/(\.\d*?)0+$/, "$1")
			.replace(/\.$/, "");
	if (whole < 1000) return String(whole);
	if (whole < 999_500) return `${short(whole / 1000)}k`;
	if (whole < 999_500_000) return `${short(whole / 1_000_000)}M`;
	return `${short(whole / 1_000_000_000)}B`;
}
