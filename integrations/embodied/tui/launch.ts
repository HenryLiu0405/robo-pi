import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { TerminalCapabilities } from "@earendil-works/pi-tui";
import { type AppModel, doctorModel, replayModel, watchModel } from "./app.ts";
import type { ImageMode } from "./components/camera.ts";
import { type DoctorReport, loadDoctorReport, runDoctor, withTerminalChecks } from "./data/doctor.ts";
import { type LiveFeed, type LiveView, TrialWatcher } from "./data/live.ts";
import { TrialPlayer } from "./data/player.ts";
import { loadTrial } from "./data/trial.ts";
import { resolveThemeChoice, type ThemeChoice } from "./theme/detect.ts";

export const TUI_DIRECTORY = new URL(".", import.meta.url).pathname;
export const EMBODIED_DIRECTORY = resolve(TUI_DIRECTORY, "..");

export const USAGE = [
	"Robo-Pi — The minimal harness for robots",
	"",
	"Usage:",
	"  robo-pi replay DIR            Replay a trial directory (Harbor trial, agent/pi-embodied, or local --output)",
	"  robo-pi doctor [REPORT.json]  Check this machine, or show a saved 'doctor --json' report",
	"  robo-pi watch DIR             Watch a running trial as it writes DIR (read-only; the trial keeps running)",
	"",
	"Options:",
	"  --theme dark|light|auto       Colors (default: ROBO_PI_THEME, else the terminal background)",
	"  --images auto|kitty|iterm2|halfblock|text",
	"                                How camera frames are drawn (default: auto)",
	"  --print                       Write one frame of ANSI to stdout and exit",
	"  --width N --height N          Frame size for --print (default: 120x36)",
	"  --step N                      Select step N of a replay (1-based); with watch --play, start once N steps exist",
	"  --play                        watch: replay a finished trial into a temporary directory as if it were running",
	"  --dev                         Resolve paths from integrations/embodied/tui, for fixtures",
].join("\n");

export interface LaunchOptions {
	command: "replay" | "doctor" | "watch";
	target: string | undefined;
	theme: ThemeChoice;
	images: ImageMode | "auto";
	print: boolean;
	width: number;
	height: number;
	step: number | undefined;
	dev: boolean;
	play: boolean;
}

function choice<T extends string>(name: string, value: string | undefined, allowed: readonly T[]): T {
	if (value !== undefined && (allowed as readonly string[]).includes(value)) return value as T;
	throw new Error(`${name} takes ${allowed.join(", ")}, not ${JSON.stringify(value)}`);
}

function count(name: string, value: string | undefined): number {
	const number = Number(value);
	if (!Number.isInteger(number) || number < 1) throw new Error(`${name} takes a positive whole number`);
	return number;
}

/** Parse the command line. Throws with a message for the user on anything it does not understand. */
export function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): LaunchOptions {
	const positional: string[] = [];
	let theme: string | undefined;
	let images: ImageMode | "auto" = "auto";
	let print = false;
	let dev = false;
	let play = false;
	let width = 120;
	let height = 36;
	let step: number | undefined;
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index]!;
		const [flag, inline] =
			arg.startsWith("--") && arg.includes("=")
				? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
				: [arg, undefined];
		const value = () => inline ?? argv[++index];
		if (flag === "--theme") theme = value() ?? "";
		else if (flag === "--images")
			images = choice("--images", value(), ["auto", "kitty", "iterm2", "halfblock", "text"] as const);
		else if (flag === "--print") print = true;
		else if (flag === "--dev") dev = true;
		else if (flag === "--play") play = true;
		else if (flag === "--width") width = count("--width", value());
		else if (flag === "--height") height = count("--height", value());
		else if (flag === "--step") step = count("--step", value());
		else if (flag === "--help" || flag === "-h") throw new Error(USAGE);
		else if (flag.startsWith("-")) throw new Error(`Unknown option ${flag}\n\n${USAGE}`);
		else positional.push(arg);
	}
	const command = positional[0];
	if (command !== "replay" && command !== "doctor" && command !== "watch") throw new Error(USAGE);
	if (command !== "doctor" && !positional[1]) throw new Error(`${command} needs a trial directory\n\n${USAGE}`);
	return {
		command,
		target: positional[1],
		theme: resolveThemeChoice(theme, env),
		images,
		print,
		width,
		height,
		step,
		dev,
		play,
	};
}

/**
 * Pick how camera frames are drawn. Auto sends the real image when pi-tui detected Kitty graphics (Kitty, Ghostty,
 * WezTerm, Warp) or iTerm2 inline images, then half-block thumbnails on truecolor terminals, then text.
 */
export function resolveImageMode(flag: ImageMode | "auto", capabilities: TerminalCapabilities): ImageMode {
	if (flag !== "auto") return flag;
	return capabilities.images ?? (capabilities.trueColor ? "halfblock" : "text");
}

export interface OpenScreen {
	model: AppModel;
	/** Run the doctor again; absent when the report came from a file. */
	recheck?: () => Promise<DoctorReport>;
	/** The growing trial behind a live screen. The host disposes it on exit. */
	feed?: LiveFeed;
}

/** How much faster than the recorded trial the dev player writes it: c3_3a's 27 minutes take about a minute. */
const PLAYER_SPEED = 30;

/**
 * Open a live trial. With play, a finished trial is written into a temporary directory over time first (dev mode),
 * and --step N starts once N steps exist. Print mode plays it to the end unless --step says where to stop.
 */
function openWatch(target: string, options: Pick<LaunchOptions, "play" | "print" | "step">): OpenScreen {
	const temporary = options.play ? mkdtempSync(join(tmpdir(), "robo-pi-watch-")) : undefined;
	let player: TrialPlayer | undefined;
	let watcher = new TrialWatcher(target);
	const feed: LiveFeed = {
		refresh: () => watcher.refresh(),
		now: () => watcher.now(),
		watch: (onChange) => watcher.watch(onChange),
		dispose: () => {
			player?.stop();
			watcher.dispose();
			if (temporary) rmSync(temporary, { recursive: true, force: true });
		},
	};
	let view: LiveView | null = null;
	let error: string | null = null;
	try {
		if (temporary) {
			const playing = new TrialPlayer(target, join(temporary, basename(target)));
			player = playing;
			watcher = new TrialWatcher(playing.directory, () => playing.clock());
		}
		view = watcher.refresh() ?? null;
		if (player) {
			const wanted = options.step ?? (options.print ? Number.POSITIVE_INFINITY : 0);
			while (!player.done && (view?.trial?.steps.length ?? 0) < wanted) {
				player.step();
				view = watcher.refresh() ?? view;
			}
			if (!options.print) player.play(PLAYER_SPEED);
		}
	} catch (failure) {
		error = failure instanceof Error ? failure.message : String(failure);
	}
	return { model: watchModel(view, error, feed.now()), feed };
}

/**
 * Load what a screen needs. Paths resolve against the current directory, or against the TUI folder in dev mode so
 * fixtures work from anywhere. A live doctor run replaces Python's terminal guess with what pi-tui detected.
 */
export async function openScreen(
	options: Pick<LaunchOptions, "command" | "target" | "dev" | "step" | "play" | "print">,
	capabilities: TerminalCapabilities,
	images: ImageMode,
	cwd = process.cwd(),
): Promise<OpenScreen> {
	const path = (target: string) => resolve(options.dev ? TUI_DIRECTORY : cwd, target);
	if (options.command === "watch") return openWatch(path(options.target ?? "."), options);
	if (options.command === "replay") {
		const model = replayModel(loadTrial(path(options.target ?? ".")));
		if (options.step !== undefined && model.route.screen === "replay") {
			model.route.state.step = Math.min(options.step, model.route.trial.steps.length) - 1;
		}
		return { model };
	}
	if (options.target) return { model: doctorModel(loadDoctorReport(path(options.target))) };
	const recheck = async () => withTerminalChecks(await runDoctor(EMBODIED_DIRECTORY), capabilities, images);
	try {
		return { model: doctorModel(await recheck()), recheck };
	} catch (error) {
		return { model: doctorModel(null, error instanceof Error ? error.message : String(error)), recheck };
	}
}
