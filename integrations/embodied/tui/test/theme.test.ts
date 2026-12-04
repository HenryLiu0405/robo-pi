import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseArgs } from "../launch.ts";
import {
	appearanceFromColorFgBg,
	appearanceOfBackground,
	contrastRatio,
	detectAppearance,
	parseThemeChoice,
	resolveThemeChoice,
} from "../theme/detect.ts";
import { type Appearance, createTheme, type Token } from "../theme/palette.ts";

describe("theme choice", () => {
	it("parses dark, light and auto in any case", () => {
		assert.equal(parseThemeChoice(" Light "), "light");
		assert.equal(parseThemeChoice("AUTO"), "auto");
		assert.equal(parseThemeChoice("solarized"), undefined);
	});

	it("prefers the flag, then ROBO_PI_THEME, then auto", () => {
		assert.equal(resolveThemeChoice("dark", { ROBO_PI_THEME: "light" }), "dark");
		assert.equal(resolveThemeChoice(undefined, { ROBO_PI_THEME: "light" }), "light");
		assert.equal(resolveThemeChoice(undefined, { ROBO_PI_THEME: "nope" }), "auto");
		assert.equal(resolveThemeChoice(undefined, {}), "auto");
		assert.throws(() => resolveThemeChoice("nope", {}), /--theme takes dark, light or auto/);
	});

	it("reads the theme from the command line", () => {
		assert.equal(parseArgs(["doctor", "--theme=light"], {}).theme, "light");
		assert.equal(parseArgs(["replay", "dir"], { ROBO_PI_THEME: "dark" }).theme, "dark");
	});
});

describe("terminal background", () => {
	it("uses the OSC 11 background first", () => {
		assert.equal(detectAppearance({ background: { r: 250, g: 250, b: 248 } }, { COLORFGBG: "15;0" }), "light");
		assert.equal(detectAppearance({ background: { r: 30, g: 30, b: 36 } }, { COLORFGBG: "0;15" }), "dark");
	});

	it("falls back to COLORFGBG, then dark", () => {
		assert.equal(detectAppearance({}, { COLORFGBG: "0;15" }), "light");
		assert.equal(detectAppearance({}, { COLORFGBG: "15;default;0" }), "dark");
		assert.equal(detectAppearance({}, {}), "dark");
	});

	it("parses COLORFGBG like Pi and Vim", () => {
		assert.equal(appearanceFromColorFgBg({ COLORFGBG: "15;8" }), "dark");
		assert.equal(appearanceFromColorFgBg({ COLORFGBG: "0;7" }), "light");
		assert.equal(appearanceFromColorFgBg({ COLORFGBG: "0;default" }), undefined);
		assert.equal(appearanceFromColorFgBg({ COLORFGBG: "0;99" }), undefined);
	});

	it("calls mid-grey backgrounds by which text color reads better", () => {
		assert.equal(appearanceOfBackground({ r: 128, g: 128, b: 128 }), "light");
		assert.equal(appearanceOfBackground({ r: 90, g: 90, b: 90 }), "dark");
	});
});

describe("palette contrast", () => {
	const meaning: Token[] = ["text", "muted", "accent", "cell", "call", "action", "ok", "error", "skill"];
	for (const appearance of ["dark", "light"] as Appearance[]) {
		const theme = createTheme(appearance);
		it(`${appearance}: every meaning color clears 4.5:1 on the background`, () => {
			for (const token of meaning) {
				const ratio = contrastRatio(theme.rgb(token), theme.rgb("background"));
				assert.ok(ratio >= 4.5, `${token} is ${ratio.toFixed(2)}:1`);
			}
		});
		it(`${appearance}: meaning colors clear 4:1 on the selection bar`, () => {
			for (const token of meaning) {
				const ratio = contrastRatio(theme.rgb(token), theme.rgb("selection"));
				assert.ok(ratio >= 4, `${token} is ${ratio.toFixed(2)}:1`);
			}
		});
	}
});
