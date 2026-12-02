import type { RgbColor, TerminalColors } from "@earendil-works/pi-tui";
import type { Appearance } from "./palette.ts";

export type ThemeChoice = Appearance | "auto";

export function parseThemeChoice(value: string | undefined): ThemeChoice | undefined {
	const normalized = value?.trim().toLowerCase();
	return normalized === "dark" || normalized === "light" || normalized === "auto" ? normalized : undefined;
}

/** The --theme flag wins, then ROBO_PI_THEME, then auto. An invalid flag is an error; an invalid variable is ignored. */
export function resolveThemeChoice(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): ThemeChoice {
	if (flag !== undefined) {
		const choice = parseThemeChoice(flag);
		if (!choice) throw new Error("--theme takes dark, light or auto, not " + JSON.stringify(flag));
		return choice;
	}
	return parseThemeChoice(env.ROBO_PI_THEME) ?? "auto";
}

function luminance({ r, g, b }: RgbColor): number {
	const channel = (value: number) => {
		const v = value / 255;
		return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: RgbColor, b: RgbColor): number {
	const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (high! + 0.05) / (low! + 0.05);
}

/**
 * Dark when white text reads better on the background than black text. This is the fallback rule of Pi's
 * terminalAppearance() in packages/coding-agent/src/modes/interactive/theme/system-theme.ts.
 */
export function appearanceOfBackground(background: RgbColor): Appearance {
	const white = { r: 255, g: 255, b: 255 };
	const black = { r: 0, g: 0, b: 0 };
	return contrastRatio(white, background) >= contrastRatio(black, background) ? "dark" : "light";
}

/** COLORFGBG is fg;bg or fg;xpm;bg. Like Pi and Vim, ANSI indices 0-6 and 8 are dark backgrounds, 7 and 9-15 light. */
export function appearanceFromColorFgBg(env: NodeJS.ProcessEnv = process.env): Appearance | undefined {
	const bg = env.COLORFGBG?.split(";").at(-1)?.trim();
	if (!bg || !/^\d{1,2}$/.test(bg)) return undefined;
	const index = Number(bg);
	if (index > 15) return undefined;
	return index <= 6 || index === 8 ? "dark" : "light";
}

/** The terminal's OSC 11 background decides; without one, COLORFGBG; without that, dark. */
export function detectAppearance(colors: TerminalColors, env: NodeJS.ProcessEnv = process.env): Appearance {
	if (colors.background) return appearanceOfBackground(colors.background);
	return appearanceFromColorFgBg(env) ?? "dark";
}
