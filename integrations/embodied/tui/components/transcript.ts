import { controlSteps, movingActions, plain, receiptWord, type ToolUse, toolUses } from "../data/evidence.ts";
import type { Action, Cell, Step, ToolCall, Trial } from "../data/trial.ts";
import type { Theme } from "../theme/palette.ts";
import { fit, formatSeconds, shortId, spread, wrap } from "./text.ts";

const CODE_LINES = 8;
const OUTPUT_LINES = 4;

function pill(theme: Theme, text: string, token: "ok" | "skill" | "error" | "dim"): string {
	const surface = token === "ok" ? "okBg" : token === "error" ? "errorBg" : "surface";
	return theme.bg(surface, theme.fg(token, ` ${text} `));
}

function brief(value: unknown, width: number): string {
	if (value === undefined) return "";
	const text = typeof value === "string" ? value : JSON.stringify(value);
	return text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text;
}

function callRows(theme: Theme, call: ToolCall, width: number): string[] {
	const status = call.isError ? theme.fg("error", "  error") : "";
	const output = call.outputValue === undefined ? "" : theme.fg("dim", `  → ${brief(call.outputValue, width)}`);
	const ids = [`call ${shortId(call.callId)}`];
	if (call.version) ids.push(`version ${shortId(call.version)}`);
	if (call.source) ids.push(call.source);
	return [
		fit(`  ${theme.fg("call", "⚙ robot.call")} ${theme.fg("text", call.tool)}${status}${output}`, width),
		`  ${theme.fg("faint", "⎿ ")}${theme.fg("dim", ids.join(" · "))}`,
	];
}

function actionRows(theme: Theme, trial: Trial, action: Action): string[] {
	const receipt = trial.receipts[action.requestId ?? ""];
	const word = receiptWord(receipt?.status ?? action.status);
	const count = action.submittedRows.length ? ` ×${action.submittedRows.length}` : "";
	const verb = action.effect === "observe" ? "observe" : "submit";
	const ids = action.proposalId ? [`proposal ${shortId(action.proposalId)}`] : [];
	ids.push(`request ${shortId(action.requestId)}`);
	const steps = controlSteps(receipt?.feedback ?? action.feedback);
	if (steps) ids.push(`control steps ${steps[0]} → ${steps[1]}`);
	const late = (receipt?.feedback ?? action.feedback).late_steps;
	if (typeof late === "number") ids.push(`late ${late}`);
	return [
		"  " +
			theme.fg("action", `⇢ ${verb}`) +
			" " +
			theme.fg("text", (action.actionType ?? action.operation) + count) +
			"  " +
			pill(theme, word.text, word.token),
		`  ${theme.fg("faint", "⎿ ")}${theme.fg("dim", ids.join(" · "))}`,
	];
}

/** Recorded calls get a row each; counted uses from older trials get one row per Tool and one shared ⎿ note. */
function useRows(theme: Theme, uses: readonly ToolUse[], width: number): string[] {
	const rows: string[] = [];
	const counted = uses.filter((use) => !use.calls.length);
	for (const use of uses) for (const call of use.calls) rows.push(...callRows(theme, call, width));
	for (const use of counted) {
		rows.push(
			`  ${theme.fg("call", "⚙ robot.call")} ${theme.fg("text", use.tool)}${theme.fg("dim", use.count > 1 ? ` ×${use.count}` : "")}`,
		);
	}
	if (counted.length)
		rows.push(
			`  ${theme.fg("faint", "⎿ ")}${theme.fg("dim", "counted in repl-cells.jsonl · this trial has no tool-calls.jsonl")}`,
		);
	return rows;
}

/** A cell that has started and not finished: its spinner and time replace the cell's totals. */
export interface RunningCell {
	cell: number;
	label: string;
}

function cellRows(
	theme: Theme,
	trial: Trial,
	cell: Cell,
	width: number,
	expanded: boolean,
	running: RunningCell | undefined,
): string[] {
	const live = running?.cell === cell.cell;
	const uses = toolUses(trial, cell);
	const toolCount = uses.reduce((sum, use) => sum + use.count, 0);
	const actions = movingActions(cell);
	const facts = [
		cell.elapsedSeconds === null ? "" : formatSeconds(cell.elapsedSeconds),
		toolCount + (toolCount === 1 ? " tool" : " tools"),
		actions.length + (actions.length === 1 ? " action" : " actions"),
	].filter(Boolean);
	const out = [
		spread(
			theme.fg("cell", "▸ ") + theme.bold(theme.fg("text", "python")) + theme.fg("dim", `  cell ${cell.cell}`),
			live ? theme.fg("skill", running!.label) : theme.fg("dim", facts.join(" · ")),
			width,
		),
	];
	if (cell.code === null) {
		out.push(theme.fg("dim", "  code not recorded · a local run keeps no model session"));
	} else {
		const code = cell.code.replace(/\s+$/, "").split("\n");
		const shown = expanded ? code : code.slice(0, CODE_LINES);
		out.push(theme.bg("surface", fit("", width)));
		for (const line of shown)
			out.push(theme.bg("surface", fit(`  ${theme.fg("text", line.replaceAll("\t", "    "))}`, width)));
		if (shown.length < code.length) {
			out.push(
				theme.bg(
					"surface",
					fit(`  ${theme.fg("dim", `… ${code.length - shown.length} more lines · enter expands`)}`, width),
				),
			);
		}
		out.push(theme.bg("surface", fit("", width)));
	}
	out.push("");
	if (live) {
		out.push(`  ${theme.fg("dim", "Running in the trial's Python kernel · output shows here when the cell ends.")}`);
		return out;
	}
	out.push(...useRows(theme, uses, width - 4));
	for (const action of cell.actions) out.push(...actionRows(theme, trial, action));
	if (uses.length || cell.actions.length) out.push("");
	const stdout = cell.stdout.replace(/\s+$/, "");
	if (stdout) {
		const lines = stdout.split("\n").flatMap((line) => wrap(line, width - 2));
		const shown = expanded ? lines : lines.slice(0, OUTPUT_LINES);
		out.push(`  ${theme.fg("dim", "stdout")}`);
		for (const line of shown) out.push(`  ${theme.fg("text", line)}`);
		if (shown.length < lines.length) out.push(`  ${theme.fg("dim", `… ${lines.length - shown.length} more lines`)}`);
	}
	if (cell.error) {
		out.push(`  ${theme.fg("error", "error")}`);
		for (const line of wrap(cell.error, width - 2).slice(0, expanded ? undefined : OUTPUT_LINES))
			out.push(`  ${theme.fg("error", line)}`);
	}
	return out;
}

function stepRows(
	theme: Theme,
	trial: Trial,
	step: Step,
	width: number,
	expanded: boolean,
	running: RunningCell | undefined,
): string[] {
	switch (step.kind) {
		case "think":
		case "say": {
			const lines = wrap(plain(step.text).trim(), width - 2);
			const shown = expanded ? lines : lines.slice(0, 6);
			const style = (line: string) =>
				step.kind === "think" ? theme.italic(theme.fg("muted", line)) : theme.fg("text", line);
			return shown.map((line, index) => (index === 0 ? theme.fg("accent", "◇ ") : "  ") + style(line));
		}
		case "cell": {
			const cell = trial.cells.find((each) => each.cell === step.cell);
			return cell ? cellRows(theme, trial, cell, width, expanded, running) : [];
		}
		case "verifier":
			return [
				theme.fg(
					step.passed ? "ok" : "error",
					`${step.passed ? "✓ " : "✗ "}verifier reward ${step.reward.toFixed(2)}`,
				),
				`  ${theme.fg("dim", "The task's own checker scored the final state.")}`,
			];
	}
}

/**
 * The selected step in Pi's transcript grammar: a glyph row per event and a dim ⎿ row for its ids.
 * The previous thought stays above a cell so the reason for the code is visible.
 */
export function transcript(
	theme: Theme,
	trial: Trial,
	selected: number,
	expanded: boolean,
	scroll: number,
	width: number,
	height: number,
	running?: RunningCell,
): { rows: string[]; maxScroll: number } {
	if (trial.outcome.status === "ERROR" && !trial.steps.length) {
		const raw = trial.outcome.rawReward;
		return {
			rows: [
				theme.fg("error", trial.outcome.reason ?? "Trial error"),
				...wrap("Excluded from the success rate. See harness-result.json or the Harbor result.json.", width),
				...(raw === null ? [] : [theme.fg("dim", `Raw verifier reward ${raw}`)]),
			],
			maxScroll: 0,
		};
	}
	if (!trial.steps.length)
		return { rows: [theme.fg("dim", "Nothing to show: this trial recorded no steps.")], maxScroll: 0 };
	const first =
		selected > 0 && trial.steps[selected - 1]?.kind === "think" && trial.steps[selected]?.kind === "cell"
			? selected - 1
			: selected;
	const room = Math.max(1, height - 2);
	const lines: string[] = [];
	for (let index = first; index < trial.steps.length && lines.length <= room + scroll; index++) {
		if (index > first) lines.push("");
		lines.push(...stepRows(theme, trial, trial.steps[index]!, width, expanded && index === selected, running));
	}
	const offset = Math.max(0, Math.min(scroll, lines.length - room));
	const body = lines.slice(offset, offset + room);
	while (body.length < room) body.push("");
	const earlier = first > 0 ? `↑ ${first}${first === 1 ? " earlier step" : " earlier steps"}` : "";
	const below = offset > 0 ? `scrolled ${offset} lines` : "";
	return {
		rows: [...body, "", spread(theme.fg("dim", earlier), theme.fg("dim", below), width)],
		maxScroll: lines.length > offset + room ? offset + 1 : offset,
	};
}
