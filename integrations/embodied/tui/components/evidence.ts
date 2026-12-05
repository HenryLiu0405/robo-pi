import { controlSteps, receiptWord, type StepEvidence } from "../data/evidence.ts";
import type { Frame, Trial } from "../data/trial.ts";
import type { Theme } from "../theme/palette.ts";
import { camera, type ImageMode, type ImagePlacement } from "./camera.ts";
import { label } from "./panel.ts";
import { fit, formatNumber, formatVector, shortId, spread, wrap } from "./text.ts";

export interface EvidenceBlock {
	rows: string[];
	/** Placement relative to the block's top-left corner, when the camera is drawn as a real image. */
	image?: ImagePlacement;
	/** How far the rows below the camera can scroll. */
	maxScroll: number;
}

const LABEL_WIDTH = 15;

function field(theme: Theme, name: string, value: string): string {
	return `  ${theme.fg("dim", fit(name, LABEL_WIDTH))}${value}`;
}

function distance(a: readonly number[], b: readonly number[]): number {
	return Math.hypot(...a.map((value, index) => value - (b[index] ?? 0)));
}

function residualText(theme: Theme, residual: Record<string, unknown> | null, width: number): string {
	if (!residual) return theme.fg("dim", "not recorded");
	const arms = residual.arms;
	if (residual.status === "measured" && typeof arms === "object" && arms !== null) {
		const norms = Object.values(arms).map((arm) => (arm as Record<string, unknown>).norm_m);
		const worst = Math.max(...norms.filter((norm): norm is number => typeof norm === "number"));
		if (Number.isFinite(worst)) {
			const value = `${formatNumber(worst, 3)} m`;
			return theme.fg("text", value) + (width >= 30 ? theme.fg("dim", "  target − measured") : "");
		}
	}
	const reason = typeof residual.reason === "string" ? ` · ${residual.reason.replaceAll("_", " ")}` : "";
	return theme.fg("dim", fit(`not measured${reason}`, width).trimEnd());
}

function receiptRows(theme: Theme, trial: Trial, evidence: StepEvidence, width: number): string[] {
	const { action, receipt } = evidence;
	const rows = [
		`${label(theme, "Receipt")}  ${receipt ? theme.fg("text", shortId(receipt.requestId)) : ""}`,
		`  ${theme.fg("dim", "what the simulator measured after the action")}`,
	];
	if (!action) {
		const empty =
			trial.kind === "local"
				? "A recorded cell moves nothing, so there is no receipt."
				: "No action yet. A receipt appears after robot.submit.";
		return [...rows, ...wrap(theme.fg("muted", empty), width - 2).map((row) => `  ${row}`)];
	}
	const word = receiptWord(receipt?.status ?? action.status);
	rows.push(field(theme, "status", theme.fg(word.token, word.text)));
	const first = action.submittedRows[0];
	const count = action.submittedRows.length > 1 ? theme.fg("dim", ` ×${action.submittedRows.length} rows`) : "";
	rows.push(
		field(
			theme,
			"action",
			theme.fg("action", action.actionType ?? action.operation) +
				(first ? theme.fg("text", ` [${formatVector(first, 2)}]`) : "") +
				count,
		),
	);
	const before = evidence.before?.tcp;
	const after = evidence.after?.tcp;
	if (before) rows.push(field(theme, "TCP before", theme.fg("text", formatVector(before))));
	if (after) rows.push(field(theme, "TCP after", theme.fg("text", formatVector(after))));
	if (before && after)
		rows.push(field(theme, "moved", theme.fg("ok", `${(distance(after, before) * 100).toFixed(1)} cm`)));
	rows.push(field(theme, "ee_residual", residualText(theme, action.eeResidual, width - LABEL_WIDTH - 2)));
	const steps = controlSteps(receipt?.feedback ?? action.feedback);
	if (steps) rows.push(field(theme, "control steps", theme.fg("text", `${steps[0]} → ${steps[1]}`)));
	if (receipt?.error) rows.push(...wrap(theme.fg("error", receipt.error), width - 4).map((row) => `    ${row}`));
	if (before || after) rows.push(`  ${theme.fg("dim", "TCP: tool center point, the gripper tip (x y z, m)")}`);
	return rows;
}

function chainRows(theme: Theme, evidence: StepEvidence, width: number): string[] {
	const { action, receipt, proposal } = evidence;
	if (!action) return [];
	const wide = width >= 44;
	const link = (glyph: string, token: "call" | "action" | "ok" | "dim", name: string, id: string, file: string) =>
		"  " +
		theme.fg(token, `${glyph} ${fit(name, 9)}`) +
		theme.fg("text", fit(id, 11)) +
		(wide ? theme.fg("dim", file) : "");
	const rows = [label(theme, "Evidence chain") + theme.fg("dim", "  call → proposal → request → receipt")];
	rows.push(
		proposal
			? link("⚙", "call", "call", shortId(proposal.callId), `${proposal.tool} · tool-calls.jsonl`)
			: `  ${theme.fg("dim", "⚙ no Tool proposed this action")}`,
	);
	if (action.proposalId) rows.push(link("⇢", "action", "proposal", shortId(action.proposalId), "proposal_id"));
	rows.push(link("⇢", "action", "request", shortId(action.requestId), "repl-cells.jsonl"));
	const word = receiptWord(receipt?.status ?? action.status);
	rows.push(
		link(word.token === "ok" ? "✓" : "○", word.token === "ok" ? "ok" : "dim", "receipt", word.text, "receipts.jsonl"),
	);
	return rows;
}

/**
 * Evidence for the selected step: the camera frame, the receipt for its last action, the chain that ties the
 * action to the Tool call that proposed it, and the Skill method read most recently.
 */
export function evidencePane(
	theme: Theme,
	trial: Trial,
	evidence: StepEvidence,
	cameraIndex: number,
	width: number,
	height: number,
	mode: ImageMode,
	scroll: number,
	lead: readonly string[] = [],
): EvidenceBlock {
	const frames: Frame[] = evidence.frames;
	const frame = frames.length ? frames[cameraIndex % frames.length]! : null;
	const steps = controlSteps(evidence.receipt?.feedback ?? evidence.action?.feedback ?? {});
	const where = frame
		? theme.fg("muted", frame.camera) +
			theme.fg("dim", steps ? ` · step ${steps[1]}` : frame.observation ? "" : " · recorded observation")
		: theme.fg("muted", "camera");
	const count = frames.length > 1 ? theme.fg("dim", `${(cameraIndex % frames.length) + 1}/${frames.length} cams`) : "";
	const cameraHeight = Math.max(4, Math.min(14, Math.floor(height * 0.36)));
	const empty =
		trial.kind === "local" ? "no camera in this recording" : "no frame yet · the first observe captures one";
	const block = camera(theme, frame, width, cameraHeight, mode, empty);
	const body = [
		...receiptRows(theme, trial, evidence, width),
		"",
		...chainRows(theme, evidence, width),
		...(evidence.action ? [""] : []),
		evidence.skill
			? label(theme, "Skill") +
				"  " +
				theme.fg("skill", `⌁ ${evidence.skill.name}`) +
				theme.fg("dim", ` · read in cell ${evidence.skill.cell}`)
			: `${label(theme, "Skill")}  ${theme.fg("dim", "no method read yet")}`,
	];
	const room = Math.max(0, height - cameraHeight - 1 - lead.length);
	const offset = Math.max(0, Math.min(scroll, body.length - room));
	const rows = [spread(where, count, width), ...block.rows, ...lead, ...body.slice(offset, offset + room)];
	return {
		rows,
		image: block.image ? { ...block.image, row: block.image.row + 1 } : undefined,
		maxScroll: Math.max(0, body.length - room),
	};
}
