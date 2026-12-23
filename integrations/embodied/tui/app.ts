import {
	allocateImageId,
	type Component,
	Editor,
	encodeITerm2,
	encodeKitty,
	type KeybindingsManager,
	type TUI,
} from "@earendil-works/pi-tui";
import { type GraphicsMode, type ImageMode, isGraphics } from "./components/camera.ts";
import { glossaryLength, glossaryOverlay, keysOverlay } from "./components/overlay.ts";
import { overlay } from "./components/text.ts";
import type { DoctorReport } from "./data/doctor.ts";
import { setupEnvironment } from "./data/environment-setup.ts";
import { pngBase64, readImageFile } from "./data/image.ts";
import type { LiveFeed, LiveView } from "./data/live.ts";
import { browserLogin } from "./data/login.ts";
import { connectLogin, saveModel, testModel } from "./data/model-setup.ts";
import { initialForm, type RunKind } from "./data/newrun.ts";
import { existingPiLogin } from "./data/pi-auth.ts";
import { appendOutput, type RunHandle, startRun } from "./data/process.ts";
import { runEnvironment } from "./data/setup.ts";
import { loadTrial, type Trial } from "./data/trial.ts";
import { emptyWorkspace, type Loadable, type Workspace } from "./data/workspace.ts";
import { allChecks, type DoctorState, initialDoctorState, renderDoctor } from "./screens/doctor.ts";
import { type HomeState, initialHomeState, renderHome, updateHome } from "./screens/home.ts";
import {
	initialLibraryState,
	type LibraryState,
	type LibraryTab,
	renderLibrary,
	updateLibrary,
} from "./screens/library.ts";
import {
	chooseEfeTask,
	initialNewRunState,
	type NewRunState,
	type RunProgress,
	renderNewRun,
	replayTarget,
	updateNewRun,
} from "./screens/newrun.ts";
import {
	initialReplayState,
	REPLAY_PANES,
	type ReplayState,
	renderReplay,
	type ScreenContext,
	type ScreenFrame,
} from "./screens/replay.ts";
import { initialSetup, renderSetup, type SetupPage, type SetupState, updateSetup } from "./screens/setup.ts";
import { followView, initialWatchState, renderWatch, type WatchState } from "./screens/watch.ts";
import type { Theme } from "./theme/palette.ts";

export type Route =
	| { screen: "setup"; state: SetupState }
	| { screen: "replay"; trial: Trial; state: ReplayState }
	| { screen: "watch"; view: LiveView | null; error: string | null; state: WatchState }
	| { screen: "doctor"; report: DoctorReport | null; state: DoctorState }
	| { screen: "home"; state: HomeState }
	| { screen: "library"; state: LibraryState }
	| { screen: "newrun"; state: NewRunState };

export type Overlay = { kind: "keys" } | { kind: "glossary"; scroll: number };

/** Everything on screen. Rendering and key handling are pure functions of it. */
export interface AppModel {
	route: Route;
	overlay: Overlay | null;
	/** Screens the back key returns to, oldest first. Empty when a screen was opened directly. */
	history?: Route[];
	/** Data Home and Library share, and the selection for the next run. */
	workspace?: Workspace;
}

export function replayModel(trial: Trial): AppModel {
	return { route: { screen: "replay", trial, state: initialReplayState() }, overlay: null };
}

export function doctorModel(report: DoctorReport | null, error: string | null = null): AppModel {
	return { route: { screen: "doctor", report, state: { ...initialDoctorState(report), error } }, overlay: null };
}

export function watchModel(view: LiveView | null, error: string | null, now: number): AppModel {
	return { route: { screen: "watch", view, error, state: initialWatchState(view, now) }, overlay: null };
}

export function homeModel(workspace: Workspace): AppModel {
	return { route: { screen: "home", state: initialHomeState() }, overlay: null, workspace };
}

export function setupModel(workspace: Workspace, page: SetupPage): AppModel {
	return { route: { screen: "setup", state: initialSetup(workspace, page) }, workspace, overlay: null };
}

export function libraryModel(workspace: Workspace, tab: LibraryTab): AppModel {
	return { route: { screen: "library", state: initialLibraryState(tab) }, overlay: null, workspace };
}

/** New run, filled from the workspace's selection for the next run. */
export function newRunModel(workspace: Workspace, kind: RunKind = "prepare", now = new Date()): AppModel {
	return {
		route: { screen: "newrun", state: initialNewRunState(initialForm(workspace, kind, now)) },
		overlay: null,
		workspace,
	};
}

/** Open a screen on top of the current one; the back key returns to it. */
export function navigate(model: AppModel, route: Route): AppModel {
	return { ...model, route, overlay: null, history: [...(model.history ?? []), model.route] };
}

/** Store a doctor result in the workspace, and in a doctor screen that is still waiting for it. */
export function applyDoctor(model: AppModel, doctor: Loadable<DoctorReport>): AppModel {
	const fill = (route: Route): Route =>
		route.screen === "doctor" && !route.report && doctor.status !== "loading"
			? {
					screen: "doctor",
					report: doctor.status === "ready" ? doctor.value : null,
					state: {
						...initialDoctorState(doctor.status === "ready" ? doctor.value : null),
						error: doctor.status === "error" ? doctor.error : null,
					},
				}
			: route;
	return {
		...model,
		route: fill(model.route),
		history: model.history?.map(fill),
		workspace: model.workspace ? { ...model.workspace, doctor } : model.workspace,
	};
}

/** Render the current screen and draw an open overlay on top of it. Real images are hidden under an overlay. */
export function renderApp(model: AppModel, context: ScreenContext): ScreenFrame {
	const { route } = model;
	const workspace = model.workspace ?? emptyWorkspace();
	const frame =
		route.screen === "setup"
			? renderSetup(workspace, route.state, context)
			: route.screen === "replay"
				? renderReplay(route.trial, route.state, context)
				: route.screen === "watch"
					? renderWatch(route.view, route.error, route.state, context)
					: route.screen === "doctor"
						? renderDoctor(route.report, route.state, context)
						: route.screen === "home"
							? renderHome(workspace, route.state, context)
							: route.screen === "newrun"
								? renderNewRun(workspace, route.state, context)
								: renderLibrary(workspace, route.state, context);
	if (!model.overlay) return frame;
	const box =
		model.overlay.kind === "keys"
			? keysOverlay(context.theme, context.keys, context.width - 4, context.height - 2)
			: glossaryOverlay(context.theme, context.keys, model.overlay.scroll, context.width - 4, context.height - 2);
	const top = Math.max(1, Math.floor((context.height - box.lines.length) / 2));
	const left = Math.max(0, Math.floor((context.width - box.width) / 2));
	return { ...frame, lines: overlay(frame.lines, box.lines, top, left, context.width), images: [] };
}

/**
 * What the host has to do after a key: nothing beyond rendering, run the checks again, leave, start or stop the
 * New run command, or open the code editor.
 */
export type Effect =
	| "none"
	| "render"
	| "recheck"
	| "exit"
	| "launch"
	| "stop"
	| "editCode"
	| "save"
	| "login"
	| "reuse"
	| "test"
	| "prepare"
	| "cancel";

/** Next step index of a Python cell, searching from the selected step in one direction. */
function nextCell(trial: Trial, from: number, direction: 1 | -1): number {
	for (let index = from + direction; index >= 0 && index < trial.steps.length; index += direction) {
		if (trial.steps[index]?.kind === "cell") return index;
	}
	return from;
}

function moveStep(state: ReplayState, step: number): ReplayState {
	return step === state.step ? state : { ...state, step, expanded: false, transcriptScroll: 0, evidenceScroll: 0 };
}

function updateReplay(
	trial: Trial,
	state: ReplayState,
	data: string,
	keys: KeybindingsManager,
	frame: ScreenFrame | undefined,
): ReplayState | undefined {
	const last = Math.max(0, trial.steps.length - 1);
	if (keys.matches(data, "robo.play")) {
		if (state.playing) return { ...state, playing: false };
		return { ...moveStep(state, state.step >= last ? 0 : state.step), playing: true };
	}
	if (keys.matches(data, "robo.stepBack")) return moveStep(state, Math.max(0, state.step - 1));
	if (keys.matches(data, "robo.stepForward")) return moveStep(state, Math.min(last, state.step + 1));
	if (keys.matches(data, "robo.pane")) {
		return { ...state, pane: REPLAY_PANES[(REPLAY_PANES.indexOf(state.pane) + 1) % REPLAY_PANES.length]! };
	}
	if (keys.matches(data, "robo.expand")) return { ...state, expanded: !state.expanded };
	if (keys.matches(data, "robo.camera")) return { ...state, camera: state.camera + 1 };
	const up = keys.matches(data, "robo.up");
	const down = keys.matches(data, "robo.down");
	if (!up && !down) return undefined;
	const limits = frame?.scroll ?? { transcript: 0, evidence: 0 };
	switch (state.pane) {
		case "timeline":
			return moveStep(state, nextCell(trial, state.step, up ? -1 : 1));
		case "transcript":
			return {
				...state,
				transcriptScroll: Math.max(0, Math.min(limits.transcript, state.transcriptScroll + (up ? -1 : 1))),
			};
		case "evidence":
			return {
				...state,
				evidenceScroll: Math.max(0, Math.min(limits.evidence, state.evidenceScroll + (up ? -1 : 1))),
			};
	}
}

/** A screen the host has to load from disk before it can show it. */
export interface OpenRequest {
	kind: "replay";
	path: string;
}

/** Leave the current screen: return to the previous one, or exit when there is none. */
function back(model: AppModel): { model: AppModel; effect: Effect } {
	const history = model.history ?? [];
	const previous = history.at(-1);
	if (!previous) return { model, effect: "exit" };
	return { model: { ...model, route: previous, history: history.slice(0, -1) }, effect: "render" };
}

function doctorRoute(workspace: Workspace): Route {
	const { doctor } = workspace;
	const report = doctor.status === "ready" ? doctor.value : null;
	return {
		screen: "doctor",
		report,
		state: { ...initialDoctorState(report), error: doctor.status === "error" ? doctor.error : null },
	};
}

/**
 * Keys on a live trial: replay's step keys, f to follow the newest step, and o to open a finished trial in replay.
 * Moving off the newest step stops following; moving back onto it follows again.
 */
function updateWatch(
	model: AppModel,
	route: Extract<Route, { screen: "watch" }>,
	data: string,
	keys: KeybindingsManager,
	frame: ScreenFrame | undefined,
): { model: AppModel; effect: Effect } {
	const unchanged = { model, effect: "none" as const };
	if (keys.matches(data, "robo.detach")) return { model, effect: "exit" };
	const trial = route.view?.trial;
	if (!trial) return unchanged;
	if (keys.matches(data, "robo.openReplay")) {
		if (!route.view?.finished) return unchanged;
		const state = { ...initialReplayState(), step: route.state.step };
		return { model: { ...model, route: { screen: "replay", trial, state } }, effect: "render" };
	}
	const last = Math.max(0, trial.steps.length - 1);
	let state: WatchState | undefined;
	if (keys.matches(data, "robo.follow")) {
		const follow = !route.state.follow;
		state = follow ? { ...route.state, ...moveStep(route.state, last), follow } : { ...route.state, follow };
	} else if (!keys.matches(data, "robo.play")) {
		const next = updateReplay(trial, route.state, data, keys, frame);
		if (next) {
			const moved = next.step !== route.state.step;
			state = { ...route.state, ...next, follow: moved ? next.step === last : route.state.follow };
		}
	}
	return state ? { model: { ...model, route: { ...route, state } }, effect: "render" } : unchanged;
}

/**
 * Apply one key to the model. The previous frame bounds scrolling. Returns the next model and what the host
 * must do; keys that mean nothing here leave the model as it is. A screen that needs loading comes back as open.
 */
export function update(
	model: AppModel,
	data: string,
	keys: KeybindingsManager,
	frame?: ScreenFrame,
	viewWidth = 120,
): { model: AppModel; effect: Effect; open?: OpenRequest } {
	const { overlay: open, route } = model;
	if (open) {
		if (keys.matches(data, "robo.back")) return { model: { ...model, overlay: null }, effect: "render" };
		if (keys.matches(data, "robo.keys")) {
			return { model: { ...model, overlay: open.kind === "keys" ? null : { kind: "keys" } }, effect: "render" };
		}
		if (keys.matches(data, "robo.glossary")) {
			return {
				model: { ...model, overlay: open.kind === "glossary" ? null : { kind: "glossary", scroll: 0 } },
				effect: "render",
			};
		}
		if (open.kind === "glossary") {
			const delta = keys.matches(data, "robo.up") ? -1 : keys.matches(data, "robo.down") ? 1 : 0;
			if (!delta) return { model, effect: "none" };
			const scroll = Math.max(0, Math.min(glossaryLength(viewWidth), open.scroll + delta));
			return { model: { ...model, overlay: { kind: "glossary", scroll } }, effect: "render" };
		}
		return { model, effect: "none" };
	}
	const workspace = model.workspace ?? emptyWorkspace();
	if (route.screen === "setup") {
		const result = updateSetup(route.state, data, keys);
		if (result?.action === "back") return back(model);
		if (result?.action === "next") {
			const page = route.state.page === "models" ? "environments" : "models";
			return { model: { ...model, route: setupModel(workspace, page).route }, effect: "render" };
		}
		if (result?.action === "run") {
			// Drop unsaved credentials before putting the previous page in history.
			const cleared = setupModel(workspace, route.state.page).route;
			const state = chooseEfeTask(workspace, initialNewRunState(initialForm(workspace)));
			return { model: navigate({ ...model, route: cleared }, { screen: "newrun", state }), effect: "render" };
		}
		if (result)
			return { model: { ...model, route: { ...route, state: result.state } }, effect: result.action ?? "render" };
	}
	if (route.screen === "library") {
		const result = updateLibrary(workspace, route.state, data, keys, frame);
		if (result?.kind === "back") return back(model);
		if (result?.kind === "replay") return { model, effect: "none", open: { kind: "replay", path: result.path } };
		if (result?.kind === "newrun") return { model: navigate(model, newRunModel(workspace).route), effect: "render" };
		if (result) {
			const next = result.selection ? { ...workspace, selection: result.selection } : model.workspace;
			return { model: { ...model, route: { ...route, state: result.state }, workspace: next }, effect: "render" };
		}
	}
	if (route.screen === "newrun") {
		const result = updateNewRun(workspace, route.state, data, keys, frame);
		if (result?.kind === "back") return back(model);
		if (result?.kind === "replay") return { model, effect: "none", open: { kind: "replay", path: result.path } };
		if (result) {
			const effect: Effect = result.kind === "state" ? "render" : result.kind;
			return { model: { ...model, route: { ...route, state: result.state } }, effect };
		}
	}
	if (keys.matches(data, "robo.back")) return back(model);
	if (keys.matches(data, "robo.keys")) return { model: { ...model, overlay: { kind: "keys" } }, effect: "render" };
	if (keys.matches(data, "robo.glossary"))
		return { model: { ...model, overlay: { kind: "glossary", scroll: 0 } }, effect: "render" };
	if (route.screen === "watch") return updateWatch(model, route, data, keys, frame);
	if (route.screen === "replay") {
		const state = updateReplay(route.trial, route.state, data, keys, frame);
		return state ? { model: { ...model, route: { ...route, state } }, effect: "render" } : { model, effect: "none" };
	}
	if (route.screen === "home") {
		const result = updateHome(workspace, route.state, data, keys);
		switch (result?.kind) {
			case undefined:
				return { model, effect: "none" };
			case "state":
				return { model: { ...model, route: { ...route, state: result.state } }, effect: "render" };
			case "library":
				return {
					model: navigate(model, { screen: "library", state: initialLibraryState(result.tab) }),
					effect: "render",
				};
			case "setup":
				return { model: navigate(model, setupModel(workspace, result.page).route), effect: "render" };
			case "doctor":
				return { model: navigate(model, doctorRoute(workspace)), effect: "render" };
			case "newrun":
				return { model: navigate(model, newRunModel(workspace).route), effect: "render" };
			case "replay":
				return { model, effect: "none", open: { kind: "replay", path: result.path } };
		}
	}
	if (route.screen !== "doctor") return { model, effect: "none" };
	if (keys.matches(data, "robo.recheck")) {
		if (route.state.checking) return { model, effect: "none" };
		return { model: { ...model, route: { ...route, state: { ...route.state, checking: true } } }, effect: "recheck" };
	}
	const delta = keys.matches(data, "robo.up") ? -1 : keys.matches(data, "robo.down") ? 1 : 0;
	if (!delta || !route.report) return { model, effect: "none" };
	const count = allChecks(route.report).length;
	const selected = Math.max(0, Math.min(count - 1, route.state.selected + delta));
	return { model: { ...model, route: { ...route, state: { ...route.state, selected } } }, effect: "render" };
}

const kittyIds = new Map<string, number>();

/**
 * Append each real image to the text frame, whose rows under the image are blank. Kitty: on the image's first row,
 * move to its column and place the PNG without moving the cursor. iTerm2 moves the cursor past the image and a
 * row rewrite erases image cells, so like pi-tui's Image the file goes on the last covered row, drawn upwards.
 */
export function placeImages(frame: ScreenFrame, mode: GraphicsMode): string[] {
	const lines = [...frame.lines];
	for (const placement of frame.images) {
		const column = `\x1b[${placement.col + 1}G`;
		if (mode === "kitty") {
			const png = pngBase64(placement.path);
			if (!png || lines[placement.row] === undefined) continue;
			if (!kittyIds.has(placement.path)) kittyIds.set(placement.path, allocateImageId());
			lines[placement.row] +=
				column +
				encodeKitty(png, {
					columns: placement.columns,
					rows: placement.rows,
					imageId: kittyIds.get(placement.path),
					moveCursor: false,
				});
			continue;
		}
		const file = readImageFile(placement.path);
		const last = placement.row + placement.rows - 1;
		if (!file || lines[last] === undefined) continue;
		const up = placement.rows > 1 ? `\x1b[${placement.rows - 1}A` : "";
		lines[last] += column + up + encodeITerm2(file.base64, { width: placement.columns, height: placement.rows });
	}
	return lines;
}

export interface LoadedWorkspace {
	workspace: Workspace;
	loaders: Promise<(model: AppModel) => AppModel>[];
	recheck?: () => Promise<DoctorReport>;
}

export interface RoboAppOptions {
	refresh?: (profiles?: string) => LoadedWorkspace;
	model: AppModel;
	theme: Theme;
	keys: KeybindingsManager;
	images: ImageMode;
	/** Current terminal rows; the frame always fills the screen. */
	rows: () => number;
	requestRender: () => void;
	exit: () => void;
	/** Run the doctor again. Absent when the report came from a fixture. */
	recheck?: () => Promise<DoctorReport>;
	/** Data that arrives after the first frame, such as the inventory. Each result updates the model. */
	loaders?: Promise<(model: AppModel) => AppModel>[];
	/** Milliseconds per step while playing. */
	playInterval?: number;
	/** The terminal UI, for the New run code editor. Without it the recorded cell's code cannot be edited. */
	tui?: TUI;
	/** The growing trial a live screen reads. */
	feed?: LiveFeed;
}

/** A live screen redraws at most this often, which also caps how often it reads the trial's files. */
const WATCH_FRAME_MS = 250;
/** Without a file change event, the files are read again after this long, for file systems that send none. */
const WATCH_POLL_MS = 1000;

/** The interactive host for the screens: keys, the play timer, re-checks and real images. */
export class RoboApp implements Component {
	private model: AppModel;
	private readonly options: RoboAppOptions;
	private lastFrame: ScreenFrame | undefined;
	private lastWidth = 120;
	private timer: NodeJS.Timeout | undefined;
	private run: RunHandle | undefined;
	private runClock: NodeJS.Timeout | undefined;
	private editor: Editor | undefined;
	private watchTimer: NodeJS.Timeout | undefined;
	private changed = false;
	private polledAt = 0;
	private setupJob?: AbortController;
	private loginPaste?: (text: string) => void;
	private generation = 0;

	constructor(options: RoboAppOptions) {
		this.options = options;
		this.model = options.model;
		this.load(options.loaders ?? []);
		options.feed?.watch(() => {
			this.changed = true;
		});
		this.syncTimer();
	}

	private load(loaders: LoadedWorkspace["loaders"]): void {
		const generation = ++this.generation;
		for (const loader of loaders) {
			void loader.then((apply) => {
				if (generation !== this.generation) return;
				this.model = apply(this.model);
				this.options.requestRender();
			});
		}
	}

	get state(): AppModel {
		return this.model;
	}

	render(width: number): string[] {
		this.lastWidth = width;
		const route = this.model.route;
		const editor = route.screen === "newrun" && route.state.editingCode ? this.editor : undefined;
		this.lastFrame = renderApp(this.model, {
			theme: this.options.theme,
			keys: this.options.keys,
			width,
			height: Math.max(10, this.options.rows()),
			images: this.options.images,
			codeEditor: editor ? (inner) => editor.render(inner) : undefined,
		});
		return isGraphics(this.options.images) ? placeImages(this.lastFrame, this.options.images) : this.lastFrame.lines;
	}

	handleInput(data: string): void {
		const route = this.model.route;
		if (route.screen === "setup" && route.state.busy === "login" && this.loginPaste) {
			const text = data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~") ? data.slice(6, -6) : data;
			if (text.trim().startsWith("http://127.0.0.1:")) {
				this.loginPaste(text.trim());
				return;
			}
		}
		if (route.screen === "newrun" && route.state.editingCode && !this.model.overlay) {
			this.editCode(route.state, data);
			return;
		}
		const { model, effect, open } = update(this.model, data, this.options.keys, this.lastFrame, this.lastWidth);
		this.model = open ? this.open(model, open) : model;
		this.syncTimer();
		if (effect === "exit") {
			this.dispose();
			this.options.exit();
			return;
		}
		if (effect === "recheck") void this.recheck();
		if (effect === "launch") this.launch();
		if (effect === "stop") this.run?.stop();
		if (effect === "editCode") this.openEditor();
		if (effect === "cancel") this.setupJob?.abort();
		if (effect === "save" || effect === "test" || effect === "prepare" || effect === "login" || effect === "reuse")
			void this.configure(effect);
		if (effect !== "none") this.options.requestRender();
	}

	private refreshWorkspace(profiles?: string, selected?: string): void {
		const previous = this.model.workspace;
		const loaded = this.options.refresh?.(profiles);
		if (!previous || !loaded) return;
		const selection = { ...previous.selection, profile: selected ?? previous.selection.profile };
		this.model = { ...this.model, workspace: { ...loaded.workspace, selection } };
		this.options.recheck = loaded.recheck;
		this.load(loaded.loaders);
	}

	private async configure(action: "test" | "prepare" | "save" | "login" | "reuse"): Promise<void> {
		const { route, workspace } = this.model;
		if (route.screen !== "setup" || !workspace || this.setupJob) return;
		const controller = new AbortController();
		this.setupJob = controller;
		const { signal } = controller;
		const patch = (values: Partial<SetupState>) => {
			const current = this.model.route;
			if (this.setupJob !== controller || current.screen !== "setup") return;
			this.model = { ...this.model, route: { ...current, state: { ...current.state, ...values } } };
			this.options.requestRender();
		};
		const state = route.state;
		try {
			if (action === "save" || action === "login" || action === "reuse") {
				let saved: { name: string; path: string };
				if (action === "save") saved = { name: state.draft.name, path: saveModel(state.draft) };
				else if (action === "reuse") saved = connectLogin(existingPiLogin());
				else {
					patch({ busy: "login", error: false, message: undefined });
					const account = await browserLogin(signal, {
						showUrl: (loginUrl) => patch({ loginUrl }),
						onPaste: (accept) => {
							this.loginPaste = accept;
						},
					});
					signal.throwIfAborted();
					saved = connectLogin(account);
				}
				this.refreshWorkspace(saved.path, saved.name);
				const fresh = this.model.workspace ?? workspace;
				patch({
					...initialSetup(fresh, "models"),
					selected: fresh.environment?.ROBO_PI_AGENT_IMAGE ? "run" : "next",
					error: false,
					message: `Saved · ${saved.name} is selected for new runs.`,
				});
				return;
			}
			patch({ busy: action, log: [], error: false, message: undefined });
			if (action === "test") {
				const message = await testModel(state.draft, signal);
				patch({ message, selected: "save" });
			} else {
				const log: string[] = [];
				await setupEnvironment(state.config, {
					root: workspace.root,
					cwd: workspace.location,
					signal,
					output: (line) => {
						log.push(line);
						patch({ log: [...log] });
					},
				});
				this.refreshWorkspace(workspace.profilesPath);
				patch({
					selected: workspace.selection.profile ? "run" : "next",
					message:
						"Environment saved. " +
						(workspace.selection.profile ? "Choose an EFE task." : "Connect a model to continue."),
				});
			}
		} catch (failure) {
			if (action === "prepare" && this.setupJob === controller) this.refreshWorkspace(workspace.profilesPath);
			const message = signal.aborted
				? "Cancelled. You can retry."
				: failure instanceof Error
					? failure.message
					: "Setup failed.";
			patch({ error: true, message });
		} finally {
			patch({ busy: undefined, loginUrl: undefined });
			this.setupJob = undefined;
		}
	}

	private updateRun(change: (state: NewRunState, run: RunProgress) => NewRunState): void {
		const patch = (route: Route): Route =>
			route.screen === "newrun" && route.state.run
				? { ...route, state: change(route.state, route.state.run) }
				: route;
		this.model = { ...this.model, route: patch(this.model.route), history: this.model.history?.map(patch) };
	}

	/** Start the New run command: stream its output into the model and tick the elapsed time. */
	private launch(): void {
		const route = this.model.route;
		if (route.screen !== "newrun" || !route.state.run || this.run) return;
		const workspace = this.model.workspace ?? emptyWorkspace();
		const form = route.state.form;
		let environment: ReturnType<typeof runEnvironment>;
		try {
			environment = runEnvironment(workspace, form, route.state.run.prepareOnly);
		} catch {
			this.updateRun((state) => ({
				...state,
				run: null,
				message: "Cannot load model credentials. Check your profile in Models.",
			}));
			return;
		}
		const started = Date.now();
		const render = () => this.options.requestRender();
		this.runClock = setInterval(() => {
			this.updateRun((state, run) =>
				run.exit ? state : { ...state, run: { ...run, elapsedMs: Date.now() - started } },
			);
			render();
		}, 100);
		this.run = startRun(
			route.state.run.steps,
			{
				cwd: workspace.location,
				root: workspace.root,
				...environment,
			},
			{
				output: (text) => {
					this.updateRun((state, run) => ({ ...state, run: { ...run, lines: appendOutput(run.lines, text) } }));
					render();
				},
				step: (index) => {
					this.updateRun((state, run) => ({ ...state, run: { ...run, current: index } }));
					render();
				},
				exit: (exit) => {
					clearInterval(this.runClock);
					this.runClock = undefined;
					this.run = undefined;
					const elapsedMs = Date.now() - started;
					this.updateRun((state, run) => ({
						...state,
						run: { ...run, exit, elapsedMs, confirmStop: false, stopping: false },
					}));
					const path = exit.code === 0 && form.kind === "local" ? replayTarget(form, workspace) : null;
					const current = this.model.route;
					if (path && current.screen === "newrun") this.model = this.open(this.model, { kind: "replay", path });
					render();
				},
			},
		);
	}

	/** Put the recorded cell's code in a pi-tui Editor; the form shows it until esc. */
	private openEditor(): void {
		const route = this.model.route;
		if (route.screen !== "newrun") return;
		const { tui, theme } = this.options;
		if (!tui) {
			const state = { ...route.state, editingCode: false, message: "The code editor needs an interactive terminal" };
			this.model = { ...this.model, route: { ...route, state } };
			return;
		}
		this.editor ??= new Editor(tui, {
			borderColor: (text) => theme.fg("accent", text),
			selectList: {
				selectedPrefix: (text) => theme.fg("accent", text),
				selectedText: (text) => theme.fg("text", text),
				description: (text) => theme.fg("dim", text),
				scrollInfo: (text) => theme.fg("dim", text),
				noMatch: (text) => theme.fg("dim", text),
			},
		});
		this.editor.setText(route.state.form.code);
	}

	/** Keys while the code editor is open: esc closes it, enter starts a new line, tab indents. */
	private editCode(state: NewRunState, data: string): void {
		const editor = this.editor;
		const route = this.model.route;
		if (!editor || route.screen !== "newrun") return;
		const { keys } = this.options;
		const done = keys.matches(data, "robo.done");
		if (!done) {
			if (keys.matches(data, "robo.run")) editor.insertTextAtCursor("\n");
			else if (keys.matches(data, "robo.pane")) editor.insertTextAtCursor("    ");
			else editor.handleInput(data);
		}
		const form = { ...state.form, code: editor.getText() };
		this.model = { ...this.model, route: { ...route, state: { ...state, form, editingCode: !done } } };
		this.options.requestRender();
	}

	invalidate(): void {}

	/** Load a trial and show it in Replay, or say on the current screen why it could not be opened. */
	private open(model: AppModel, request: OpenRequest): AppModel {
		try {
			const trial = loadTrial(request.path);
			this.options.requestRender();
			return navigate(model, replayModel(trial).route);
		} catch (error) {
			const message = `Cannot open ${request.path}: ${error instanceof Error ? error.message : String(error)}`;
			const route = model.route;
			this.options.requestRender();
			if (route.screen === "home") return { ...model, route: { ...route, state: { ...route.state, message } } };
			if (route.screen === "library") return { ...model, route: { ...route, state: { ...route.state, message } } };
			if (route.screen === "newrun") return { ...model, route: { ...route, state: { ...route.state, message } } };
			return model;
		}
	}

	/** Stop the play timer, and end a running command so it does not outlive the screen. */
	dispose(): void {
		this.generation++;
		this.setupJob?.abort();
		this.setupJob = undefined;
		clearInterval(this.timer);
		this.timer = undefined;
		clearInterval(this.runClock);
		this.runClock = undefined;
		this.run?.kill();
		this.run = undefined;
		clearInterval(this.watchTimer);
		this.watchTimer = undefined;
		this.options.feed?.dispose();
	}

	private syncTimer(): void {
		const route = this.model.route;
		const playing = route.screen === "replay" && route.state.playing;
		if (playing && !this.timer) {
			this.timer = setInterval(() => this.tick(), this.options.playInterval ?? 1000);
		} else if (!playing && this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
		const watching = route.screen === "watch" && this.options.feed !== undefined;
		if (watching && !this.watchTimer) {
			this.watchTimer = setInterval(() => this.watchTick(), WATCH_FRAME_MS);
		} else if (!watching && this.watchTimer) {
			clearInterval(this.watchTimer);
			this.watchTimer = undefined;
		}
	}

	/** Advance the spinner and clock, and read the trial's files when they changed or the poll interval passed. */
	private watchTick(): void {
		const { feed } = this.options;
		const route = this.model.route;
		if (!feed || route.screen !== "watch") return;
		let { view, error } = route;
		const clock = Date.now();
		if (this.changed || clock - this.polledAt >= WATCH_POLL_MS) {
			this.changed = false;
			this.polledAt = clock;
			try {
				const next = feed.refresh();
				if (next) [view, error] = [next, null];
			} catch (failure) {
				error = failure instanceof Error ? failure.message : String(failure);
			}
		}
		const state = followView({ ...route.state, tick: route.state.tick + 1, now: feed.now() }, view);
		this.model = { ...this.model, route: { ...route, view, error, state } };
		this.options.requestRender();
	}

	private tick(): void {
		const route = this.model.route;
		if (route.screen !== "replay") return;
		const last = route.trial.steps.length - 1;
		const step = Math.min(last, route.state.step + 1);
		const state = {
			...route.state,
			step,
			expanded: false,
			transcriptScroll: 0,
			evidenceScroll: 0,
			playing: step < last,
		};
		this.model = { ...this.model, route: { ...route, state } };
		this.syncTimer();
		this.options.requestRender();
	}

	private async recheck(): Promise<void> {
		const { recheck } = this.options;
		const finish = (report: DoctorReport | null, error: string | null) => {
			const route = this.model.route;
			if (route.screen !== "doctor") return;
			const selected = report ? Math.min(route.state.selected, allChecks(report).length - 1) : route.state.selected;
			const workspace = this.model.workspace;
			this.model = {
				...this.model,
				route: { screen: "doctor", report: report ?? route.report, state: { selected, checking: false, error } },
				workspace: workspace && report ? { ...workspace, doctor: { status: "ready", value: report } } : workspace,
			};
			this.options.requestRender();
		};
		if (!recheck) {
			finish(null, null);
			return;
		}
		try {
			finish(await recheck(), null);
		} catch (error) {
			finish(null, error instanceof Error ? error.message : String(error));
		}
	}
}
