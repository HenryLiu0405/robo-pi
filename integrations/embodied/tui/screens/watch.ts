import type { ImagePlacement } from "../components/camera.ts";
import { footer, header, type KeyHint } from "../components/chrome.ts";
import { evidencePane } from "../components/evidence.ts";
import { label, panel } from "../components/panel.ts";
import { columns, fit, formatClock, formatSeconds, frameRows, visibleWidth, wrap } from "../components/text.ts";
import { timeline } from "../components/timeline.ts";
import { transcript } from "../components/transcript.ts";
import { evidenceFor, movingActions } from "../data/evidence.ts";
import type { Gauge, LiveView } from "../data/live.ts";
import type { Trial } from "../data/trial.ts";
import type { Theme, Token } from "../theme/palette.ts";
import {
	initialReplayState,
	type ReplayPane,
	type ReplayState,
	replayWidths,
	type ScreenContext,
	type ScreenFrame,
	verdict,
} from "./replay.ts";

/** Replay's state plus what only a running trial needs. */
export interface WatchState extends ReplayState {
	/** Keep the newest step selected as steps arrive. */
	follow: boolean;
	/** Frames drawn since the screen opened; turns the spinner. */
	tick: number;
	/** The current time in Unix seconds, from the host's clock. */
	now: number;
}

/** With follow on, select the newest step of the view. */
export function followView(state: WatchState, view: LiveView | null): WatchState {
	const last = Math.max(0, (view?.trial?.steps.length ?? 0) - 1);
	if (!state.follow || state.step === last) return state;
	return { ...state, step: last, expanded: false, transcriptScroll: 0, evidenceScroll: 0 };
}

export function initialWatchState(view: LiveView | null, now: number): WatchState {
	return followView({ ...initialReplayState(), follow: true, tick: 0, now }, view);
}

const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

function compact(value: number): string {
	if (value < 10_000) return String(Math.round(value));
	return value < 1_000_000 ? `${Math.round(value / 1000)}k` : `${(value / 1_000_000).toFixed(1)}M`;
}

function tokens(value: number): string {
	if (value < 1000) return String(value);
	return value < 10_000 ? `${(value / 1000).toFixed(1)}k` : `${Math.round(value / 1000)}k`;
}

/** Budget bars fill green, then yellow past 60 %, then red past 85 %: the only gradient, because it means how close. */
function fillToken(share: number): Token {
	return share >= 0.85 ? "error" : share >= 0.6 ? "skill" : "ok";
}

const BUDGET_LABEL = 14;
const BUDGET_VALUE = 12;

function budgetRow(theme: Theme, name: string, share: number | null, value: string, width: number): string {
	const bar = Math.max(3, width - BUDGET_LABEL - BUDGET_VALUE - 1);
	const filled = share === null ? 0 : Math.max(share > 0 ? 1 : 0, Math.min(bar, Math.round(share * bar)));
	const track =
		(share === null ? "" : theme.fg(fillToken(share), "━".repeat(filled))) +
		theme.fg("faint", "─".repeat(bar - filled));
	return `${theme.fg("dim", fit(name, BUDGET_LABEL))}${track} ${fit(value, BUDGET_VALUE)}`;
}

function gaugeValue(theme: Theme, gauge: Gauge, format: (value: number) => string): string {
	if (gauge.used === null && gauge.limit === null) return theme.fg("dim", "unknown");
	const side = (value: number | null) =>
		value === null ? theme.fg("dim", "unknown") : theme.fg("text", format(value));
	return `${side(gauge.used)}${theme.fg("dim", "/")}${side(gauge.limit)}`;
}

function gaugeShare(gauge: Gauge): number | null {
	return gauge.used === null || !gauge.limit ? null : Math.min(1, gauge.used / gauge.limit);
}

/** Seconds the trial has run: to its end once finished, else to now. */
function elapsed(view: LiveView, now: number): number | null {
	const { startedAt, endedAt } = view.budgets.wallClock;
	return startedAt === null ? null : Math.max(0, (endedAt ?? now) - startedAt);
}

/** The limits the trial runs under, each from a recorded field. A field the trial has not written reads unknown. */
export function budgetRows(theme: Theme, view: LiveView, now: number, width: number): string[] {
	const { controlSteps, images, inputTokens, wallClock, resets } = view.budgets;
	const clock: Gauge = { used: elapsed(view, now), limit: wallClock.limit };
	const resetValue =
		resets.left === null
			? theme.fg("dim", "unknown")
			: resets.total === 0
				? theme.fg("text", "0 allowed")
				: theme.fg("text", `${resets.left} left`);
	const resetShare =
		resets.left !== null && resets.total
			? Math.min(1, Math.max(0, (resets.total - resets.left) / resets.total))
			: null;
	return [
		label(theme, "Budgets"),
		budgetRow(theme, "control steps", gaugeShare(controlSteps), gaugeValue(theme, controlSteps, compact), width),
		budgetRow(theme, "images / req", gaugeShare(images), gaugeValue(theme, images, String), width),
		budgetRow(theme, "input tokens", gaugeShare(inputTokens), gaugeValue(theme, inputTokens, tokens), width),
		budgetRow(
			theme,
			"wall clock",
			gaugeShare(clock),
			gaugeValue(theme, clock, (seconds) => formatClock(seconds, "minutes")),
			width,
		),
		budgetRow(theme, "resets", resetShare, resetValue, width),
	];
}

function pill(theme: Theme, view: LiveView | null): string {
	const trial = view?.trial;
	if (!view || !trial) return theme.bg("surface", theme.fg("dim", " ○ WAITING "));
	if (!view.finished) return theme.bg("errorBg", theme.fg("error", " ● LIVE "));
	if (trial.reward !== null || trial.outcome.status === "ERROR") return verdict(theme, trial);
	return theme.bg("surface", theme.fg("text", " ENDED "));
}

function summary(theme: Theme, view: LiveView | null): string {
	const trial = view?.trial;
	if (!trial) return pill(theme, view);
	const actions = trial.cells.reduce((sum, cell) => sum + movingActions(cell).length, 0);
	const facts = [
		trial.cells.length + (trial.cells.length === 1 ? " cell" : " cells"),
		actions + (actions === 1 ? " action" : " actions"),
	];
	return `${theme.fg("dim", `${trial.model ?? "model unknown"}   ${facts.join(" · ")}`)}  ${pill(theme, view)}`;
}

function hints(view: LiveView | null, state: WatchState): KeyHint[] {
	const pane: ReplayPane = state.pane;
	const end: KeyHint[] = [
		{ keys: "robo.glossary", action: "glossary" },
		{ keys: "robo.keys", action: "keys" },
	];
	if (!view?.trial) return [...end, { keys: "robo.detach", action: "stop watching", all: true }];
	const panes: KeyHint[] = [
		{ keys: ["robo.up", "robo.down"], action: pane === "timeline" ? "cell" : "scroll" },
		{ keys: "robo.pane", action: "pane" },
	];
	if (pane === "transcript") panes.push({ keys: "robo.expand", action: "expand" });
	if (pane === "evidence") panes.push({ keys: "robo.camera", action: "camera" });
	if (view.finished) {
		const step: KeyHint = { keys: ["robo.stepBack", "robo.stepForward"], action: "step" };
		return [
			{ keys: "robo.openReplay", action: "open in replay" },
			step,
			...panes,
			...end,
			{ keys: "robo.back", action: "quit" },
		];
	}
	return [
		{ keys: "robo.follow", action: state.follow ? "following" : "follow" },
		...panes,
		...end,
		{ keys: "robo.detach", action: "stop watching", all: true },
	];
}

function home(path: string): string {
	const user = process.env.HOME;
	return user && path.startsWith(`${user}/`) ? `~${path.slice(user.length)}` : path;
}

/** The row under the panes: where the evidence is written while it runs, and how the trial ended once it has. */
function statusLine(theme: Theme, view: LiveView, keys: ScreenContext["keys"], width: number): string {
	const trial = view.trial;
	if (!trial || !view.finished) {
		const note =
			theme.fg("dim", "recording as it runs · replay any time with ") + theme.fg("text", "robo-pi replay DIR");
		const room = Math.max(12, width - visibleWidth(note) - 15);
		const path = home(view.evidence ?? view.directory);
		const shown = path.length > room ? `…${path.slice(path.length - room + 1)}` : path;
		return fit(` ${theme.fg("dim", "trial dir")} ${theme.fg("text", shown)}   ${note}`, width);
	}
	const how = (trial.termination || trial.outcome.reason || "ended").replaceAll("_", " ");
	const score =
		trial.reward === null
			? theme.fg("dim", trial.outcome.status === "ERROR" ? "excluded from scoring" : "no verifier score yet")
			: theme.fg(trial.reward >= 1 ? "ok" : "error", `verifier reward ${trial.reward.toFixed(2)}`);
	const open = keys.getKeys("robo.openReplay")[0] ?? "o";
	return fit(
		` ${theme.fg("text", `trial ${how}`)}${theme.fg("dim", " · ")}${score}${theme.fg("dim", " · press ")}${theme.bold(theme.fg("text", open))}${theme.fg("dim", " to open it in replay")}   ${theme.fg("dim", home(view.evidence ?? view.directory))}`,
		width,
	);
}

function readOnlyLine(theme: Theme, view: LiveView, width: number): string {
	const text = view.finished
		? "Read-only: the trial has ended."
		: view.trialKind === "regression"
			? "Read-only: watching never changes the trial."
			: "Read-only: steering a running evaluation would change its score.";
	return theme.bg("surface", fit(` ${theme.fg("faint", "›")} ${theme.fg("dim", text)}`, width));
}

function waitingPanel(
	theme: Theme,
	view: LiveView | null,
	error: string | null,
	state: WatchState,
	width: number,
	height: number,
): string[] {
	const spin = SPINNER[state.tick % SPINNER.length]!;
	const body = error
		? [
				theme.fg("error", "This trial cannot be watched."),
				"",
				...wrap(theme.fg("muted", error), width - 8),
				"",
				...wrap(
					theme.fg(
						"dim",
						"robo-pi keeps checking. Pass a Harbor trial or job directory, an agent/pi-embodied directory or a local --output directory.",
					),
					width - 8,
				),
			]
		: [
				theme.fg("skill", `${spin} waiting for the trial to start writing evidence`),
				"",
				`${theme.fg("dim", "watching")} ${theme.fg("text", home(view?.directory ?? ""))}`,
				...wrap(
					theme.fg(
						"dim",
						"Steps show here once the trial writes agent/pi-embodied/ (Harbor) or resources/ (a local --output run). Starting the container can take a minute.",
					),
					width - 8,
				),
			];
	return panel(theme, body, { title: "Live trial", width, height, focus: true });
}

function transcriptMeta(theme: Theme, trial: Trial, view: LiveView, step: number, spin: string): string {
	if (view.running) return theme.fg("skill", `${spin} cell ${view.running.cell} running`);
	if (!trial.steps.length) return "";
	const selected = trial.steps[step];
	return selected?.kind === "cell"
		? theme.fg("dim", `cell ${selected.cell} of ${trial.cells.length}`)
		: theme.fg("dim", `step ${step + 1} of ${trial.steps.length}`);
}

/**
 * Live trial: replay's Trial, Transcript and Evidence panes fed by a trial that is still running, with budget bars in
 * place of the scrubber. A pure function of the latest view, the state and the clock in the state.
 */
export function renderWatch(
	view: LiveView | null,
	error: string | null,
	state: WatchState,
	context: ScreenContext,
): ScreenFrame {
	const { theme, keys, width, height } = context;
	const paneHeight = Math.max(8, height - 6);
	const name = view?.trial?.name ?? view?.directory.split("/").at(-1) ?? "";
	const lines = [header(theme, ["watch", name], summary(theme, view), width), ""];
	const trial = view?.trial;
	const status = theme.fg("dim", !trial ? "waiting" : view.finished ? "finished" : "read-only");
	if (!view || !trial || error) {
		lines.push(...waitingPanel(theme, view, error, state, width, paneHeight), "");
		const body = frameRows(lines, width, height - 1);
		body.push(footer(theme, keys, hints(null, state), status, width));
		return { lines: body.map((line) => fit(line, width)), images: [] };
	}
	const [left, middle, right] = replayWidths(width);
	const step = Math.max(0, Math.min(state.step, trial.steps.length - 1));
	const spin = SPINNER[state.tick % SPINNER.length]!;
	const seconds = elapsed(view, state.now);
	const live = view.finished
		? undefined
		: {
				status: theme.fg(
					"skill",
					view.running
						? `${spin} cell ${view.running.cell} running`
						: view.settled
							? `${spin} wrapping up`
							: `${spin} waiting for the model`,
				),
				clock: seconds === null ? "" : theme.fg("dim", formatClock(seconds, "minutes")),
				running: view.running?.cell ?? null,
				spinner: spin,
			};
	const running = view.running
		? {
				cell: view.running.cell,
				label:
					view.running.since === null
						? `${spin} running`
						: `${spin} running ${formatSeconds(Math.max(0, state.now - view.running.since))}`,
			}
		: undefined;
	const transcriptBlock = trial.steps.length
		? transcript(theme, trial, step, state.expanded, state.transcriptScroll, middle - 4, paneHeight - 4, running)
		: { rows: [theme.fg("dim", "◇ Waiting for the model's first reply…")], maxScroll: 0 };
	const transcriptRows = frameRows(transcriptBlock.rows, middle - 4, paneHeight - 4);
	const evidenceBlock = evidencePane(
		theme,
		trial,
		evidenceFor(trial, step),
		state.camera,
		right - 4,
		paneHeight - 2,
		context.images,
		state.evidenceScroll,
		[...budgetRows(theme, view, state.now, right - 4), ""],
	);
	const panes = columns(
		[
			panel(theme, timeline(theme, trial, step, left - 4, paneHeight - 2, live), {
				title: "Trial",
				width: left,
				height: paneHeight,
				focus: state.pane === "timeline",
			}),
			panel(theme, [...transcriptRows, "", readOnlyLine(theme, view, middle - 4)], {
				title: "Transcript",
				width: middle,
				height: paneHeight,
				focus: state.pane === "transcript",
				meta: transcriptMeta(theme, trial, view, step, spin),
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
	lines.push(...panes, "", statusLine(theme, view, keys, width));
	const body = frameRows(lines, width, height - 1);
	body.push(footer(theme, keys, hints(view, state), status, width));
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
