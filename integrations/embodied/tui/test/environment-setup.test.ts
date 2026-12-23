import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { environmentDefaults, loadEnvironment, setupEnvironment } from "../data/environment-setup.ts";

const pinned = "1d2b88129a18da4eae5e9867113d02f7462410b0";

function fixture(t: TestContext) {
	const home = mkdtempSync(join(tmpdir(), "robo-pi environment "));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const root = join(home, "cli");
	const bin = join(home, "bin");
	const state = join(home, ".robo-pi/environment.json");
	const tools = join(home, ".robo-pi/environment");
	const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, MODEL_KEY: "private-test-value" };
	const lines: string[] = [];
	const options = { root, env, output: (line: string) => lines.push(line), cwd: home };
	const file = (name: string, body = "") => {
		mkdirSync(dirname(name), { recursive: true });
		writeFileSync(name, body, { mode: 0o700 });
	};
	const stub = (name: string, body: string) =>
		file(
			join(bin, name),
			`#!/bin/sh
set -eu
if env | grep -q MODEL_KEY; then exit 3; fi
echo "${name} $*" >> "$HOME/calls"
${body}
`,
		);
	const calls = () => readFileSync(join(home, "calls"), "utf8");
	file(join(root, "integrations/embodied/pyproject.toml"));
	file(join(root, "integrations/embodied/pi_embodied/__init__.py"));
	file(join(root, "packages/ai/scripts/check-model-data.ts"), "process.exit(1)");
	file(
		join(root, "scripts/update-model-catalog-pin.mjs"),
		`import {writeFileSync} from "node:fs"; if(process.argv[2]!=="--hydrate")process.exit(1); writeFileSync("hydrated","yes")`,
	);
	stub(
		"uv",
		`case "$*" in
		--version) exit 0 ;;
		"venv "*)
			for dest do :; done
			mkdir -p "$dest/bin"
			cp "$HOME/bin/runtime" "$dest/bin/python"
			cp "$HOME/bin/runtime" "$dest/bin/harbor"
			;;
		"pip install "*) test -f "$4" ;;
		*) exit 2 ;;
	esac`,
	);
	stub(
		"runtime",
		`if [ "$1" = -I ]; then exit 0; fi
	test "$3" = image-context
	mkdir -p "$5/source"
	echo '{"tag":"'"$7"'","source_sha256":"${"a".repeat(64)}","features":["skill_selection","tool_registry"]}' > "$5/agent-image.json"
	touch "$5/Containerfile"`,
	);
	stub(
		"git",
		`test "$1" = -C
	case "$3" in
		rev-parse)
			test -d "$2"
			if [ "$4" = HEAD ]; then echo ${pinned}; else echo "$2"; fi ;;
		checkout)
			test "$6" = ${pinned}
			mkdir -p "$2/scripts"
			touch "$2/scripts/stamp_mtimes.py" "$2/scripts/efe.py"
			task="$2/tasks/example/reach-standard"
			mkdir -p "$task/environment"
			touch "$task/DIGEST" "$task/instruction.md" "$task/task.toml" "$task/environment/Dockerfile" "$task/environment/docker-compose.yaml"
			;;
	esac`,
	);
	const engine = `case "$1" in
		info) [ ! -f "$HOME/offline" ] ;;
		image) grep -Fx "$3" "$HOME/images" ;;
		build) test -f "$5"; test -f "$6/agent-image.json"; echo "$3" >> "$HOME/images" ;;
		compose|buildx) exit 0 ;;
		*) exit 3 ;;
	esac`;
	stub("docker", engine);
	stub("podman", engine);
	stub("curl", "exit 1");
	return { home, root, state, tools, env, options, lines, file, stub, calls };
}

test("fresh setup provisions EFE, hydrates model data, builds once, and reloads from any directory", async (t) => {
	const { root, state, env, options, calls, lines } = fixture(t);
	const config = environmentDefaults(env);
	assert.deepEqual(config, { engine: "docker", efeRoot: "", agentImage: "" });
	const first = await setupEnvironment(config, options);
	assert.equal(first.ROBO_PI_ENGINE, "docker");
	assert.ok(first.ROBO_PI_PYTHON && first.PATH?.startsWith(dirname(first.ROBO_PI_PYTHON)));
	assert.ok(existsSync(join(root, "hydrated")));
	assert.match(first.AGENT_IMAGE ?? "", /^robo-pi:agent-/);
	assert.ok(first.ROBO_PI_AGENT_IMAGE && existsSync(first.ROBO_PI_AGENT_IMAGE));
	assert.ok(first.EFE_ROOT && existsSync(join(first.EFE_ROOT, "tasks/example/reach-standard/task.toml")));
	assert.match(calls(), /tasks\/metaworldplus tasks\/robocasa365 tasks\/robodojo tasks\/humanoidbench/);
	assert.match(calls(), /docker compose version/);
	assert.match(calls(), /docker buildx version/);
	assert.equal(statSync(state).mode & 0o777, 0o600);
	assert.doesNotMatch(readFileSync(state, "utf8") + lines.join(" "), /private-test-value/);
	assert.deepEqual(loadEnvironment(env), first);
	assert.deepEqual(environmentDefaults(env), config);
	assert.equal(loadEnvironment({ ...env, EFE_ROOT: "/my-existing-checkout" }).EFE_ROOT, undefined);
	const again = await setupEnvironment(config, options);
	assert.deepEqual(again, first);
	assert.equal(calls().match(/docker build --tag/g)?.length, 1);
	assert.equal(calls().match(/git .* checkout /g)?.length, 1);
	assert.equal(calls().match(/uv pip install /g)?.length, 1);
});

test("missing Docker leaves Python and tasks ready and retry resumes without redownloading", async (t) => {
	const { home, file, options, env, calls } = fixture(t);
	const config = environmentDefaults(env);
	const offline = join(home, "offline");
	file(offline);
	await assert.rejects(setupEnvironment(config, options), /start Docker/);
	const partial = loadEnvironment(env);
	assert.ok(partial.EFE_ROOT && partial.ROBO_PI_PYTHON);
	assert.equal(partial.AGENT_IMAGE, undefined);
	rmSync(offline);
	const complete = await setupEnvironment(config, options);
	assert.equal(complete.EFE_ROOT, partial.EFE_ROOT);
	assert.equal(complete.ROBO_PI_PYTHON, partial.ROBO_PI_PYTHON);
	assert.equal(calls().match(/git .* fetch /g)?.length, 1);
});

test("failed engine change preserves the last ready environment and its image", async (t) => {
	const { env, options, stub } = fixture(t);
	const config = environmentDefaults(env);
	const working = await setupEnvironment(config, options);
	stub("podman", "exit 1");
	await assert.rejects(setupEnvironment({ ...config, engine: "podman" }, options), /image build failed/);
	assert.deepEqual(loadEnvironment(env), working);
});

test("user proxy and rootless Podman settings reach setup without being saved", async (t) => {
	const { options, file, home, state, stub } = fixture(t);
	const image = join(home, "agent-image.json");
	file(
		image,
		JSON.stringify({
			tag: "robo-pi:user",
			source_sha256: "1".repeat(64),
			features: ["skill_selection", "tool_registry"],
		}),
	);
	const variables = Object.fromEntries(
		[
			"CONTAINERS_CONF",
			"CONTAINERS_STORAGE_CONF",
			"CONTAINERS_REGISTRIES_CONF",
			"REGISTRY_AUTH_FILE",
			"NODE_USE_ENV_PROXY",
			"HTTPS_PROXY",
			"UV_DEFAULT_INDEX",
		].map((name) => [name, "test-setting"]),
	);
	stub(
		"podman",
		Object.keys(variables)
			.map((name) => `test "$${name}" = test-setting`)
			.join("\n"),
	);
	await setupEnvironment(
		{ engine: "podman", agentImage: image, efeRoot: "" },
		{ ...options, env: { ...options.env, ...variables } },
	);
	assert.doesNotMatch(readFileSync(state, "utf8"), /test-setting/);
});

test("user checkout and image are checked without modifying them, or building a replacement", async (t) => {
	const { home, file, env, options, calls } = fixture(t);
	const custom = join(home, "my tasks");
	for (const name of [
		"scripts/stamp_mtimes.py",
		"scripts/efe.py",
		"tasks/x/run-realtime/task.toml",
		"tasks/x/run-realtime/DIGEST",
		"tasks/x/run-realtime/instruction.md",
		"tasks/x/run-realtime/environment/Dockerfile",
		"tasks/x/run-realtime/environment/docker-compose.yaml",
	])
		file(join(custom, name));
	const image = { tag: "custom:local", source_sha256: "0".repeat(64), features: ["skill_selection", "tool_registry"] };
	file(join(home, "my image.json"), JSON.stringify(image));
	const config = { engine: "podman", efeRoot: "my tasks", agentImage: "~/my image.json" } as const;
	await assert.rejects(setupEnvironment(config, options), /missing in podman/);
	file(join(home, "images"), image.tag);
	const result = await setupEnvironment(config, options);
	assert.equal(result.AGENT_IMAGE, image.tag);
	assert.equal(result.EFE_ROOT, custom);
	assert.equal(environmentDefaults(env).agentImage, join(home, "my image.json"));
	assert.doesNotMatch(calls(), /git .* (checkout|fetch)|podman build /);
	assert.match(calls(), /PodmanEnvironment.preflight/);
	assert.equal(readFileSync(join(home, "my image.json"), "utf8"), JSON.stringify(image));
});

test("unverified downloads and cancellations leave no executable or active settings", async (t) => {
	const { tools, env, options, stub, calls } = fixture(t);
	for (const name of ["uv", "python3.12", "python3"]) stub(name, "exit 1");
	stub("curl", 'for dest do :; done; echo wrong > "$dest"');
	stub("tar", "exit 1");
	const config = environmentDefaults(env);
	await assert.rejects(setupEnvironment(config, options), /checksum mismatch/);
	assert.doesNotMatch(calls(), /tar -x/);
	assert.deepEqual(readdirSync(tools), []);
	assert.deepEqual(loadEnvironment(env), {});
	const controller = new AbortController();
	const cancel = () => controller.abort();
	await assert.rejects(setupEnvironment(config, { ...options, output: cancel, signal: controller.signal }), /abort/i);
	assert.deepEqual(loadEnvironment(env), {});
});
