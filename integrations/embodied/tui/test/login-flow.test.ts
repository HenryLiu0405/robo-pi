import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { RoboApp } from "../app.ts";
import { listModels, testModel, trialLogin } from "../data/model-setup.ts";
import { initialForm } from "../data/newrun.ts";
import { checkEnvironment, runEnvironment } from "../data/setup.ts";
import { createKeybindings } from "../keybindings.ts";
import { openScreen, REPOSITORY_ROOT } from "../launch.ts";
import { createTheme } from "../theme/palette.ts";
import { FIXTURES } from "./helpers.ts";

function isolated(t: TestContext) {
	const home = mkdtempSync(join(tmpdir(), "subscription "));
	const dir = join(home, ".pi/agent");
	mkdirSync(dir, { recursive: true });
	const previous = { HOME: process.env.HOME, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };
	process.env.HOME = home;
	delete process.env.PI_CODING_AGENT_DIR;
	t.after(() => {
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		rmSync(home, { recursive: true, force: true });
	});
	const credential = {
		type: "oauth",
		expires: Date.now() + 3600000,
		clientId: "fixture",
		access: "fixture-access-only",
		refresh: "fixture-refresh-only",
	};
	const auth = join(dir, "auth.json");
	writeFileSync(auth, JSON.stringify({ openai: credential }), { mode: 0o600 });
	const cli = (...args: string[]) =>
		spawnSync(join(REPOSITORY_ROOT, "bin/robo-pi"), ["login", ...args], {
			cwd: home,
			env: { HOME: home, PATH: process.env.PATH },
			encoding: "utf8",
			timeout: 8000,
		});
	return { home, auth, credential, cli };
}

test("login reuses Pi without a browser, saves one profile, and never exposes a token", async (t) => {
	const { home, auth, cli } = isolated(t);
	const before = readFileSync(auth);
	for (const args of [["--model", "sample-model"], ["--use-pi"]]) {
		const output = cli(...args);
		assert.equal(output.status, 0, output.stderr);
		assert.match(output.stdout, /Using Pi's ChatGPT login.*sample-model/);
		assert.doesNotMatch(output.stdout + output.stderr, /fixture-/);
	}
	assert.deepEqual(readFileSync(auth), before);
	assert.ok(!existsSync(join(home, ".robo-pi/auth.json")));
	const file = join(home, ".robo-pi/models.json");
	const data = JSON.parse(readFileSync(file, "utf8"));
	assert.doesNotMatch(
		JSON.stringify(data) + readFileSync(join(home, ".robo-pi/model-credentials.json"), "utf8"),
		/fixture-/,
	);
	assert.equal(listModels().filter((m) => m.login).length, 1);
	const profile = data["pi-chatgpt"];
	profile.url = "https://unrelated.invalid";
	writeFileSync(file, JSON.stringify(data));
	await assert.rejects(trialLogin("pi-chatgpt", profile.key_env, profile.model), /profile changed/);
	writeFileSync(auth, "{}");
	assert.notEqual(cli("--use-pi").status, 0);
});

test("Models selects a Pi subscription and only hands its reference to an authorized live run", async (t) => {
	const { home, credential } = isolated(t);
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
		rows: () => 38,
		requestRender: () => {},
		exit: () => {},
	});
	t.after(() => app.dispose());
	app.handleInput("m");
	for (let i = 0; i < 16; i++) {
		const route = app.state.route;
		assert.ok(route.screen === "setup");
		if (route.state.selected === "reuse") break;
		app.handleInput("\x1b[B");
	}
	app.handleInput("\r");
	const workspace = app.state.workspace!;
	assert.equal(workspace.selection.profile, "pi-chatgpt");
	const key = "ROBO_PI_LOGIN_OPENAI_TOKEN";
	assert.equal(checkEnvironment(workspace)[key], "configured");
	const form = initialForm(workspace);
	const live = runEnvironment(workspace, form, false);
	assert.equal(live.env[key], "pi-chatgpt");
	assert.equal(runEnvironment(workspace, form, true).env[key], undefined);
	assert.equal(runEnvironment(workspace, { ...form, profiles: "unrelated.json" }, false).env[key], undefined);
	assert.equal(runEnvironment(workspace, { ...form, kind: "local" }, false).env[key], undefined);
	assert.doesNotMatch(JSON.stringify([live, app.state]) + app.render(105).join(""), /fixture-(access|refresh)-only/);
	const draft = listModels().find((m) => m.login)!;
	const fetch = t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init: RequestInit = {}) => {
		assert.equal(String(url), "https://api.openai.com/v1/responses");
		assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${credential.access}`);
		assert.equal(init.redirect, "error");
		assert.ok(!("max_output_tokens" in JSON.parse(String(init.body))));
		return new Response('data: {"type":"response.completed"}\n\n');
	});
	assert.match(await testModel(draft), /Connected/);
	await assert.rejects(testModel({ ...draft, url: "https://other.invalid" }), /endpoint/);
	assert.equal(fetch.mock.callCount(), 1);
});
