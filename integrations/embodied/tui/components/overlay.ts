import type { KeybindingsManager } from "@earendil-works/pi-tui";
import { GLOSSARY } from "../glossary.ts";
import { ROBO_KEYBINDINGS, type RoboKeybinding } from "../keybindings.ts";
import type { Theme } from "../theme/palette.ts";
import { hintKey, keyName } from "./chrome.ts";
import { fit, visibleWidth, wrap } from "./text.ts";

/** A centered box drawn over the screen: an accent border, a title, and a footer line of keys. */
function box(theme: Theme, title: string, body: string[], footer: string, width: number): string[] {
	const border = (text: string) => theme.fg("accent", text);
	const inner = width - 4;
	const head = ` ${theme.bold(theme.fg("text", title))} `;
	const top = border("╭─") + head + border(`${"─".repeat(Math.max(0, width - 4 - visibleWidth(head)))}─╮`);
	const row = (text: string) => theme.bg("background", `${border("│")} ${fit(text, inner)} ${border("│")}`);
	return [
		theme.bg("background", top),
		...body.map(row),
		row(""),
		row(footer),
		theme.bg("background", border(`╰${"─".repeat(width - 2)}╯`)),
	];
}

export interface OverlayBox {
	lines: string[];
	width: number;
}

/** Every Robo-Pi key with what it does, read from the keybinding definitions so rebinding shows here too. */
export function keysOverlay(theme: Theme, keys: KeybindingsManager, maxWidth: number, maxHeight: number): OverlayBox {
	const width = Math.min(maxWidth, 64);
	const ids = Object.keys(ROBO_KEYBINDINGS) as RoboKeybinding[];
	const rows = ids.map((id) => {
		const bound = keys
			.getKeys(id)
			.map((key) => keyName([key]))
			.join(" ");
		return `  ${theme.bold(theme.fg("text", fit(bound, 14)))}${theme.fg("muted", ROBO_KEYBINDINGS[id].description)}`;
	});
	const body = [theme.fg("dim", "Rebind any of these in ~/.pi/agent/keybindings.json."), "", ...rows].slice(
		0,
		maxHeight - 4,
	);
	const footer =
		theme.bold(theme.fg("text", hintKey(keys, "robo.glossary"))) +
		theme.fg("dim", " glossary") +
		theme.fg("faint", "  ·  ") +
		theme.bold(theme.fg("text", hintKey(keys, "robo.back"))) +
		theme.fg("dim", " close");
	return { lines: box(theme, "Keys", body, footer, width), width };
}

/** The glossary as a scrollable list of terms with plain-language definitions. */
export function glossaryOverlay(
	theme: Theme,
	keys: KeybindingsManager,
	scroll: number,
	maxWidth: number,
	maxHeight: number,
): OverlayBox {
	const width = Math.min(maxWidth, 84);
	const inner = width - 4;
	const termWidth = 22;
	const rows: string[] = [];
	for (const entry of GLOSSARY) {
		const lines = wrap(entry.definition, inner - termWidth);
		lines.forEach((line, index) => {
			const term = index === 0 ? theme.bold(theme.fg("accent", fit(entry.term, termWidth))) : " ".repeat(termWidth);
			rows.push(term + theme.fg("muted", line));
		});
	}
	const room = Math.max(3, maxHeight - 5);
	const offset = Math.max(0, Math.min(scroll, rows.length - room));
	const position = theme.fg("dim", offset + room < rows.length ? "↓ more · " : "");
	const footer =
		position +
		theme.bold(theme.fg("text", hintKey(keys, ["robo.up", "robo.down"]))) +
		theme.fg("dim", " scroll") +
		theme.fg("faint", "  ·  ") +
		theme.bold(theme.fg("text", hintKey(keys, "robo.back"))) +
		theme.fg("dim", " close");
	return {
		lines: box(
			theme,
			"Glossary · robotics words in plain language",
			rows.slice(offset, offset + room),
			footer,
			width,
		),
		width,
	};
}

/** Rows the glossary takes at a screen width, so scrolling can stop at its end. */
export function glossaryLength(width: number): number {
	const inner = Math.min(width, 84) - 4;
	return GLOSSARY.reduce((sum, entry) => sum + wrap(entry.definition, inner - 22).length, 0);
}
