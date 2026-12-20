import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { after, describe, it } from "node:test";
import {
	type AppModel,
	doctorModel,
	homeModel,
	libraryModel,
	newRunModel,
	renderApp,
	replayModel,
	watchModel,
} from "../app.ts";
import { loadDoctorReport } from "../data/doctor.ts";
import type { Probe } from "../data/newrun.ts";
import { loadTrial } from "../data/trial.ts";
import { createKeybindings } from "../keybindings.ts";
import { REPOSITORY_ROOT } from "../launch.ts";
import { type NewRunState, startProgress } from "../screens/newrun.ts";
import { type Appearance, createTheme, PALETTES, type Surface, type Theme, type Token } from "../theme/palette.ts";
import { FIXTURES, fixedPaths, fixtureWorkspace, playFixture, SNAPSHOTS, visible } from "./helpers.ts";

const UPDATE = process.env.ROBO_UPDATE_SNAPSHOTS === "1";
const SIZES = [
	[120, 36],
	[160, 44],
] as const;
const APPEARANCES: Appearance[] = ["dark", "light"];

/** Each palette color by its token name, so a snapshot says "ok" instead of an RGB triple. */
function colorNames(theme: Theme): Map<string, string> {
	const names = new Map<string, string>();
	for (const name of Object.keys(PALETTES[theme.name]) as (Token | Surface)[]) {
		const { r, g, b } = theme.rgb(name);
		names.set(`${r};${g};${b}`, name);
	}
	return names;
}

/**
 * The frame with each style change written as {fg bg bold}. Colors outside the palette are camera pixels and show
 * as "img", so a palette change or a token used for the wrong meaning shows up in review without pixel noise.
 */
function annotate(lines: readonly string[], theme: Theme): string {
	const names = colorNames(theme);
	return lines
		.map((line) => {
			let fg = "-";
			let bg = "-";
			let bold = false;
			let shown = "";
			let out = "";
			for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
				if (!part.startsWith("\x1b[")) {
					const text = visible(part);
					if (!text) continue;
					const state = `{${fg} ${bg}${bold ? " bold" : ""}}`;
					if (state !== shown) out += state;
					shown = state;
					out += text;
					continue;
				}
				const codes = part.slice(2, -1).split(";").map(Number);
				for (let index = 0; index < codes.length; index++) {
					const code = codes[index];
					if (code === 0) [fg, bg, bold] = ["-", "-", false];
					else if (code === 1) bold = true;
					else if (code === 22) bold = false;
					else if (code === 39) fg = "-";
					else if (code === 49) bg = "-";
					else if ((code === 38 || code === 48) && codes[index + 1] === 2) {
						const name = names.get(codes.slice(index + 2, index + 5).join(";")) ?? "img";
						if (code === 38) fg = name;
						else bg = name;
						index += 4;
					}
				}
			}
			return out;
		})
		.join("\n");
}

function snapshot(
	name: string,
	model: AppModel,
	width: number,
	height: number,
	appearance: Appearance,
	probe?: Probe,
): void {
	const theme = createTheme(appearance, "truecolor");
	const frame = renderApp(model, { theme, keys: createKeybindings(), width, height, images: "halfblock", probe });
	assert.equal(frame.lines.length, height, "frame fills the terminal height");
	const text = frame.lines.map((line) => visible(line).trimEnd()).join("\n");
	const actual = `${text}\n\n--- colors ---\n${annotate(frame.lines, theme)}\n`;
	const path = join(SNAPSHOTS, `${name}-${width}x${height}-${appearance}.txt`);
	if (UPDATE || !existsSync(path)) {
		mkdirSync(SNAPSHOTS, { recursive: true });
		writeFileSync(path, actual);
		if (!UPDATE) assert.fail(`wrote missing snapshot ${path}; review it and run again`);
		return;
	}
	assert.equal(actual, readFileSync(path, "utf8"), `${path} changed; rerun with ROBO_UPDATE_SNAPSHOTS=1 to accept`);
}

/**
 * New run with paths from the checkout: the form is filled from the repository root, then shown as if Robo-Pi ran
 * from ~/robo-pi with an empty environment, so checks and paths do not depend on this machine.
 */
const NEW_RUN_PROBE: Probe = {
	exists: (path) => existsSync(resolve(REPOSITORY_ROOT, relative("/home/user/robo-pi", path))),
	env: {},
	home: "/home/user",
};

function newRun(kind: "prepare" | "batch" | "local", change: (state: NewRunState) => void = () => {}): AppModel {
	const model = newRunModel(
		{ ...fixtureWorkspace(), location: REPOSITORY_ROOT },
		kind,
		new Date(2026, 11, 3, 10, 15, 0),
	);
	if (model.route.screen === "newrun") change(model.route.state);
	return { ...model, workspace: { ...model.workspace!, location: "~/robo-pi" } };
}

describe("screen snapshots", () => {
	const trial = loadTrial(join(FIXTURES, "trials/c3_3a-retrieve-meat"));
	const report = loadDoctorReport(join(FIXTURES, "doctor/macbook-pro.json"));
	for (const [width, height] of SIZES) {
		for (const appearance of APPEARANCES) {
			it(`replay ${width}x${height} ${appearance}`, () => {
				const model = replayModel(trial);
				if (model.route.screen === "replay") model.route.state.step = 48;
				snapshot("replay", model, width, height, appearance);
			});
			it(`doctor ${width}x${height} ${appearance}`, () => {
				snapshot("doctor", doctorModel(report), width, height, appearance);
			});
			it(`home ${width}x${height} ${appearance}`, () => {
				snapshot("home", homeModel(fixtureWorkspace()), width, height, appearance);
			});
			it(`library skills ${width}x${height} ${appearance}`, () => {
				const model = libraryModel(fixtureWorkspace(), "skills");
				if (model.route.screen === "library") model.route.state.selected.skills = "method:verify-the-lift";
				snapshot("library-skills", model, width, height, appearance);
			});
			it(`library tools ${width}x${height} ${appearance}`, () => {
				const model = libraryModel(fixtureWorkspace(), "tools");
				if (model.route.screen === "library") model.route.state.selected.tools = "tool:demo_rl";
				snapshot("library-tools", model, width, height, appearance);
			});
			it(`new run empty ${width}x${height} ${appearance}`, () => {
				snapshot("newrun-empty", newRun("prepare"), width, height, appearance, NEW_RUN_PROBE);
			});
			it(`new run batch with blockers ${width}x${height} ${appearance}`, () => {
				const model = newRun("batch", (state) => {
					state.form.tasks = ["metaworldplus-reach-i00-standard", "metaworldplus-assembly-i00-standard"];
					state.form.profile = "gemini";
					state.form.environment = "docker";
					state.form.output = "runs/2026-12-03-reach";
					state.form.toolDirs = ["integrations/embodied/examples/policies"];
					state.selected = "profile";
				});
				snapshot("newrun-batch", model, width, height, appearance, NEW_RUN_PROBE);
			});
			it(`new run recorded cell ${width}x${height} ${appearance}`, () => {
				const model = newRun("local", (state) => {
					state.selected = "code";
				});
				snapshot("newrun-local", model, width, height, appearance, NEW_RUN_PROBE);
			});
			it(`new run running ${width}x${height} ${appearance}`, () => {
				const model = newRun("local", (state) => {
					state.run = {
						...startProgress(state.form, false),
						elapsedMs: 3400,
						lines: [
							"{'action_type': 'ee_delta', 'actions': [[0.6616864582746913, 1.0, -0.7956777085220085, 0.0]]}",
							"",
						],
					};
				});
				snapshot("newrun-running", model, width, height, appearance, NEW_RUN_PROBE);
			});
		}
	}
});

describe("live trial snapshots", () => {
	const played = playFixture();
	after(() => played.dispose());
	/** The trial as the player left it at count steps, with the clock at its last write and the spinner's first frame. */
	const at = (count: number): AppModel => watchModel(fixedPaths(played.until(count)), null, played.player.clock());
	const start = at(3);
	const running = at(60);
	const finished = at(Number.POSITIVE_INFINITY);
	for (const [width, height] of SIZES) {
		for (const appearance of APPEARANCES) {
			it(`watch running ${width}x${height} ${appearance}`, () => {
				snapshot("watch-running", running, width, height, appearance);
			});
		}
	}
	for (const appearance of APPEARANCES) {
		it(`watch start 120x36 ${appearance}`, () => snapshot("watch-start", start, 120, 36, appearance));
		it(`watch finished 120x36 ${appearance}`, () => snapshot("watch-finished", finished, 120, 36, appearance));
		it(`watch waiting 120x36 ${appearance}`, () => {
			const waiting = { ...fixedPaths(played.until(0)), trial: null, evidence: null };
			snapshot("watch-waiting", watchModel(waiting, null, 0), 120, 36, appearance);
		});
	}
});
