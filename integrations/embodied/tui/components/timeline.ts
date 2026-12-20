import { cellOf, movingActions, stepSummary, toolUses } from "../data/evidence.ts";
import type { Step, Trial } from "../data/trial.ts";
import type { Theme } from "../theme/palette.ts";
import { selectRow } from "./panel.ts";
import { fit, formatSeconds, spread } from "./text.ts";

interface Row {
	step: number | null;
	text: string;
}

function glyph(theme: Theme, step: Step): string {
	switch (step.kind) {
		case "think":
		case "say":
			return theme.fg("accent", "◇");
		case "cell":
			return theme.fg("cell", "▸");
		case "verifier":
			return theme.fg(step.passed ? "ok" : "error", "◉");
	}
}

function name(step: Step): string {
	switch (step.kind) {
		case "think":
			return "think";
		case "say":
			return "reply";
		case "cell":
			return `cell ${step.cell}`;
		case "verifier":
			return "verifier";
	}
}

function rows(theme: Theme, trial: Trial, selected: number, live: TimelineLive | undefined): Row[] {
	const out: Row[] = [];
	trial.steps.forEach((step, index) => {
		const running = step.kind === "cell" && step.cell === live?.running;
		const number = theme.fg("dim", String(index + 1).padStart(2));
		const label =
			index === selected
				? theme.bold(theme.fg("text", fit(name(step), 9)))
				: step.kind === "cell"
					? theme.fg("text", fit(name(step), 9))
					: step.kind === "verifier"
						? theme.fg(step.passed ? "ok" : "error", fit(name(step), 9))
						: theme.fg("muted", fit(name(step), 9));
		out.push({
			step: index,
			text: `${number} ${running ? theme.fg("skill", live!.spinner) : glyph(theme, step)} ${label}${theme.fg("dim", stepSummary(trial, step))}`,
		});
		const cell = cellOf(trial, step);
		if (!cell) return;
		for (const method of cell.methods)
			out.push({ step: null, text: `     ${theme.fg("skill", "⌁")}${theme.fg("dim", ` ${method}`)}` });
		for (const { tool, count } of toolUses(trial, cell)) {
			out.push({
				step: null,
				text: `     ${theme.fg("call", "⚙")}${theme.fg("dim", ` ${tool}${count > 1 ? ` ×${count}` : ""}`)}`,
			});
		}
		const actions = movingActions(cell);
		if (actions.length) {
			const kinds = [...new Set(actions.map((action) => action.actionType ?? action.operation))].join(", ");
			const settled = actions.every((action) => {
				const status = trial.receipts[action.requestId ?? ""]?.status ?? action.status;
				return status === "completed" || status === "scheduled";
			});
			const mark = settled ? theme.fg("ok", "✓") : theme.fg("error", "✗");
			out.push({
				step: null,
				text: `     ${theme.fg("action", "⇢")}${theme.fg("dim", ` ${kinds} ×${actions.length}  `)}${mark}`,
			});
		}
	});
	return out;
}

/** A trial that is still running: its status line replaces the verdict, and the running cell gets a spinner. */
export interface TimelineLive {
	status: string;
	clock: string;
	running: number | null;
	spinner: string;
}

/** The trial as a list of steps: thoughts, Python cells with what they called and submitted, and the verifier. */
export function timeline(
	theme: Theme,
	trial: Trial,
	selected: number,
	width: number,
	height: number,
	live?: TimelineLive,
): string[] {
	const verdict =
		trial.outcome.status === "ERROR"
			? theme.fg("error", fit(`! ${trial.outcome.reason}`, width))
			: trial.reward === null
				? theme.fg("dim", "○ no verifier score")
				: trial.reward >= 1
					? theme.fg("ok", "✓ verifier passed")
					: theme.fg("error", `✗ verifier reward ${trial.reward.toFixed(2)}`);
	const duration = trial.durationSeconds === null ? "" : theme.fg("dim", formatSeconds(trial.durationSeconds));
	const head = [
		live ? spread(live.status, live.clock, width) : spread(verdict, duration, width),
		theme.fg("dim", fit(trial.task ?? (trial.kind === "local" ? "recorded cell · no model" : "task unknown"), width)),
		"",
	];
	const body = rows(theme, trial, selected, live);
	if (!body.length) {
		const empty = live ? "No steps yet · the model's first message shows here." : "No steps were recorded.";
		return [...head, theme.fg("dim", empty)];
	}
	const room = Math.max(1, height - head.length);
	const at = Math.max(
		0,
		body.findIndex((row) => row.step === selected),
	);
	const start = Math.max(0, Math.min(at - Math.floor(room / 3), body.length - room));
	return [
		...head,
		...body.slice(start, start + room).map((row) => selectRow(theme, row.text, width, row.step === selected)),
	];
}
