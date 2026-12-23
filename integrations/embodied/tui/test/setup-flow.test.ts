import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RoboApp } from "../app.ts";
import { newModel, saveModel } from "../data/model-setup.ts";
import { formPath, workspaceProbe } from "../data/newrun.ts";
import { checkEnvironment, runEnvironment } from "../data/setup.ts";
import { createKeybindings } from "../keybindings.ts";
import { openScreen } from "../launch.ts";
import { createTheme } from "../theme/palette.ts";
import { FIXTURES } from "./helpers.ts";

const enter = "\r";
const down = "\x1b[B";
const right = "\x1b[C";
const clear = "\x15";
const task = "metaworldplus-reach-i00-standard";

/** Only inventory and diagnostics are fixtures. All input goes through the interactive app. */
async function openHome(home: string) {
	const opened = await openScreen(
		{
			command: "home",
			dev: false,
			target: undefined,
			step: undefined,
			inventory: join(FIXTURES, "inventory/default.json"),
			doctorReport: join(FIXTURES, "doctor/macbook-pro.json"),
		},
		{ images: null, trueColor: true, hyperlinks: true },
		"text",
		home,
	);
	const app = new RoboApp({
		...opened,
		keys: createKeybindings(),
		theme: createTheme("dark", "truecolor"),
		images: "text",
		rows: () => 44,
		requestRender: () => {},
		exit: () => {},
	});
	const press = (...events: string[]) => {
		for (const event of events) app.handleInput(event);
	};
	const setup = () => {
		const route = app.state.route;
		assert.ok(route.screen === "setup");
		return route.state;
	};
	const run = () => {
		const route = app.state.route;
		assert.ok(route.screen === "newrun");
		return route.state;
	};
	return { app, press, setup, run };
}

test("Home saves a private model, reloads its environment and selects an EFE task without exposing keys", async (t) => {
	const names = ["HOME", "EFE_ROOT", "ROBO_PI_ENGINE", "ROBO_PI_AGENT_IMAGE", "RUN_ROOT", "ROBO_PI_RUNS"];
	const original = names.map((name) => [name, process.env[name]] as const);
	const home = mkdtempSync(join(tmpdir(), "robo-pi setup "));
	for (const name of names) delete process.env[name];
	process.env.HOME = home;
	t.after(() => {
		for (const [name, value] of original) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		rmSync(home, { recursive: true, force: true });
	});
	assert.equal(homedir(), home);
	const dir = join(home, ".robo-pi");
	const secret = "test-only-selected-secret";
	const unrelated = "test-only-other-secret";
	saveModel({ ...newModel(), name: "other", model: "other-vlm", url: "https://other.invalid/v1", key: unrelated });
	const first = await openHome(home);
	try {
		first.press("m");
		assert.equal(first.setup().page, "models");
		first.press(right, down, down);
		for (const [field, value] of [
			["name", "lab"],
			["model", "robot-vlm"],
			["url", "https://lab.invalid/v1"],
		]) {
			assert.equal(first.setup().selected, field);
			first.press(enter, clear, value, enter, down);
		}
		assert.equal(first.setup().selected, "key");
		first.press(enter, `\x1b[200~${secret}\x1b[201~`);
		for (const width of [80, 140]) assert.ok(!first.app.render(width).join("").includes(secret));
		first.press(enter, down, down, down);
		assert.equal(first.setup().selected, "save");
		first.press(enter);
		assert.equal(first.app.state.workspace?.selection.profile, "lab");
		assert.ok(!JSON.stringify(first.app.state).includes(secret));
		assert.ok(!readFileSync(join(dir, "models.json"), "utf8").includes(secret));
		assert.equal(statSync(join(dir, "model-credentials.json")).mode & 0o777, 0o600);
		first.press(enter);
		assert.equal(first.setup().page, "environments");
	} finally {
		first.app.dispose();
	}

	const root = join(home, "efe");
	const path = join(root, "tasks", "metaworldplus", task);
	mkdirSync(join(path, "environment"), { recursive: true });
	for (const file of [
		"task.toml",
		"instruction.md",
		"DIGEST",
		"environment/Dockerfile",
		"environment/docker-compose.yaml",
	]) {
		writeFileSync(join(path, file), "");
	}
	const image = join(home, "agent-image.json");
	writeFileSync(image, "{}");
	writeFileSync(
		join(dir, "environment.json"),
		JSON.stringify({
			EFE_ROOT: root,
			ROBO_PI_ENGINE: "podman",
			ROBO_PI_AGENT_IMAGE: image,
		}),
	);
	const { app, press, setup, run } = await openHome(home);
	t.after(() => app.dispose());
	press("m");
	assert.equal(setup().draft.name, "lab");
	assert.equal(setup().draft.saved, true);
	assert.equal(setup().draft.key, "");
	press("\x1b", "e");
	assert.equal(setup().page, "environments");
	assert.equal(setup().config.efeRoot, root);
	press(down, down);
	assert.equal(setup().selected, "run");
	press(enter);
	assert.equal(run().picker?.tasks.length, 1);
	press(task, enter);
	assert.equal(run().run, null);
	const { form } = run();
	const workspace = app.state.workspace;
	assert.ok(workspace);
	assert.equal(form.profile, "lab");
	assert.equal(form.environment, "podman");
	assert.equal(formPath(form.agentImage, home, workspaceProbe(workspace)), image);
	assert.deepEqual(form.tasks, [task]);
	assert.ok(!JSON.stringify(app.state).includes(secret));
	assert.ok(!app.render(140).join("").includes(secret));

	const live = runEnvironment(workspace, form, false);
	assert.deepEqual(live.redact, [secret]);
	assert.ok(Object.values(live.env).includes(secret));
	assert.ok(!Object.values(live.env).includes(unrelated));
	assert.ok(!Object.values(checkEnvironment(workspace)).includes(secret));
	for (const other of [
		runEnvironment(workspace, form, true),
		runEnvironment(workspace, { ...form, profiles: "external.json" }, false),
		runEnvironment(workspace, { ...form, kind: "local" }, false),
		runEnvironment(workspace, { ...form, trialKind: "regression" }, false),
	]) {
		assert.deepEqual(other.redact, []);
		assert.ok(!Object.values(other.env).includes(secret));
		assert.ok(!Object.values(other.env).includes(unrelated));
	}
});
