import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TerminalCapabilities } from "@earendil-works/pi-tui";
import {
	type AppModel,
	applyDoctor,
	doctorModel,
	homeModel,
	type LoadedWorkspace,
	libraryModel,
	newRunModel,
	replayModel,
	setupModel,
	watchModel,
} from "./app.ts";
import type { ImageMode } from "./components/camera.ts";
import { type DoctorReport, loadDoctorReport, runDoctor, withTerminalChecks } from "./data/doctor.ts";
import { type Inventory, loadInventory, runInventory } from "./data/inventory.ts";
import { type LiveFeed, type LiveView, TrialWatcher } from "./data/live.ts";
import { displayPath, RUN_KINDS, type RunKind } from "./data/newrun.ts";
import { TrialPlayer } from "./data/player.ts";
import { listRuns, summarizeRun } from "./data/runs.ts";
import { emptySelection } from "./data/selection.ts";
import { checkEnvironment, readSetup } from "./data/setup.ts";
import { loadTrial, type Trial } from "./data/trial.ts";
import type { DemoTrial, Loadable, Workspace } from "./data/workspace.ts";
import { homeItems } from "./screens/home.ts";
import { LIBRARY_TABS, type LibraryTab } from "./screens/library.ts";
import { resolveThemeChoice, type ThemeChoice } from "./theme/detect.ts";

export const TUI_DIRECTORY = fileURLToPath(new URL(".", import.meta.url));
export const EMBODIED_DIRECTORY = resolve(TUI_DIRECTORY, "..");
export const REPOSITORY_ROOT = resolve(EMBODIED_DIRECTORY, "../..");
/** The recorded trial Home offers first, and the recorded run of its "Run your Tool on a recording" command. */
const DEMO_TRIAL = "fixtures/trials/c3_3a-retrieve-meat";
const LOCAL_DEMO = "fixtures/trials/local-demo-rl";

export const USAGE = [
	"Robo-Pi — The minimal harness for robots",
	"",
	"Usage:",
	"  robo-pi                       Home: ways in, the library at a glance, recent runs",
	"  robo-pi login [--use-pi]      Sign in with ChatGPT or reuse an existing Pi login (optional --model ID)",
	"  robo-pi models                Connect a model, test it and choose it for new runs",
	"  robo-pi environments          Prepare Python, EFE and a container image",
	"  robo-pi skills|tools|runs",
	"                                Library: browse and select for the next run",
	"  robo-pi run [prepare|batch|local]",
	"                                New run: a form over every flag, the exact command, and the run",
	"  robo-pi analyze DIR           Summarize saved trials and trace Skill and Tool use",
	"  robo-pi compare BASE EXP      Compare saved trials by task, seed and digest",
	"  robo-pi replay demo           Replay the bundled RoboCasa365 trial",
	"  robo-pi replay DIR            Replay a trial directory (Harbor trial, agent/pi-embodied, or local --output)",
	"  robo-pi doctor [REPORT.json]  Check this machine, or show a saved 'doctor --json' report",
	"  robo-pi watch DIR             Watch a running trial as it writes DIR (read-only; the trial keeps running)",
	"",
	"CLI installation (bin/robo-pi or the installed robo-pi command):",
	"  robo-pi --version             Show the Robo-Pi Git revision",
	"  robo-pi update                Update a managed installation from main",
	"  robo-pi uninstall             Remove the managed CLI and keep recorded runs",
	"",
	"Options:",
	"  --profiles FILE               Model profiles for the Library, New run and Doctor",
	"  --runs DIR                    Folder searched for runs (default: ROBO_PI_RUNS, else ~/.robo-pi/runs)",
	"  --skill DIR, --tool DIR       Also list a Skill or Tool bundle in the library; run: add it (repeatable)",
	"  --inventory FILE              Use a saved 'inventory --json' instead of running Python",
	"  --doctor-report FILE          Use a saved 'doctor --json' on Home instead of running the checks",
	"  --select NAME                 Select an item: a Home entry, method:NAME, tool:NAME or profile:NAME",
	"  --theme dark|light|auto       Colors (default: ROBO_PI_THEME, else the terminal background)",
	"  --images auto|kitty|iterm2|halfblock|text",
	"                                How camera frames are drawn (default: auto)",
	"  --print                       Write one frame of ANSI to stdout and exit",
	"  --width N --height N          Frame size for --print (default: 120x36)",
	"  --step N                      Select step N of a replay (1-based); with watch --play, start once N steps exist",
	"  --play                        watch: replay a finished trial into a temporary directory as if it were running",
	"  --dev                         Resolve paths from integrations/embodied/tui, for fixtures",
].join("\n");

export type Command = "home" | "replay" | "doctor" | "watch" | "run" | "environments" | LibraryTab;

export interface LaunchOptions {
	command: Command;
	target: string | undefined;
	runs: string | undefined;
	profiles?: string;
	inventory: string | undefined;
	doctorReport: string | undefined;
	skills: string[];
	tools: string[];
	select: string | undefined;
	theme: ThemeChoice;
	images: ImageMode | "auto";
	print: boolean;
	width: number;
	height: number;
	step: number | undefined;
	dev: boolean;
	play: boolean;
}

function isLibraryTab(value: string): value is LibraryTab {
	return (LIBRARY_TABS as readonly string[]).includes(value);
}

function isRunKind(value: string): value is RunKind {
	return (RUN_KINDS as readonly string[]).includes(value);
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
	let runs: string | undefined;
	let profiles = env.ROBO_PI_PROFILES;
	let inventory: string | undefined;
	let doctorReport: string | undefined;
	let select: string | undefined;
	const skills: string[] = [];
	const tools: string[] = [];
	const path = (name: string, given: string | undefined) => {
		if (!given) throw new Error(`${name} takes a path`);
		return given;
	};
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
		else if (flag === "--profiles") profiles = path("--profiles", value());
		else if (flag === "--runs") runs = path("--runs", value());
		else if (flag === "--inventory") inventory = path("--inventory", value());
		else if (flag === "--doctor-report") doctorReport = path("--doctor-report", value());
		else if (flag === "--skill") skills.push(path("--skill", value()));
		else if (flag === "--tool") tools.push(path("--tool", value()));
		else if (flag === "--select") select = path("--select", value());
		else if (flag === "--help" || flag === "-h") throw new Error(USAGE);
		else if (flag.startsWith("-")) throw new Error(`Unknown option ${flag}\n\n${USAGE}`);
		else positional.push(arg);
	}
	const command = positional[0] ?? "home";
	if (
		command !== "home" &&
		command !== "replay" &&
		command !== "doctor" &&
		command !== "watch" &&
		command !== "run" &&
		command !== "environments" &&
		!isLibraryTab(command)
	)
		throw new Error(`Unknown command ${command}\n\n${USAGE}`);
	if ((command === "replay" || command === "watch") && !positional[1])
		throw new Error(`${command} needs a trial directory\n\n${USAGE}`);
	if (command === "run" && positional[1] !== undefined && !isRunKind(positional[1]))
		throw new Error(`run takes ${RUN_KINDS.join(", ")}, not ${JSON.stringify(positional[1])}\n\n${USAGE}`);
	return {
		command,
		target: positional[1],
		runs,
		...(profiles ? { profiles } : {}),
		inventory,
		doctorReport,
		skills,
		tools,
		select,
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
	refresh?: (profiles?: string) => LoadedWorkspace;
	/** Run the doctor again; absent when the report came from a file. */
	recheck?: () => Promise<DoctorReport>;
	/** Data that arrives after the first frame; print mode waits for it. */
	loaders?: Promise<(model: AppModel) => AppModel>[];
	/** The growing trial behind a live screen. The host disposes it on exit. */
	feed?: LiveFeed;
}

type ScreenOptions = Pick<LaunchOptions, "command" | "target" | "dev" | "step"> &
	Partial<
		Pick<
			LaunchOptions,
			"runs" | "profiles" | "inventory" | "doctorReport" | "skills" | "tools" | "select" | "play" | "print"
		>
	>;

function errorText(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	if (
		process.env.ROBO_PI_MANAGED === "1" &&
		/spawn .* ENOENT|ModuleNotFoundError|ImportError|SyntaxError/.test(message)
	) {
		return "Replay and Models work without Python. Open Home → Environments to prepare Python and Harbor.";
	}
	return message;
}

/** The bundled trial, with its first and last camera frames from the agent view camera when there is one. */
export function demoTrial(trial: Trial): DemoTrial {
	const observed = Object.values(trial.observations).filter((observation) => observation.frames.length);
	const pick = (index: number) => {
		const frames = observed.at(index)?.frames ?? [];
		return frames.find((frame) => frame.camera.includes("agentview")) ?? frames[0];
	};
	const verdict = trial.reward === null ? "no score" : trial.reward >= 1 ? "verifier passed ✓" : "verifier failed";
	const frames = [
		{ frame: pick(0), caption: "start · first frame" },
		{ frame: pick(-1), caption: `end · ${verdict}` },
	].filter((each): each is DemoTrial["frames"][number] => each.frame !== undefined);
	return {
		name: trial.name,
		command: `integrations/embodied/tui/${DEMO_TRIAL}`,
		path: trial.directory,
		model: trial.model,
		task: trial.task,
		cells: trial.cells.length,
		reward: trial.reward,
		started: summarizeRun(trial.directory)?.started ?? null,
		frames,
	};
}

/**
 * Home and Library data. Fixtures (--inventory, --doctor-report) load at once; otherwise Python runs in the
 * background and the screens show a loading state until it answers.
 */
function openWorkspace(
	options: ScreenOptions,
	capabilities: TerminalCapabilities,
	images: ImageMode,
	path: (target: string) => string,
	cwd: string,
): LoadedWorkspace {
	const setup = readSetup(options.profiles ? path(options.profiles) : undefined);
	const env = checkEnvironment(setup);
	const loaders: Promise<(model: AppModel) => AppModel>[] = [];
	let inventory: Loadable<Inventory> = { status: "loading" };
	if (options.inventory) {
		try {
			inventory = { status: "ready", value: loadInventory(path(options.inventory)) };
		} catch (error) {
			inventory = { status: "error", error: errorText(error) };
		}
	} else {
		const args = [
			...(setup.profilesPath ? ["--profiles", setup.profilesPath] : []),
			...(options.skills ?? []).flatMap((dir) => ["--skill", path(dir)]),
			...(options.tools ?? []).flatMap((dir) => ["--tool", path(dir)]),
		];
		loaders.push(
			runInventory(EMBODIED_DIRECTORY, args, env).then(
				(value) => (model: AppModel) => withInventory(model, { status: "ready", value }),
				(error: unknown) => (model: AppModel) => withInventory(model, { status: "error", error: errorText(error) }),
			),
		);
	}
	let doctor: Loadable<DoctorReport> = { status: "loading" };
	let recheck: (() => Promise<DoctorReport>) | undefined;
	if (options.doctorReport) {
		try {
			doctor = { status: "ready", value: loadDoctorReport(path(options.doctorReport)) };
		} catch (error) {
			doctor = { status: "error", error: errorText(error) };
		}
	} else {
		recheck = async () =>
			withTerminalChecks(await runDoctor(EMBODIED_DIRECTORY, env, setup.profilesPath), capabilities, images);
		loaders.push(
			recheck().then(
				(value) => (model: AppModel) => applyDoctor(model, { status: "ready", value }),
				(error: unknown) => (model: AppModel) => applyDoctor(model, { status: "error", error: errorText(error) }),
			),
		);
	}
	let demo: DemoTrial | null = null;
	try {
		demo = demoTrial(loadTrial(resolve(TUI_DIRECTORY, DEMO_TRIAL)));
	} catch {
		demo = null;
	}
	const localDemo = resolve(TUI_DIRECTORY, LOCAL_DEMO);
	const workspace: Workspace = {
		location: cwd,
		profilesPath: setup.profilesPath,
		environment: setup.environment,
		configuredKeys: setup.configuredKeys,
		root: REPOSITORY_ROOT,
		inventory,
		doctor,
		runs: listRuns(options.runs ? path(options.runs) : undefined),
		demo,
		localDemo: existsSync(localDemo) ? localDemo : null,
		selection: { ...emptySelection(), profile: setup.profile ?? null },
	};
	return { workspace, loaders, recheck };
}

function withInventory(model: AppModel, inventory: Loadable<Inventory>): AppModel {
	return model.workspace ? { ...model, workspace: { ...model.workspace, inventory } } : model;
}

const SELECT_PREFIX: Record<LibraryTab, string> = { skills: "method", tools: "tool", models: "profile", runs: "run" };

/** Apply --select: a Home entry by id, tab or run name, or a Library row by id. */
function selectItem(model: AppModel, name: string): AppModel {
	const { route, workspace } = model;
	if (route.screen === "home" && workspace) {
		const index = homeItems(workspace).findIndex((item) =>
			item.kind === "start" ? item.id === name : item.kind === "browse" ? item.tab === name : item.run.name === name,
		);
		return index < 0 ? model : { ...model, route: { ...route, state: { ...route.state, selected: index } } };
	}
	if (route.screen === "library") {
		const id = name.includes(":") ? name : `${SELECT_PREFIX[route.state.tab]}:${name}`;
		return {
			...model,
			route: { ...route, state: { ...route.state, selected: { ...route.state.selected, [route.state.tab]: id } } },
		};
	}
	return model;
}

/** How much faster than the recorded trial the dev player writes it: c3_3a's 27 minutes take about a minute. */
const PLAYER_SPEED = 30;

/**
 * Open a live trial. With play, a finished trial is written into a temporary directory over time first (dev mode),
 * and --step N starts once N steps exist. Print mode plays it to the end unless --step says where to stop.
 */
function openWatch(target: string, options: Pick<ScreenOptions, "play" | "print" | "step">): OpenScreen {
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
	options: ScreenOptions,
	capabilities: TerminalCapabilities,
	images: ImageMode,
	cwd = process.cwd(),
): Promise<OpenScreen> {
	const path = (target: string) => resolve(options.dev ? TUI_DIRECTORY : cwd, target);
	if (options.command === "watch") return openWatch(path(options.target ?? "."), options);
	if (options.command !== "replay" && options.command !== "doctor") {
		const refresh = (profiles?: string) => openWorkspace({ ...options, profiles }, capabilities, images, path, cwd);
		const { workspace, loaders, recheck } = refresh(options.profiles);
		if (
			options.command === "environments" ||
			(options.command === "models" && !options.profiles && !options.inventory && !options.select)
		) {
			return { model: setupModel(workspace, options.command), loaders, recheck, refresh };
		}
		if (options.command === "run") {
			const kind = options.target && isRunKind(options.target) ? options.target : "prepare";
			const opened = newRunModel(workspace, kind);
			if (opened.route.screen === "newrun") {
				const shown = (dir: string) => displayPath(path(dir), cwd);
				const form = opened.route.state.form;
				form.skillDirs = (options.skills ?? []).map(shown);
				form.toolDirs = (options.tools ?? []).map(shown);
				if (form.toolDirs.length) form.localTools = [...form.toolDirs];
			}
			return { model: opened, loaders, recheck, refresh };
		}
		const opened = options.command === "home" ? homeModel(workspace) : libraryModel(workspace, options.command);
		return { model: options.select ? selectItem(opened, options.select) : opened, loaders, recheck, refresh };
	}
	if (options.command === "replay") {
		const target = path(options.target ?? ".");
		const model = replayModel(
			loadTrial(options.target === "demo" && !existsSync(target) ? resolve(TUI_DIRECTORY, DEMO_TRIAL) : target),
		);
		if (options.step !== undefined && model.route.screen === "replay") {
			model.route.state.step = Math.max(0, Math.min(options.step, model.route.trial.steps.length) - 1);
		}
		return { model };
	}
	if (options.target) return { model: doctorModel(loadDoctorReport(path(options.target))) };
	const setup = readSetup(options.profiles ? path(options.profiles) : undefined);
	const recheck = async () =>
		withTerminalChecks(
			await runDoctor(EMBODIED_DIRECTORY, checkEnvironment(setup), setup.profilesPath),
			capabilities,
			images,
		);
	try {
		return { model: doctorModel(await recheck()), recheck };
	} catch (error) {
		return { model: doctorModel(null, errorText(error)), recheck };
	}
}
