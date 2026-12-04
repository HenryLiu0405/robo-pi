import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { type AppModel, renderApp, update, watchModel } from "../app.ts";
import { locateLive, TrialWatcher } from "../data/live.ts";
import { createKeybindings } from "../keybindings.ts";
import { createTheme } from "../theme/palette.ts";
import { playFixture, visible } from "./helpers.ts";

const keys = createKeybindings();
const press = (model: AppModel, key: string) => update(model, key, keys).model;
const watchState = (model: AppModel) => {
	assert.equal(model.route.screen, "watch");
	return model.route.screen === "watch" ? model.route : undefined;
};

describe("live trial from the fixture player", () => {
	const played = playFixture();
	after(() => played.dispose());

	it("starts with an empty trial that is not finished", () => {
		const view = played.until(0);
		assert.ok(view.trial);
		assert.equal(view.trial.steps.length, 0);
		assert.equal(view.finished, false);
		assert.equal(view.running, null);
	});

	it("shows a started cell as running until repl-cells.jsonl records it", () => {
		const view = played.until(3);
		const last = view.trial?.steps.at(-1);
		assert.equal(last?.kind, "cell");
		assert.equal(view.running?.cell, last?.kind === "cell" ? last.cell : undefined);
		assert.equal(view.trial?.cells.find((cell) => cell.cell === view.running?.cell)?.status, "running");
		assert.ok(view.running?.since);
		let next = view;
		while (next.running?.cell === view.running?.cell) {
			played.player.step();
			next = played.watcher.refresh() ?? next;
		}
		assert.notEqual(next.trial?.cells.find((cell) => cell.cell === view.running?.cell)?.status, "running");
	});

	it("follows the newest step until a key moves off it, and f follows again", () => {
		let model = watchModel(played.until(10), null, played.player.clock());
		const route = () => watchState(model)!;
		const newest = () => (route().view?.trial?.steps.length ?? 0) - 1;
		assert.equal(route().state.step, newest());
		model = press(model, "k");
		assert.equal(route().state.follow, false);
		const held = route().state.step;
		assert.ok(held < newest());
		const view = played.until(20);
		model = { ...model, route: { ...route(), view } };
		assert.equal(route().state.step, held, "a paused view keeps its step when steps arrive");
		model = press(model, "f");
		assert.equal(route().state.follow, true);
		assert.equal(route().state.step, newest());
	});

	it("reads budgets from the fields the fixture has and leaves the rest unknown", () => {
		const { budgets, trial } = played.until(Number.POSITIVE_INFINITY);
		assert.deepEqual(budgets.controlSteps, { used: 916, limit: null });
		assert.deepEqual(budgets.images, { used: null, limit: 20 }, "image_limit from repl-cells; no images_sent");
		assert.equal(budgets.inputTokens.limit, null, "no model profile in the fixture");
		assert.equal(budgets.inputTokens.used, 98930);
		assert.ok(Math.abs((budgets.wallClock.limit ?? 0) - 3600) < 0.1, "time_s + time_left_s from a receipt");
		assert.equal(budgets.wallClock.startedAt, trial?.startedAt);
		assert.deepEqual(budgets.resets, { left: null, total: null });
	});

	it("finishes with the verifier score and opens in replay", () => {
		const view = played.until(Number.POSITIVE_INFINITY);
		assert.equal(played.player.done, true);
		assert.equal(view.finished, true);
		assert.equal(view.trial?.reward, 1);
		assert.equal(view.trial?.termination, "agent_settled");
		assert.equal(view.running, null);
		assert.equal(view.trial?.steps.at(-1)?.kind, "verifier");
		const model = watchModel(view, null, played.player.clock());
		const opened = update(model, "o", keys);
		assert.equal(opened.effect, "render");
		assert.equal(opened.model.route.screen, "replay");
	});

	it("stops watching on esc and ctrl+c without touching the trial", () => {
		const model = watchModel(played.until(Number.POSITIVE_INFINITY), null, 0);
		assert.equal(update(model, "\x1b", keys).effect, "exit");
		assert.equal(update(model, "\x03", keys).effect, "exit");
	});
});

describe("live trial files", () => {
	const root = mkdtempSync(join(tmpdir(), "robo-pi-live-"));
	after(() => rmSync(root, { recursive: true, force: true }));

	it("waits for a Harbor trial to appear under a job directory", () => {
		const job = join(root, "job");
		mkdirSync(job);
		const watcher = new TrialWatcher(job);
		const waiting = watcher.refresh();
		assert.equal(waiting?.trial, null);
		const evidence = join(job, "jobs", "task", "task__abc", "agent", "pi-embodied");
		mkdirSync(join(evidence, "resources"), { recursive: true });
		assert.equal(locateLive(job)?.evidence, evidence);
		const view = watcher.refresh();
		assert.equal(view?.trial?.name, "task__abc");
	});

	it("reads a JSONL row only once its line is complete, even when a character is split", () => {
		const evidence = join(root, "local");
		mkdirSync(join(evidence, "resources"), { recursive: true });
		const file = join(evidence, "model-requests.jsonl");
		writeFileSync(file, "");
		const watcher = new TrialWatcher(evidence);
		watcher.refresh();
		const row = Buffer.from(
			`${JSON.stringify({ model: "gemini-4-argon", usage: { input_tokens: 1200 }, note: "ü" })}\n`,
		);
		const cut = row.indexOf(Buffer.from("ü")) + 1;
		appendFileSync(file, row.subarray(0, cut));
		assert.equal(watcher.refresh()?.budgets.inputTokens.used ?? null, null);
		appendFileSync(file, row.subarray(cut));
		const view = watcher.refresh();
		assert.equal(view?.budgets.inputTokens.used, 1200);
		assert.equal(view?.trial?.model, "gemini-4-argon");
		assert.equal(watcher.refresh(), undefined, "nothing new");
	});

	it("takes limits from a Harbor config.json and the observation spec", () => {
		const trial = join(root, "harbor");
		const evidence = join(trial, "agent", "pi-embodied");
		mkdirSync(join(evidence, "resources"), { recursive: true });
		const profile = { model: "gemini-4-argon", max_images: 20, max_input_tokens: 110000 };
		writeFileSync(
			join(trial, "config.json"),
			JSON.stringify({
				agent: { kwargs: { profile, cutoff_seconds: 3600, manifest: { trial_kind: "evaluation" } } },
			}),
		);
		const spec = { max_control_steps: 4000, budget: { reset: 2, wall_clock_s: 3600 } };
		writeFileSync(
			join(evidence, "resources", "observations.jsonl"),
			`${JSON.stringify({ id: "observation:1", spec })}\n`,
		);
		writeFileSync(
			join(evidence, "resources", "receipts.jsonl"),
			`${JSON.stringify({ request_id: "r1", operation: "/reset", status: "completed", feedback: { control_steps: 412 } })}\n`,
		);
		writeFileSync(
			join(evidence, "model-requests.jsonl"),
			`${JSON.stringify({ images_sent: 9, usage: { promptTokenCount: 21000 } })}\n`,
		);
		const view = new TrialWatcher(trial).refresh();
		assert.equal(view?.trialKind, "evaluation");
		assert.deepEqual(view?.budgets.controlSteps, { used: 412, limit: 4000 });
		assert.deepEqual(view?.budgets.images, { used: 9, limit: 20 });
		assert.deepEqual(view?.budgets.inputTokens, { used: 21000, limit: 110000 });
		assert.equal(view?.budgets.wallClock.limit, 3600);
		assert.deepEqual(view?.budgets.resets, { left: 1, total: 2 });
	});

	it("says what is wrong when the directory does not exist", () => {
		const model = watchModel(null, "Not a directory: nowhere", 0);
		const frame = renderApp(model, { theme: createTheme("dark"), keys, width: 120, height: 36, images: "text" });
		assert.ok(frame.lines.some((line) => visible(line).includes("This trial cannot be watched.")));
	});
});
