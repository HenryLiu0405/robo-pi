import {
	allocateImageId,
	type Component,
	encodeITerm2,
	encodeKitty,
	type KeybindingsManager,
} from "@earendil-works/pi-tui";
import { type GraphicsMode, type ImageMode, isGraphics } from "./components/camera.ts";
import { glossaryLength, glossaryOverlay, keysOverlay } from "./components/overlay.ts";
import { overlay } from "./components/text.ts";
import type { DoctorReport } from "./data/doctor.ts";
import { pngBase64, readImageFile } from "./data/image.ts";
import type { LiveFeed, LiveView } from "./data/live.ts";
import type { Trial } from "./data/trial.ts";
import { allChecks, type DoctorState, initialDoctorState, renderDoctor } from "./screens/doctor.ts";
import {
	initialReplayState,
	REPLAY_PANES,
	type ReplayState,
	renderReplay,
	type ScreenContext,
	type ScreenFrame,
} from "./screens/replay.ts";
import { followView, initialWatchState, renderWatch, type WatchState } from "./screens/watch.ts";
import type { Theme } from "./theme/palette.ts";

export type Route =
	| { screen: "replay"; trial: Trial; state: ReplayState }
	| { screen: "doctor"; report: DoctorReport | null; state: DoctorState }
	| { screen: "watch"; view: LiveView | null; error: string | null; state: WatchState };

export type Overlay = { kind: "keys" } | { kind: "glossary"; scroll: number };

/** Everything on screen. Rendering and key handling are pure functions of it. */
export interface AppModel {
	route: Route;
	overlay: Overlay | null;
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

/** Render the current screen and draw an open overlay on top of it. Real images are hidden under an overlay. */
export function renderApp(model: AppModel, context: ScreenContext): ScreenFrame {
	const { route } = model;
	const frame =
		route.screen === "replay"
			? renderReplay(route.trial, route.state, context)
			: route.screen === "watch"
				? renderWatch(route.view, route.error, route.state, context)
				: renderDoctor(route.report, route.state, context);
	if (!model.overlay) return frame;
	const box =
		model.overlay.kind === "keys"
			? keysOverlay(context.theme, context.keys, context.width - 4, context.height - 2)
			: glossaryOverlay(context.theme, context.keys, model.overlay.scroll, context.width - 4, context.height - 2);
	const top = Math.max(1, Math.floor((context.height - box.lines.length) / 2));
	const left = Math.max(0, Math.floor((context.width - box.width) / 2));
	return { ...frame, lines: overlay(frame.lines, box.lines, top, left, context.width), images: [] };
}

/** What the host has to do after a key: nothing beyond rendering, run the checks again, or leave. */
export type Effect = "none" | "render" | "recheck" | "exit";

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
 * must do; keys that mean nothing here leave the model as it is.
 */
export function update(
	model: AppModel,
	data: string,
	keys: KeybindingsManager,
	frame?: ScreenFrame,
	viewWidth = 120,
): { model: AppModel; effect: Effect } {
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
	if (keys.matches(data, "robo.back")) return { model, effect: "exit" };
	if (keys.matches(data, "robo.keys")) return { model: { ...model, overlay: { kind: "keys" } }, effect: "render" };
	if (keys.matches(data, "robo.glossary"))
		return { model: { ...model, overlay: { kind: "glossary", scroll: 0 } }, effect: "render" };
	if (route.screen === "watch") return updateWatch(model, route, data, keys, frame);
	if (route.screen === "replay") {
		const state = updateReplay(route.trial, route.state, data, keys, frame);
		return state ? { model: { ...model, route: { ...route, state } }, effect: "render" } : { model, effect: "none" };
	}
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

export interface RoboAppOptions {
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
	/** Milliseconds per step while playing. */
	playInterval?: number;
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
	private watchTimer: NodeJS.Timeout | undefined;
	private changed = false;
	private polledAt = 0;

	constructor(options: RoboAppOptions) {
		this.options = options;
		this.model = options.model;
		options.feed?.watch(() => {
			this.changed = true;
		});
		this.syncTimer();
	}

	get state(): AppModel {
		return this.model;
	}

	render(width: number): string[] {
		this.lastWidth = width;
		this.lastFrame = renderApp(this.model, {
			theme: this.options.theme,
			keys: this.options.keys,
			width,
			height: Math.max(10, this.options.rows()),
			images: this.options.images,
		});
		return isGraphics(this.options.images) ? placeImages(this.lastFrame, this.options.images) : this.lastFrame.lines;
	}

	handleInput(data: string): void {
		const { model, effect } = update(this.model, data, this.options.keys, this.lastFrame, this.lastWidth);
		this.model = model;
		this.syncTimer();
		if (effect === "exit") {
			this.dispose();
			this.options.exit();
			return;
		}
		if (effect === "recheck") void this.recheck();
		if (effect !== "none") this.options.requestRender();
	}

	invalidate(): void {}

	dispose(): void {
		clearInterval(this.timer);
		this.timer = undefined;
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
			this.model = {
				...this.model,
				route: { screen: "doctor", report: report ?? route.report, state: { selected, checking: false, error } },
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
