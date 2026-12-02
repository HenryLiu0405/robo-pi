import type { Theme } from "../theme/palette.ts";
import { fit, visibleWidth } from "./text.ts";

export interface PanelOptions {
	title: string;
	width: number;
	height: number;
	focus?: boolean;
	/** Dim text drawn at the right end of the top border. */
	meta?: string;
}

/** A rounded pane. Focus is shown by the border color alone: accent when focused, faint otherwise. */
export function panel(theme: Theme, body: string[], options: PanelOptions): string[] {
	const { width, height } = options;
	const border = (text: string) => theme.fg(options.focus ? "accent" : "faint", text);
	const inner = width - 4;
	const title = options.title
		? " " + (options.focus ? theme.bold(theme.fg("text", options.title)) : theme.fg("muted", options.title)) + " "
		: "";
	const meta = options.meta ? " " + options.meta + " " : "";
	const fill = Math.max(0, width - 4 - visibleWidth(title) - visibleWidth(meta));
	const top = border("╭─") + title + border("─".repeat(fill)) + meta + border("─╮");
	const rows = body.slice(0, height - 2);
	while (rows.length < height - 2) rows.push("");
	return [
		top,
		...rows.map((row) => border("│") + " " + fit(row, inner) + " " + border("│")),
		border("╰" + "─".repeat(width - 2) + "╯"),
	];
}

/** Uppercase dim section label, as in RECEIPT or EVIDENCE CHAIN. */
export function label(theme: Theme, text: string): string {
	return theme.fg("dim", text.toUpperCase());
}

/** Selected list rows get the selection surface and an accent bar on the left. */
export function selectRow(theme: Theme, row: string, width: number, selected: boolean): string {
	if (!selected) return " " + fit(row, width - 1);
	return theme.bg("selection", theme.fg("accent", "▌") + fit(row, width - 1));
}
