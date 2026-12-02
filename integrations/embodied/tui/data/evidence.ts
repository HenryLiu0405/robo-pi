import type { Action, Cell, Frame, Observation, Receipt, Step, ToolCall, Trial } from "./trial.ts";

/** What the evidence pane shows for one step: the action, the call that proposed it, and what was measured. */
export interface StepEvidence {
	cell: Cell | undefined;
	action: Action | undefined;
	receipt: Receipt | undefined;
	/** The robot.call whose call_id the action submitted as its proposal_id. */
	proposal: ToolCall | undefined;
	before: Observation | undefined;
	after: Observation | undefined;
	frames: Frame[];
	/** Latest Skill method read at or before this step, with the cell that read it. */
	skill: { name: string; cell: number } | undefined;
}

export function cellOf(trial: Trial, step: Step | undefined): Cell | undefined {
	return step?.kind === "cell" ? trial.cells.find((cell) => cell.cell === step.cell) : undefined;
}

/** The step's cell, or for a thought or reply the last cell before it. */
export function contextCell(trial: Trial, index: number): Cell | undefined {
	for (let i = Math.min(index, trial.steps.length - 1); i >= 0; i--) {
		const cell = cellOf(trial, trial.steps[i]);
		if (cell) return cell;
	}
	return undefined;
}

export function movingActions(cell: Cell | undefined): Action[] {
	return (cell?.actions ?? []).filter((action) => action.effect !== "observe");
}

/** Robot calls to Tools, without the submit and observe shortcuts that appear as actions. */
export function toolCalls(cell: Cell | undefined): ToolCall[] {
	return (cell?.toolCalls ?? []).filter((call) => !call.requestId);
}

/** Plain words and a color for a receipt status, as the simulator reported it. */
export function receiptWord(status: string): { text: string; token: "ok" | "skill" | "error" | "dim" } {
	switch (status) {
		case "completed":
			return { text: "executed", token: "ok" };
		case "scheduled":
			return { text: "scheduled", token: "skill" };
		case "partial":
			return { text: "partly executed", token: "skill" };
		case "pending":
		case "in_flight":
			return { text: "waiting", token: "skill" };
		case "failed":
			return { text: "failed", token: "error" };
		case "not_started":
			return { text: "not started", token: "error" };
		case "unknown":
			return { text: "unknown", token: "skill" };
		default:
			return { text: status, token: "dim" };
	}
}

export function evidenceFor(trial: Trial, index: number): StepEvidence {
	const cell = contextCell(trial, index);
	const actions = movingActions(cell);
	const action = actions.at(-1);
	const receipt = action?.requestId ? trial.receipts[action.requestId] : undefined;
	const proposal = action?.proposalId
		? trial.cells.flatMap((each) => each.toolCalls).find((call) => call.callId === action.proposalId)
		: undefined;
	const after = trial.observations[receipt?.observation ?? action?.after ?? ""];
	const before = trial.observations[action?.before ?? ""];
	let frames = after?.frames ?? [];
	if (!frames.length) {
		// Carry the most recent frame forward: thoughts and calls without an action still show what the robot saw.
		const cells = new Set(trial.cells.filter((each) => !cell || each.cell <= cell.cell).map((each) => each.cell));
		const seen = trial.cells
			.filter((each) => cells.has(each.cell))
			.flatMap((each) => each.actions)
			.map((each) => trial.observations[each.after ?? trial.receipts[each.requestId ?? ""]?.observation ?? ""])
			.filter((observation) => observation?.frames.length);
		frames = seen.at(-1)?.frames ?? (trial.recordedFrame ? [trial.recordedFrame] : []);
	}
	let skill: StepEvidence["skill"];
	for (const each of trial.cells) {
		if (cell && each.cell > cell.cell) break;
		const name = each.methods.at(-1);
		if (name) skill = { name, cell: each.cell };
	}
	return { cell, action, receipt, proposal, before, after, frames, skill };
}

/** A few words that say what a cell did: its first comment, else its first line of code, else its output. */
export function cellSummary(cell: Cell): string {
	const lines = (cell.code ?? "").split("\n").map((line) => line.trim());
	const comment = lines.find((line) => line.startsWith("#"));
	if (comment) return comment.replace(/^#+\s*/, "");
	const first = lines.find(Boolean);
	if (first) return first;
	const tools = Object.keys(cell.tools);
	if (tools.length) return tools.join(", ");
	return cell.stdout.split("\n")[0] ?? "";
}

export function stepSummary(trial: Trial, step: Step): string {
	switch (step.kind) {
		case "think":
		case "say":
			return step.text.split(/(?<=[.!?])\s/)[0] ?? step.text;
		case "cell": {
			const cell = trial.cells.find((each) => each.cell === step.cell);
			return cell ? cellSummary(cell) : "";
		}
		case "verifier":
			return "reward " + step.reward.toFixed(1);
	}
}

/** Fraction of the trial at which each step happened, from timestamps when every step has one. */
export function stepPositions(trial: Trial): number[] {
	const count = trial.steps.length;
	const duration = trial.durationSeconds;
	const timed = duration && trial.steps.every((step) => step.at !== null);
	return trial.steps.map((step, index) =>
		timed ? Math.min(1, (step.at ?? 0) / duration) : count > 1 ? index / (count - 1) : 0,
	);
}

/** The control step range an action ran over, from its receipt feedback. */
export function controlSteps(feedback: Record<string, unknown>): [number, number] | undefined {
	const end = feedback.control_steps;
	const chunk = feedback.control_steps_chunk;
	if (typeof end !== "number") return undefined;
	return [typeof chunk === "number" ? end - chunk : end, end];
}
