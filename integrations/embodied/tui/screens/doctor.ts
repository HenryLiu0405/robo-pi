import { footer, header, type KeyHint } from "../components/chrome.ts";
import { label, panel, selectRow } from "../components/panel.ts";
import { columns, fit, frameRows, spread, wrap } from "../components/text.ts";
import type { CheckStatus, DoctorCheck, DoctorGroup, DoctorReport } from "../data/doctor.ts";
import type { Theme } from "../theme/palette.ts";
import type { ScreenContext, ScreenFrame } from "./replay.ts";

export interface DoctorState {
	/** Index into the checks of every group, in order. */
	selected: number;
	/** True while the checks run again. */
	checking: boolean;
	error: string | null;
}

/** Start on the first blocker for recorded or live runs, since that is what a newcomer has to fix next. */
export function initialDoctorState(report: DoctorReport | null): DoctorState {
	const checks = report ? allChecks(report) : [];
	const blocker = checks.findIndex(
		({ group, check }) => (group.id === "recorded" || group.id === "live") && check.status === "fail",
	);
	return { selected: Math.max(0, blocker), checking: false, error: null };
}

export function allChecks(report: DoctorReport): { group: DoctorGroup; check: DoctorCheck }[] {
	return report.groups.flatMap((group) => group.checks.map((check) => ({ group, check })));
}

const REPLAY_COMMAND = "npm run robo -- replay integrations/embodied/tui/fixtures/trials/c3_3a-retrieve-meat";

const MARKS: Record<CheckStatus, [string, "ok" | "error" | "skill" | "dim"]> = {
	ok: ["✓", "ok"],
	fail: ["✗", "error"],
	warn: ["!", "skill"],
	skip: ["○", "dim"],
};

function groupStatus(theme: Theme, group: DoctorGroup): string {
	const { checks } = group;
	if (group.id === "profiles") {
		const ready = checks.filter((check) => check.status === "ok").length;
		return theme.fg(ready ? "ok" : "skill", `${ready} of ${checks.length} ready`);
	}
	if (group.id === "optional" || group.id === "terminal") return "";
	const failed = checks.filter((check) => check.status === "fail").length;
	return failed ? theme.fg("error", failed + (failed === 1 ? " blocker" : " blockers")) : theme.fg("ok", "ready");
}

function checkRow(theme: Theme, check: DoctorCheck, labelWidth: number): string {
	const [mark, token] = MARKS[check.status];
	const detail =
		check.status === "fail"
			? theme.fg("error", check.detail)
			: check.status === "warn"
				? theme.fg("skill", check.detail)
				: theme.fg("dim", check.detail);
	return ` ${theme.fg(token, mark)} ${theme.fg("text", fit(check.label, labelWidth))}${detail}`;
}

function checksPane(theme: Theme, report: DoctorReport, selected: number, width: number, height: number): string[] {
	const labelWidth = Math.max(16, Math.min(28, Math.floor(width * 0.34)));
	const rows: { text: string; index: number | null }[] = [];
	let index = 0;
	report.groups.forEach((group, groupIndex) => {
		if (groupIndex > 0) rows.push({ text: "", index: null });
		const title =
			theme.bold(theme.fg("muted", group.title.toUpperCase())) +
			(group.subtitle ? `  ${theme.fg("dim", group.subtitle)}` : "");
		rows.push({ text: spread(title, groupStatus(theme, group), width - 1), index: null });
		for (const check of group.checks) {
			rows.push({ text: checkRow(theme, check, labelWidth), index });
			index++;
		}
	});
	const at = Math.max(
		0,
		rows.findIndex((row) => row.index === selected),
	);
	const start = Math.max(0, Math.min(at - Math.floor(height / 2), rows.length - height));
	return rows.slice(start, start + height).map((row) => selectRow(theme, row.text, width, row.index === selected));
}

function commandRows(theme: Theme, commands: readonly string[], width: number): string[] {
	return commands.map((command) =>
		theme.bg("surface", fit(`  ${theme.fg("dim", "$ ")}${theme.fg("text", command)}`, width)),
	);
}

function nextStepPane(theme: Theme, report: DoctorReport, selected: number, width: number): string[] {
	const checks = allChecks(report);
	const blockers = checks.filter(
		({ group, check }) => (group.id === "recorded" || group.id === "live") && check.status === "fail",
	);
	const rows: string[] = [];
	if (report.summary.recorded_ready) {
		rows.push(theme.fg("ok", "You can start now"), theme.fg("muted", "Everything for recorded runs passed."), "");
		rows.push(`  ${theme.fg("dim", "1  ")}${theme.fg("text", "Replay a recorded EFE trial")}`);
		rows.push(...wrap(theme.fg("dim", REPLAY_COMMAND), width - 5).map((row) => `     ${row}`));
		rows.push(`  ${theme.fg("dim", "2  ")}${theme.fg("text", "Run demo_rl on a recording")}`);
		rows.push(`     ${theme.fg("dim", "see Quickstart A in README.md")}`);
	} else {
		rows.push(
			theme.fg("error", "Recorded runs are blocked"),
			theme.fg("muted", "Fix the recorded checks first; they need no simulator."),
		);
	}
	rows.push("", theme.fg("faint", "─".repeat(width)), "");
	const current = checks[selected];
	if (current) {
		const { group, check } = current;
		const blockerIndex = blockers.findIndex((each) => each.check === check);
		const token =
			check.status === "fail" ? "error" : check.status === "warn" ? "skill" : check.status === "ok" ? "ok" : "muted";
		const position =
			blockerIndex >= 0
				? theme.fg("dim", `  blocker ${blockerIndex + 1} of ${blockers.length}`)
				: theme.fg(
						"dim",
						`  ${check.status === "ok" ? "passed" : check.status === "skip" ? "not checked" : "warning"}`,
					);
		rows.push(theme.fg(token, check.label) + position);
		rows.push(...wrap(theme.fg("muted", check.cause ?? check.detail), width));
		if (check.fix?.length) rows.push("", ...commandRows(theme, check.fix, width));
		if (check.note) rows.push("", ...wrap(theme.fg("dim", check.note), width));
		rows.push("", ...wrap(`${label(theme, "Unlocks")}  ${theme.fg("dim", group.unlocks)}`, width));
	}
	const rest = blockers.filter((each) => each !== current).map((each) => each.check.label);
	if (rest.length) {
		rows.push("", theme.fg("faint", "─".repeat(width)));
		rows.push(
			...wrap(theme.fg("dim", (blockers.includes(current!) ? "Then: " : "Blockers: ") + rest.join(" → ")), width),
		);
	}
	return rows;
}

function hints(): KeyHint[] {
	return [
		{ keys: ["robo.up", "robo.down"], action: "move" },
		{ keys: "robo.recheck", action: "re-check" },
		{ keys: "robo.glossary", action: "glossary" },
		{ keys: "robo.keys", action: "keys" },
		{ keys: "robo.back", action: "quit" },
	];
}

/** Doctor: checks grouped by what they unlock, and a Next step pane for the selected check. */
export function renderDoctor(report: DoctorReport | null, state: DoctorState, context: ScreenContext): ScreenFrame {
	const { theme, keys, width, height } = context;
	const paneHeight = Math.max(8, height - 4);
	const right = Math.max(34, Math.min(64, Math.round(width * 0.36)));
	const left = width - right - 1;
	const host = report ? theme.fg("dim", `${report.host.name} · ${report.host.os} · ${report.host.arch}`) : "";
	const lines = [header(theme, ["doctor"], host, width), ""];
	if (!report) {
		const message = state.error
			? [theme.fg("error", "The checks could not run."), "", ...wrap(theme.fg("muted", state.error), width - 8)]
			: [theme.fg("skill", "⠋ checking this machine…"), theme.fg("dim", "python -m pi_embodied doctor --json")];
		lines.push(...panel(theme, message, { title: "Checks", width, height: paneHeight, focus: true }));
	} else {
		const count = allChecks(report).length;
		const meta = state.checking
			? theme.fg("skill", "⠋ re-checking")
			: theme.fg("dim", `${count} checks · ${report.elapsed_seconds.toFixed(1)} s`);
		lines.push(
			...columns(
				[
					panel(theme, checksPane(theme, report, state.selected, left - 4, paneHeight - 2), {
						title: "Checks",
						width: left,
						height: paneHeight,
						focus: true,
						meta,
					}),
					panel(theme, nextStepPane(theme, report, state.selected, right - 4), {
						title: "Next step",
						width: right,
						height: paneHeight,
					}),
				],
				[left, right],
			),
		);
	}
	const body = frameRows(lines, width, height - 1);
	body.push(
		footer(theme, keys, hints(), theme.fg("dim", "also: ") + theme.fg("text", "python -m pi_embodied doctor"), width),
	);
	return { lines: body, images: [] };
}
