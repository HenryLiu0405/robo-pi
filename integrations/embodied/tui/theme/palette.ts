import {
	backgroundAnsi,
	type Color,
	colorToRgb,
	foregroundAnsi,
	okhslColor,
	type RgbColor,
	type TerminalColorMode,
} from "@earendil-works/pi-tui";

/**
 * Robo-Pi colors. Each foreground token has one meaning on every screen, so a color always answers the same question.
 * Values are OKHSL [hue, saturation %, lightness %] taken from Pi's own themes
 * (packages/coding-agent/src/modes/interactive/theme/{dark,light}.json). The light theme darkens the semantic colors
 * so they keep at least 4.5:1 contrast on a white terminal and 4:1 on the selection bar.
 */
export type Appearance = "dark" | "light";

export type Token =
	| "text"
	| "muted"
	| "dim"
	| "faint"
	/** The agent or model, and keyboard focus. Pi's accent (violet). */
	| "accent"
	/** A Python cell (blue). */
	| "cell"
	/** A robot.call to a Tool (cyan). */
	| "call"
	/** An action submitted to the robot (orange). */
	| "action"
	/** Something measured and fine: receipt executed, check passed, verifier passed (green). */
	| "ok"
	/** A blocker or failure (red). */
	| "error"
	/** A Skill read, a warning or work in progress (yellow). */
	| "skill";

export type Surface = "background" | "surface" | "selection" | "okBg" | "errorBg" | "accentBg";

type Okhsl = readonly [number, number, number];

export const PALETTES: Record<Appearance, Record<Token | Surface, Okhsl>> = {
	dark: {
		text: [234, 3, 89],
		muted: [229, 6, 67],
		dim: [229, 8, 56],
		faint: [237, 7, 33],
		accent: [295, 50, 67],
		cell: [232, 54, 67],
		call: [202, 58, 67],
		action: [52, 67, 67],
		ok: [159, 59, 67],
		error: [20, 72, 67],
		skill: [83, 88, 67],
		background: [262, 12, 11],
		surface: [262, 11, 15],
		selection: [233, 41, 24],
		okBg: [158, 46, 25],
		errorBg: [19, 54, 25],
		accentBg: [295, 42, 24],
	},
	light: {
		text: [225, 5, 27],
		muted: [229, 8, 43],
		dim: [229, 7, 54],
		faint: [235, 7, 72],
		accent: [295, 60, 44],
		cell: [231, 68, 43],
		call: [203, 73, 40],
		action: [52, 84, 42],
		ok: [159, 75, 40],
		error: [20, 91, 44],
		skill: [83, 99, 40],
		background: [17, 5, 98],
		surface: [17, 3, 94],
		selection: [235, 19, 91],
		okBg: [156, 21, 91],
		errorBg: [24, 23, 91],
		accentBg: [295, 25, 91],
	},
};

export interface Theme {
	readonly name: Appearance;
	readonly mode: TerminalColorMode;
	fg(token: Token, text: string): string;
	bg(surface: Surface, text: string): string;
	bold(text: string): string;
	italic(text: string): string;
	rgb(name: Token | Surface): RgbColor;
}

export function themeColor(appearance: Appearance, name: Token | Surface): Color {
	const [h, s, l] = PALETTES[appearance][name];
	return okhslColor(h, s / 100, l / 100);
}

export function createTheme(name: Appearance, mode: TerminalColorMode = "truecolor"): Theme {
	const fgCodes = new Map<string, string>();
	const bgCodes = new Map<string, string>();
	const fgCode = (token: Token) => {
		let code = fgCodes.get(token);
		if (code === undefined) {
			code = foregroundAnsi(themeColor(name, token), mode);
			fgCodes.set(token, code);
		}
		return code;
	};
	const bgCode = (surface: Surface) => {
		let code = bgCodes.get(surface);
		if (code === undefined) {
			code = backgroundAnsi(themeColor(name, surface), mode);
			bgCodes.set(surface, code);
		}
		return code;
	};
	return {
		name,
		mode,
		fg: (token, text) => fgCode(token) + text + "\x1b[39m",
		// Nested styles reset the background with SGR 49, so restore ours after each reset.
		bg: (surface, text) => bgCode(surface) + text.replaceAll("\x1b[49m", bgCode(surface)) + "\x1b[49m",
		bold: (text) => "\x1b[1m" + text + "\x1b[22m",
		italic: (text) => "\x1b[3m" + text + "\x1b[23m",
		rgb: (token) => colorToRgb(themeColor(name, token)),
	};
}
