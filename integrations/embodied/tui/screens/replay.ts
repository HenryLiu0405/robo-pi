import type { KeybindingsManager } from "@earendil-works/pi-tui";
import type { ImageMode, ImagePlacement } from "../components/camera.ts";
import { footer, header, type KeyHint } from "../components/chrome.ts";
import { evidencePane } from "../components/evidence.ts";
import { panel } from "../components/panel.ts";
import { scrubber } from "../components/scrubber.ts";
import { columns, fit, formatTokens, frameRows } from "../components/text.ts";
import { timeline } from "../components/timeline.ts";
import { transcript } from "../components/transcript.ts";
import { evidenceFor, movingActions } from "../data/evidence.ts";
import type { Probe } from "../data/newrun.ts";
import type { Trial } from "../data/trial.ts";
import type { Theme } from "../theme/palette.ts";

/** One rendered frame: exactly height rows of width columns, plus where real images go. */
export interface ScreenFrame {
	lines: string[];
	images: ImagePlacement[];
	/** How far each scrollable pane could scroll in this frame, so key handling can stop at the end. */
	scroll?: { transcript: number; evidence: number; detail?: number };
}

export interface ScreenContext {
	theme: Theme;
	keys: KeybindingsManager;
	width: number;
	height: number;
	images: ImageMode;
	/** New run: the lines of the live code editor while the recorded cell's code is being edited. */
	codeEditor?: (width: number) => string[];
	/** New run: what the form checks read from the machine. Defaults to this machine. */
	probe?: Probe;
}

export type ReplayPane = "timeline" | "transcript" | "evidence";
export const REPLAY_PANES: readonly ReplayPane[] = ["timeline", "transcript", "evidence"];

export interface ReplayState {
	step: number;
	pane: ReplayPane;
	expanded: boolean;
	camera: number;
	playing: boolean;
	transcriptScroll: number;
	evidenceScroll: number;
}

export function initialReplayState(): ReplayState {
	return {
		step: 0,
		pane: "timeline",
		expanded: false,
		camera: 0,
		playing: false,
		transcriptScroll: 0,
		evidenceScroll: 0,
	};
}

/** Pane widths for a terminal width: the transcript takes what the timeline and evidence leave. */
export function replayWidths(width: number): [number, number, number] {
	const left = Math.max(26, Math.min(40, Math.round(width * 0.24)));
	const right = Math.max(32, Math.min(52, Math.round(width * 0.3)));
	return [left, Math.max(20, width - left - right - 2), right];
}

function hints(pane: ReplayPane): KeyHint[] {
	const common: KeyHint[] = [
		{ keys: ["robo.stepBack", "robo.stepForward"], action: "step" },
		{ keys: "robo.pane", action: "pane" },
		{ keys: "robo.glossary", action: "glossary" },
		{ keys: "robo.keys", action: "keys" },
		{ keys: "robo.back", action: "quit" },
	];
	switch (pane) {
		case "timeline":
			return [{ keys: "robo.play", action: "play" }, { keys: ["robo.up", "robo.down"], action: "cell" }, ...common];
		case "transcript":
			return [
				{ keys: "robo.play", action: "play" },
				{ keys: ["robo.up", "robo.down"], action: "scroll" },
				{ keys: "robo.expand", action: "expand" },
				...common,
			];
		case "evidence":
			return [
				{ keys: "robo.camera", action: "camera" },
				{ keys: ["robo.up", "robo.down"], action: "scroll" },
				...common,
			];
	}
}

export function verdict(theme: Theme, trial: Trial): string {
	if (trial.outcome.status === "ERROR") return theme.bg("errorBg", theme.fg("error", " ERROR "));
	if (trial.reward === null)
		return theme.bg("surface", theme.fg("dim", trial.kind === "local" ? " NO SCORE " : " UNSCORED "));
	return trial.reward >= 1
		? theme.bg("okBg", theme.fg("ok", " PASSED "))
		: theme.bg("errorBg", theme.fg("error", " FAILED "));
}

function summary(theme: Theme, trial: Trial): string {
	const actions = trial.cells.reduce((sum, cell) => sum + movingActions(cell).length, 0);
	const facts = [
		trial.cells.length + (trial.cells.length === 1 ? " cell" : " cells"),
		actions + (actions === 1 ? " action" : " actions"),
	];
	if (trial.inputTokens !== null) facts.push(`${formatTokens(trial.inputTokens)} tok`);
	const model = trial.model ?? (trial.kind === "local" ? "no model · recorded cell" : "model unknown");
	return `${theme.fg("dim", `${model}   ${facts.join(" · ")}`)}  ${verdict(theme, trial)}`;
}

/** Replay: Trial timeline, Transcript and Evidence panes over a scrubber. A pure function of its inputs. */
export function renderReplay(trial: Trial, state: ReplayState, context: ScreenContext): ScreenFrame {
	const { theme, keys, width, height } = context;
	const paneHeight = Math.max(8, height - 6);
	const [left, middle, right] = replayWidths(width);
	const step = Math.max(0, Math.min(state.step, trial.steps.length - 1));
	const selected = trial.steps[step];
	const evidence = evidenceFor(trial, step);
	const cellCount = trial.cells.length;
	const transcriptMeta =
		selected?.kind === "cell"
			? theme.fg("dim", `cell ${selected.cell} of ${cellCount}`)
			: trial.steps.length
				? theme.fg("dim", `step ${step + 1} of ${trial.steps.length}`)
				: "";
	const evidenceBlock = evidencePane(
		theme,
		trial,
		evidence,
		state.camera,
		right - 4,
		paneHeight - 2,
		context.images,
		state.evidenceScroll,
	);
	const transcriptBlock = transcript(
		theme,
		trial,
		step,
		state.expanded,
		state.transcriptScroll,
		middle - 4,
		paneHeight - 2,
	);
	const panes = columns(
		[
			panel(theme, timeline(theme, trial, step, left - 4, paneHeight - 2), {
				title: "Trial",
				width: left,
				height: paneHeight,
				focus: state.pane === "timeline",
			}),
			panel(theme, transcriptBlock.rows, {
				title: "Transcript",
				width: middle,
				height: paneHeight,
				focus: state.pane === "transcript",
				meta: transcriptMeta,
			}),
			panel(theme, evidenceBlock.rows, {
				title: "Evidence",
				width: right,
				height: paneHeight,
				focus: state.pane === "evidence",
			}),
		],
		[left, middle, right],
	);
	const status = theme.fg("dim", trial.synthetic ? "replay · synthetic fixture" : `replay · ${trial.name}`);
	const lines = [
		header(theme, ["replay", trial.name], summary(theme, trial), width),
		"",
		...panes,
		"",
		scrubber(theme, trial, step, state.playing, width),
	];
	const body = frameRows(lines, width, height - 1);
	body.push(footer(theme, keys, hints(state.pane), status, width));
	const images: ImagePlacement[] = [];
	if (evidenceBlock.image) {
		const { image } = evidenceBlock;
		images.push({ ...image, row: image.row + 3, col: image.col + left + middle + 2 + 2 });
	}
	return {
		lines: body.map((line) => fit(line, width)),
		images,
		scroll: { transcript: transcriptBlock.maxScroll, evidence: evidenceBlock.maxScroll },
	};
}
