import { Markdown, type MarkdownTheme } from "@earendil-works/pi-tui";
import type { Theme } from "../theme/palette.ts";

/**
 * Skill files through pi-tui's Markdown component. Headings use `skill` (a Skill being read), code uses `cell`
 * (Python the model would run), links and borders stay quiet so the meaning colors keep their weight.
 */
function markdownTheme(theme: Theme): MarkdownTheme {
	return {
		heading: (text) => theme.bold(theme.fg("skill", text)),
		link: (text) => theme.fg("text", text),
		linkUrl: (text) => theme.fg("dim", text),
		code: (text) => theme.fg("cell", text),
		codeBlock: (text) => theme.fg("cell", text),
		codeBlockBorder: (text) => theme.fg("faint", text),
		quote: (text) => theme.fg("muted", text),
		quoteBorder: (text) => theme.fg("faint", text),
		hr: (text) => theme.fg("faint", text),
		listBullet: (text) => theme.fg("dim", text),
		bold: (text) => theme.bold(text),
		italic: (text) => theme.italic(text),
		strikethrough: (text) => text,
		underline: (text) => text,
	};
}

const rendered = new Map<string, string[]>();

/** Markdown as styled rows of at most width columns. Rendering is cached per text, width and theme. */
export function markdownRows(theme: Theme, text: string, width: number): string[] {
	const key = `${theme.name}:${theme.mode}:${width}:${text}`;
	let rows = rendered.get(key);
	if (!rows) {
		rows = new Markdown(text.replace(/^---\n[\s\S]*?\n---\n/, ""), 0, 0, markdownTheme(theme)).render(width);
		if (rendered.size > 64) rendered.clear();
		rendered.set(key, rows);
	}
	return rows;
}
