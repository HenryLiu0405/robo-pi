import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth } from "../components/text.ts";
import { newModel } from "../data/model-setup.ts";
import { emptyWorkspace } from "../data/workspace.ts";
import { createKeybindings } from "../keybindings.ts";
import { renderSetup, type SetupState, updateSetup } from "../screens/setup.ts";
import { createTheme } from "../theme/palette.ts";

const keys = createKeybindings();
const enter = "\r";
const down = "\x1b[B";
const state: SetupState = {
	page: "models",
	models: [],
	index: -1,
	draft: newModel(),
	config: { engine: "docker", efeRoot: "", agentImage: "" },
	selected: "save",
	advanced: false,
	log: [],
};

function screen(view: SetupState, width = 80, height = 24) {
	const { lines } = renderSetup(emptyWorkspace(), view, {
		width,
		height,
		keys,
		images: "text",
		theme: createTheme("dark", "truecolor"),
	});
	assert.equal(lines.length, height);
	assert.ok(lines.every((line) => visibleWidth(line) === width));
	return stripVTControlCharacters(lines.join("\n"));
}

test("Models offers browser sign-in and Pi login after the existing Save action", () => {
	const view = screen(state);
	assert.match(view, /Sign in with ChatGPT/);
	assert.match(view, /Use existing Pi login/);
	const browser = updateSetup(state, down, keys)!.state;
	assert.equal(updateSetup(browser, enter, keys)?.action, "login");
	const reuse = updateSetup(browser, down, keys)!.state;
	assert.equal(updateSetup(reuse, enter, keys)?.action, "reuse");
});

test("A subscription keeps a fixed account while its model ID and limits remain editable", () => {
	const draft = {
		...state.draft,
		login: "openai-codex" as const,
		saved: true,
	};
	const view: SetupState = { ...state, draft, selected: "auth" };
	const text = screen(view);
	assert.match(text, /Pi · Connected/);
	assert.doesNotMatch(text, /API key|Base URL|Provider/);
	for (const key of [enter, "\x1b[C", "e"]) assert.deepEqual(updateSetup(view, key, keys)?.state, view);
	const next = updateSetup(view, down, keys)!.state;
	const model = updateSetup(next, down, keys)!.state;
	assert.equal(updateSetup(model, enter, keys)?.state.edit?.field, "model");
	const advanced = updateSetup(model, down, keys)!.state;
	assert.match(screen(updateSetup(advanced, enter, keys)!.state), /Context window/);
});

test("Browser sign-in shows a copyable URL on narrow screens and ignores typed callback content", () => {
	const url = `https://auth.openai.com/api/accounts/authorize?state=${"x".repeat(470)}`;
	const busy: SetupState = { ...state, busy: "login", loginUrl: url };
	const text = screen(busy, 48);
	assert.match(text, /paste the final redirect URL/);
	assert.ok(text.replaceAll("\n", "").includes(url));
	const ignored = updateSetup(busy, "\x1b[200~http://127.0.0.1/callback?code=fake\x1b[201~", keys);
	assert.equal(ignored?.state, busy);
	assert.equal(updateSetup(busy, "\x03", keys)?.action, "cancel");
});
