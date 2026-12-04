import { movingActions, stepPositions } from "../data/evidence.ts";
import type { Trial } from "../data/trial.ts";
import type { Theme } from "../theme/palette.ts";
import { fit, formatClock, visibleWidth } from "./text.ts";

/**
 * One row: play state, a track with an orange tick for every step that moved the robot, the position, and the
 * clock. Progress is drawn in the accent up to the selected step.
 */
export function scrubber(theme: Theme, trial: Trial, selected: number, playing: boolean, width: number): string {
	const positions = stepPositions(trial);
	const at = positions[selected] ?? 0;
	const total = trial.durationSeconds ?? 0;
	const clock =
		total >= 1
			? theme.fg("text", formatClock(at * total)) + theme.fg("dim", ` / ${formatClock(total)}`)
			: theme.fg("text", `step ${selected + 1}`) + theme.fg("dim", ` / ${trial.steps.length}`);
	const right = `  ${clock}   ${theme.fg("action", "┃")}${theme.fg("dim", " action")}`;
	const left = ` ${theme.fg("text", playing ? "❚❚" : "▶ ")}  `;
	const track = Math.max(4, width - visibleWidth(left) - visibleWidth(right));
	const ticks = new Set<number>();
	trial.steps.forEach((step, index) => {
		if (step.kind !== "cell") return;
		const cell = trial.cells.find((each) => each.cell === step.cell);
		if (movingActions(cell).length) ticks.add(Math.round((positions[index] ?? 0) * (track - 1)));
	});
	const head = Math.round(at * (track - 1));
	let bar = "";
	for (let column = 0; column < track; column++) {
		if (column === head) bar += theme.fg("text", "●");
		else if (ticks.has(column)) bar += theme.fg("action", column < head ? "┃" : "╻");
		else bar += column < head ? theme.fg("accent", "━") : theme.fg("faint", "─");
	}
	return fit(left + bar + right, width);
}
