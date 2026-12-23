import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import {
	applyModelCredentials,
	listModels,
	modelDefault,
	modelProfilesPath,
	newModel,
	saveModel,
	testModel,
} from "../data/model-setup.ts";

function home(t: TestContext) {
	const saved = { HOME: process.env.HOME, GEMINI_API_KEY: process.env.GEMINI_API_KEY };
	const root = mkdtempSync(join(tmpdir(), "robo-pi model "));
	process.env.HOME = root;
	assert.equal(homedir(), root);
	t.after(() => {
		for (const [name, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		rmSync(root, { recursive: true, force: true });
	});
	return join(root, ".robo-pi");
}

async function provider(t: TestContext, handle: RequestListener) {
	const server = createServer(handle);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		server.close();
		server.closeAllConnections();
	});
	const addr = server.address();
	assert.ok(addr && typeof addr !== "string");
	return `http://127.0.0.1:${addr.port}`;
}

const custom = { ...newModel(), name: "lab-1", url: "https://provider.invalid/v1/", model: "vl-a", key: "fake-token" };

test("private profiles survive restart, preserve built-ins and never expose keys to the Library", (t) => {
	const dir = home(t);
	assert.equal(modelProfilesPath(), undefined);
	assert.equal(modelDefault(), undefined);
	const originals = listModels();
	const path = saveModel(custom);
	assert.equal(path, join(dir, "models.json"));
	assert.equal(path, modelProfilesPath());
	const secrets = join(dir, "model-credentials.json");
	for (const file of [path, secrets]) assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.ok(!readFileSync(path, "utf8").includes(custom.key));
	assert.deepEqual(listModels().slice(0, originals.length), originals);
	const profile = listModels().find((p) => p.name === custom.name)!;
	assert.deepEqual(profile, { ...custom, url: "https://provider.invalid/v1", saved: true, key: "" });
	assert.equal(modelDefault(), profile.name);
	const saved = JSON.parse(readFileSync(path, "utf8"));
	assert.equal(saved[profile.name].api, "openai-responses");
	assert.equal(saved[profile.name].auth, "bearer");
	assert.ok(!process.env[saved[profile.name].key_env]);
	saveModel({ ...profile, model: "vl-b" });
	const astra = originals.find((p) => p.name === "astra")!;
	saveModel({ ...astra, url: "https://azure.invalid/openai/v1", key: "fake-azure" });
	assert.equal(modelDefault(), "astra");
	const env = {};
	applyModelCredentials(env, path, profile.name);
	assert.deepEqual(env, { [saved[profile.name].key_env]: custom.key });
	const external = {};
	applyModelCredentials(external, join(dir, "custom.json"), profile.name);
	assert.deepEqual(external, {});
	const all = {};
	applyModelCredentials(all, path);
	assert.deepEqual(Object.values(all).sort(), ["fake-azure", custom.key]);
	assert.ok(!JSON.stringify(listModels()).includes("fake-"));
});

test("credential reuse is specific to the profile, auth type and complete endpoint", (t) => {
	home(t);
	const path = saveModel(custom);
	const loaded = listModels().find((p) => p.name === custom.name)!;
	for (const change of [{ name: "other" }, { url: `${custom.url}other` }, { auth: "azure" as const }]) {
		assert.throws(() => saveModel({ ...loaded, ...change }), /API key/);
	}
	assert.throws(() => saveModel({ ...loaded, url: "https://user:pw@host.invalid" }), /base URL/);
	assert.throws(() => saveModel({ ...loaded, url: "http://other.invalid" }), /base URL/);
	assert.throws(() => saveModel({ ...loaded, url: "https://other.invalid?key=private" }), /base URL/);
	assert.throws(() => saveModel({ ...loaded, maxImages: "3.5" }), /positive integer/);
	assert.throws(() => saveModel({ ...loaded, maxOutputTokens: loaded.contextWindow }), /context window/);
	assert.throws(() => saveModel({ ...loaded, auth: "google", thinking: "xhigh" }), /thinking/);
	const json = JSON.parse(readFileSync(path, "utf8"));
	json[custom.name].fallbacks = [{ url: "https://other.invalid", key_env: json[custom.name].key_env }];
	writeFileSync(path, JSON.stringify(json));
	const env = {};
	applyModelCredentials(env, path, custom.name);
	assert.deepEqual(env, {});
	delete json[custom.name].fallbacks;
	json[custom.name].url = "https://other.invalid";
	writeFileSync(path, JSON.stringify(json));
	applyModelCredentials(env, path, custom.name);
	assert.deepEqual(env, {});
	assert.equal(listModels().find((p) => p.name === custom.name)?.saved, false);
});

test("saving an environment-backed built-in never copies a shell key to disk", (t) => {
	const dir = home(t);
	process.env.GEMINI_API_KEY = "only-from-shell";
	const gemini = listModels().find((p) => p.name === "gemini")!;
	assert.equal(gemini.saved, true);
	const path = saveModel(gemini);
	assert.equal(JSON.parse(readFileSync(path, "utf8")).gemini.key_env, "GEMINI_API_KEY");
	assert.ok(!readFileSync(join(dir, "model-credentials.json"), "utf8").includes("only-from-shell"));
	delete process.env.GEMINI_API_KEY;
	assert.equal(listModels().find((p) => p.name === "gemini")?.saved, false);
});

test("a linked, unreadable or corrupt credential file is not overwritten or echoed", (t) => {
	const dir = home(t);
	saveModel(custom);
	const secrets = join(dir, "model-credentials.json");
	chmodSync(secrets, 0o644);
	assert.throws(() => saveModel(custom), /private file/);
	chmodSync(secrets, 0o600);
	writeFileSync(secrets, custom.key);
	assert.throws(
		() => listModels(),
		(error) => !String(error).includes(custom.key),
	);
	rmSync(secrets);
	symlinkSync(join(dir, "models.json"), secrets);
	assert.throws(() => saveModel(custom), /private file/);
});

test("a deliberate tiny probe follows gateway paths and headers for each auth mode", async (t) => {
	home(t);
	const calls: string[] = [];
	const url = await provider(t, async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw);
		const google = Boolean(req.headers["x-goog-api-key"]);
		calls.push(
			[req.url, req.headers.authorization ?? req.headers["api-key"] ?? req.headers["x-goog-api-key"]].join(" "),
		);
		assert.ok(!raw.includes(custom.key));
		assert.equal(google ? body.generationConfig.maxOutputTokens : body.max_output_tokens, 16);
		if (!google) {
			assert.equal(body.stream, true);
			assert.equal(body.model, custom.model);
		}
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.end(google ? 'data: {"candidates":[{}]}\n\n' : 'data: {"type":"response.completed"}\n\n');
	});
	for (const auth of ["bearer", "azure", "google"] as const) {
		const draft = { ...custom, auth, url: `${url}/base` };
		saveModel(draft);
		const edit = listModels().find((p) => p.name === custom.name)!;
		assert.match(await testModel(edit), /Connected/);
	}
	assert.deepEqual(calls, [
		"/base/responses Bearer fake-token",
		"/base/responses fake-token",
		"/base/models/vl-a:streamGenerateContent?alt=sse fake-token",
	]);
});

test("redirects, upstream errors and HTML do not count as a successful connection", async (t) => {
	home(t);
	const calls: string[] = [];
	const url = await provider(t, (req, res) => {
		calls.push(req.url!);
		if (req.url?.startsWith("/redirect")) res.writeHead(307, { Location: "/target" });
		else if (req.url?.startsWith("/unauthorized")) res.writeHead(401);
		if (req.url?.startsWith("/bad-stream")) res.end('data: {"type":"error","message":"fake-token"}\n\n');
		else res.end("<html>fake-token</html>");
	});
	for (const [path, expected] of [
		["redirect", /Cannot reach/],
		["unauthorized", /401/],
		["bad-stream", /streaming error/],
		["html", /No model response/],
	] as const) {
		await assert.rejects(
			testModel({ ...custom, url: `${url}/${path}` }),
			(error) => expected.test(String(error)) && !String(error).includes(custom.key),
		);
	}
	await assert.rejects(testModel({ ...custom, url }, AbortSignal.abort()), /cancelled/);
	assert.equal(calls.length, 4);
	assert.equal(modelProfilesPath(), undefined);
});

test("the Python trial loader accepts every generated profile", { skip: !process.env.ROBO_PI_PYTHON }, (t) => {
	home(t);
	for (const auth of ["bearer", "azure", "google"] as const) saveModel({ ...custom, name: auth, auth });
	const script = `from pathlib import Path
import sys
from pi_embodied.profiles import load_profile
for name in ("bearer", "azure", "google"):
    p = load_profile(Path(sys.argv[1]), name)
    assert p["auth"] == name and p["model"] == "vl-a"
    assert p["url"] == "https://provider.invalid/v1"
    assert p["max_images"] == 20 and p["thinking"] == "medium"`;
	execFileSync(process.env.ROBO_PI_PYTHON!, ["-B", "-c", script, modelProfilesPath()!], {
		cwd: resolve(import.meta.dirname, "../.."),
	});
});
