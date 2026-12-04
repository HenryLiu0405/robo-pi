import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { controlSteps, evidenceFor, movingActions, plain, toolUses } from "../data/evidence.ts";
import { loadTrial } from "../data/trial.ts";
import { FIXTURES } from "./helpers.ts";

const trialPath = (name: string) => join(FIXTURES, "trials", name);

describe("trial loader on the real c3_3a extract", () => {
	const trial = loadTrial(trialPath("c3_3a-retrieve-meat"));

	it("reads the harness result, session and verifier", () => {
		assert.equal(trial.kind, "trial");
		assert.equal(trial.synthetic, false);
		assert.equal(trial.model, "gemini-4-argon");
		assert.equal(trial.reward, 1);
		assert.equal(trial.cells.length, 66);
		assert.ok(trial.steps.some((step) => step.kind === "think"));
		assert.deepEqual(trial.steps.at(-1), { kind: "verifier", reward: 1, passed: true, at: trial.steps.at(-1)?.at });
		assert.deepEqual(trial.missing, []);
	});

	it("takes actions from repl-cells.jsonl when the trial has no repl-actions.jsonl", () => {
		const actions = trial.cells.flatMap(movingActions);
		assert.equal(actions.length, 15);
		assert.ok(actions.every((action) => action.operation === "execute_joint_trajectory"));
		assert.ok(
			actions.every((action) => action.requestId && trial.receipts[action.requestId]?.status === "completed"),
		);
	});

	it("counts Tool use from cells because tool-calls.jsonl was not recorded", () => {
		assert.equal(trial.toolCallsRecorded, false);
		const cell = trial.cells.find((each) => each.cell === 28);
		const uses = toolUses(trial, cell);
		assert.deepEqual(
			uses.map((use) => use.tool),
			["read_proprioception"],
		);
		assert.equal(uses[0]?.calls.length, 0);
	});

	it("reads the gripper tip from eef_right_* in meta.proprio.layout", () => {
		const evidence = evidenceFor(trial, 48);
		assert.equal(evidence.cell?.cell, 28);
		assert.equal(evidence.after?.tcp?.length, 3);
		assert.ok(evidence.frames.length >= 1);
		assert.deepEqual(controlSteps(evidence.receipt?.feedback ?? {}), [0, 60]);
	});

	it("keeps the last receipt on the verifier step", () => {
		const evidence = evidenceFor(trial, trial.steps.length - 1);
		assert.equal(evidence.action?.operation, "execute_joint_trajectory");
		assert.deepEqual(controlSteps(evidence.receipt?.feedback ?? {}), [888, 916]);
	});
});

describe("trial loader on the real local trace", () => {
	const trial = loadTrial(trialPath("local-demo-rl"));

	it("reads one recorded cell without a session", () => {
		assert.equal(trial.kind, "local");
		assert.equal(trial.model, null);
		assert.equal(trial.reward, null);
		assert.equal(trial.cells.length, 1);
		assert.equal(trial.cells[0]?.code, null);
		assert.ok(trial.recordedFrame);
	});

	it("lists the recorded Tool call", () => {
		assert.equal(trial.toolCallsRecorded, true);
		assert.deepEqual(
			toolUses(trial, trial.cells[0]).map((use) => [use.tool, use.count]),
			[["demo_rl", 1]],
		);
	});
});

describe("trial loader on the synthetic proposal chain", () => {
	const trial = loadTrial(trialPath("synthetic-proposal-chain"));

	it("is labelled synthetic", () => {
		assert.equal(trial.synthetic, true);
	});

	it("links an action to the Tool call that proposed it", () => {
		const index = trial.steps.findIndex((step) => step.kind === "cell" && step.cell === 5);
		const evidence = evidenceFor(trial, index);
		assert.ok(evidence.proposal);
		assert.equal(evidence.proposal.callId, evidence.action?.proposalId);
		assert.equal(evidence.proposal.tool, "demo_wam");
		assert.equal(evidence.before?.tcp?.length, 3);
	});
});

describe("model text", () => {
	it("drops Markdown bold markers", () => {
		assert.equal(plain("**Analyzing the Scene**\n\nI see a fish."), "Analyzing the Scene\n\nI see a fish.");
	});
});
