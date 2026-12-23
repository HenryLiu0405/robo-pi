import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { openaiChatGPTOAuth } from "../../../../packages/ai/src/auth/oauth/openai-chatgpt.ts";
import type { LoginOptions, OAuthCredential, ProviderAuthInteraction } from "../../../../packages/ai/src/auth/types.ts";
import { existingPiLogin, hasLogin, resolveLogin, signIn } from "../data/pi-auth.ts";

const direct = "openai";
const legacy = "openai-codex";
const expires = Date.now() + 3_600_000;
const token: OAuthCredential = {
	type: "oauth",
	access: "test-access",
	refresh: "test-refresh",
	clientId: "test-client",
	expires,
};
const interaction: ProviderAuthInteraction = {
	signal: new AbortController().signal,
	notify: () => assert.fail("Unexpected browser prompt"),
	prompt: async () => assert.fail("Unexpected manual login"),
};

function isolated(t: TestContext) {
	const saved = { HOME: process.env.HOME, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };
	const home = mkdtempSync(join(tmpdir(), "robo-pi login "));
	t.after(() => {
		for (const [name, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		rmSync(home, { recursive: true, force: true });
	});
	process.env.HOME = home;
	process.env.PI_CODING_AGENT_DIR = join(home, "pi profile");
	assert.equal(homedir(), home);
	const pi = join(process.env.PI_CODING_AGENT_DIR, "auth.json");
	const robo = join(home, ".robo-pi/auth.json");
	const setPi = (value: unknown) => {
		mkdirSync(dirname(pi), { recursive: true });
		writeFileSync(pi, JSON.stringify(value), { mode: 0o600 });
	};
	const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected provider request"));
	return { home, pi, robo, setPi, fetch };
}

test("Pi discovery is read-only, prefers OpenAI OAuth and never executes an API-key command", async (t) => {
	const { pi, robo, setPi, home, fetch } = isolated(t);
	assert.throws(existingPiLogin, /No ChatGPT/);
	assert.ok(!existsSync(dirname(pi)));
	const command = join(home, "executed");
	const key = { type: "api_key", key: `!touch '${command}'` };
	setPi({ openai: key, "openai-codex": { ...token, accountId: "test-id" } });
	assert.deepEqual(existingPiLogin(), legacy);
	assert.deepEqual(await resolveLogin(legacy), { access: token.access, expires, accountId: "test-id" });
	await assert.rejects(resolveLogin(direct), /Missing ChatGPT/);
	assert.ok(!existsSync(command));
	setPi({ openai: token, "openai-codex": { ...token, accountId: "test-id" } });
	const before = readFileSync(pi);
	assert.deepEqual(existingPiLogin(), direct);
	assert.deepEqual(await resolveLogin(direct), { access: token.access, expires });
	assert.deepEqual(readFileSync(pi), before);
	assert.ok(!existsSync(robo));
	assert.equal(fetch.mock.callCount(), 0);
});

test("malformed and incomplete Pi login entries cannot be selected or leak errors", async (t) => {
	const { pi, setPi, fetch } = isolated(t);
	setPi({ openai: { ...token, access: "" }, "openai-codex": token });
	assert.throws(existingPiLogin, /No ChatGPT/);
	writeFileSync(pi, "private invalid JSON");
	assert.equal(hasLogin(direct), false);
	await assert.rejects(resolveLogin(direct), { message: "Missing ChatGPT subscription login. Reconnect in Models." });
	assert.equal(fetch.mock.callCount(), 0);
});

test("browser sign-in never overwrites a Pi OpenAI API key", async (t) => {
	const { pi, setPi, fetch } = isolated(t);
	setPi({ openai: { type: "api_key", key: "existing-key" } });
	const before = readFileSync(pi);
	await assert.rejects(signIn(interaction), /already has an OpenAI API key/);
	assert.deepEqual(readFileSync(pi), before);
	assert.equal(fetch.mock.callCount(), 0);
});

test("browser login uses the Pi device ID and store without replacing unrelated entries", async (t) => {
	const { pi, robo, setPi } = isolated(t);
	const other = { type: "api_key", key: "fixture" };
	setPi({ other });
	const ids: string[] = [];
	t.mock.method(openaiChatGPTOAuth, "login", async (_ui: ProviderAuthInteraction, options?: LoginOptions) => {
		assert.ok(options?.getDeviceId);
		assert.equal(options.agentName, "Robo-Pi");
		ids.push(options.getDeviceId());
		return token;
	});
	assert.deepEqual(await signIn(interaction), direct);
	assert.deepEqual(await signIn(interaction), direct);
	assert.match(ids[0]!, /^[a-f0-9-]{36}$/);
	assert.equal(ids[0], ids[1]);
	assert.equal(statSync(pi).mode & 0o777, 0o600);
	assert.deepEqual(await resolveLogin(direct), { access: token.access, expires });
	assert.deepEqual(JSON.parse(readFileSync(pi, "utf8")).other, other);
	assert.ok(!existsSync(robo));
});

test("concurrent renewals rotate a Pi refresh token once, preserving unrelated providers", async (t) => {
	const { pi, robo, setPi, fetch } = isolated(t);
	const other = { type: "api_key", key: "another-provider" };
	setPi({ openai: { ...token, expires: Date.now() + 30_000 }, other });
	fetch.mock.mockImplementation(async (url, init) => {
		assert.equal(String(url), "https://auth.openai.com/api/accounts/oauth/token");
		const params = new URLSearchParams(String(init?.body));
		assert.equal(params.get("client_id"), token.clientId);
		assert.equal(params.get("refresh_token"), token.refresh);
		return Response.json({
			access_token: "renewed",
			refresh_token: "rotated",
			expires_in: 3600,
			scope: "chatgpt.tokens.use.direct",
		});
	});
	const results = await Promise.all([resolveLogin(direct), resolveLogin(direct)]);
	assert.equal(fetch.mock.callCount(), 1);
	for (const result of results) {
		assert.ok(result.expires > Date.now());
		assert.deepEqual(result, { access: "renewed", expires: result.expires });
	}
	const current = JSON.parse(readFileSync(pi, "utf8"));
	assert.equal(current.openai.refresh, "rotated");
	assert.deepEqual(current.other, other);
	assert.ok(!existsSync(robo));
});

test("an expired legacy Pi login refreshes using the Codex provider and its account ID", async (t) => {
	const { pi, setPi, fetch } = isolated(t);
	setPi({ "openai-codex": { ...token, accountId: "test-id", expires: 0 } });
	const payload = { "https://api.openai.com/auth": { chatgpt_account_id: "test-id" } };
	const access = ["fixture", Buffer.from(JSON.stringify(payload)).toString("base64"), "fixture"].join(".");
	fetch.mock.mockImplementation(async (url) => {
		assert.equal(String(url), "https://auth.openai.com/oauth/token");
		return Response.json({ access_token: access, refresh_token: "rotated", expires_in: 3600 });
	});
	const result = await resolveLogin(existingPiLogin());
	assert.equal(result.access, access);
	assert.equal(result.accountId, "test-id");
	assert.ok(!("refresh" in result));
	assert.equal(JSON.parse(readFileSync(pi, "utf8"))["openai-codex"].refresh, "rotated");
});

test("refresh and login failures hide provider data and leave the previous login intact", async (t) => {
	const { pi, setPi, fetch, robo } = isolated(t);
	setPi({ openai: { ...token, expires: 0 } });
	const original = readFileSync(pi);
	fetch.mock.mockImplementation(async () => new Response("sensitive response", { status: 401 }));
	await assert.rejects(resolveLogin(direct), {
		message: "Could not refresh the ChatGPT subscription. Reconnect in Models.",
	});
	const login = t.mock.method(openaiChatGPTOAuth, "login", async () => {
		throw new Error("sensitive response");
	});
	await assert.rejects(signIn(interaction), {
		message: "ChatGPT login failed. Check your connection and Pi settings.",
	});
	await assert.rejects(signIn({ ...interaction, signal: AbortSignal.abort() }), /cancelled/);
	assert.equal(login.mock.callCount(), 1);
	assert.deepEqual(readFileSync(pi), original);
	assert.ok(!existsSync(robo));
});
