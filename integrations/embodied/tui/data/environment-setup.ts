import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { scanEfeTasks } from "./task-catalog.ts";

export type EnvironmentEngine = "docker" | "podman";
export interface EnvironmentConfig {
	engine: EnvironmentEngine;
	/** Leave blank to install the pinned EFE tasks. */
	efeRoot: string;
	/** An existing agent-image.json, or blank to build from this checkout. */
	agentImage: string;
}

interface SetupOptions {
	root: string;
	output(line: string): void;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	signal?: AbortSignal;
}

const EFE = "1d2b88129a18da4eae5e9867113d02f7462410b0";
const SUITES = ["metaworldplus", "robocasa365", "robodojo", "humanoidbench"];
const UV_VERSION = "0.12.23";
// GitHub release digests for astral-sh/uv. Only bootstrap if neither uv nor a usable Python is available.
const ARCHIVES: Record<string, [string, string]> = {
	"darwin-arm64": ["aarch64-apple-darwin", "50487ae565ccd96e499056b4674d438f4c53170202617b4c759defe0c6a1b544"],
	"darwin-x64": ["x86_64-apple-darwin", "960da44cb4b73685206ddd250b19e0a117fa41095710c1038f081f5cb613efb4"],
	"linux-arm64": ["aarch64-unknown-linux-gnu", "6524bd338177ed50d035d39354e12545e993bbeba2ecbddf0480c5b3a81d313f"],
	"linux-x64": ["x86_64-unknown-linux-gnu", "9167d72b3319674b6303c4cbe071854bba13ebdf3d76b1a7cbdc175471fb66d6"],
};

function settings(env: NodeJS.ProcessEnv) {
	return join(env.HOME || homedir(), ".robo-pi", "environment.json");
}

function readSettings(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	try {
		const raw = JSON.parse(readFileSync(settings(env), "utf8"));
		const clean: NodeJS.ProcessEnv = {};
		for (const name of ["ROBO_PI_PYTHON", "EFE_ROOT", "ROBO_PI_AGENT_IMAGE", "RUN_ROOT"]) {
			if (typeof raw[name] === "string" && isAbsolute(raw[name])) clean[name] = raw[name];
		}
		if (["docker", "podman"].includes(raw.ROBO_PI_ENGINE)) clean.ROBO_PI_ENGINE = raw.ROBO_PI_ENGINE;
		if (typeof raw.AGENT_IMAGE === "string" && validTag(raw.AGENT_IMAGE)) clean.AGENT_IMAGE = raw.AGENT_IMAGE;
		return clean;
	} catch {
		return {};
	}
}

function withPython(values: NodeJS.ProcessEnv, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const executable = values.ROBO_PI_PYTHON;
	if (!executable || !isAbsolute(executable)) return values;
	const bin = dirname(executable);
	const path = (env.PATH ?? "").split(delimiter).filter((item) => item && item !== bin);
	return { ...values, PATH: [bin, ...path].join(delimiter) };
}

/** Only non-secret paths and the selected engine are saved. Explicit shell settings take precedence at startup. */
export function loadEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const saved = readSettings(env);
	for (const key of Object.keys(saved)) if (env[key]) delete saved[key];
	if (env.RUN_ROOT && existsSync(join(env.RUN_ROOT, "image/agent-image.json"))) {
		delete saved.ROBO_PI_AGENT_IMAGE;
		delete saved.AGENT_IMAGE;
	}
	return withPython(saved, env);
}

export function environmentDefaults(env: NodeJS.ProcessEnv = process.env): EnvironmentConfig {
	const current = { ...loadEnvironment(env), ...env };
	const base = join(dirname(settings(env)), "environment");
	const image =
		current.ROBO_PI_AGENT_IMAGE ?? (current.RUN_ROOT ? join(current.RUN_ROOT, "image/agent-image.json") : "");
	return {
		engine: current.ROBO_PI_ENGINE === "podman" ? "podman" : "docker",
		efeRoot: current.EFE_ROOT === join(base, `efe-${EFE.slice(0, 9)}`) ? "" : (current.EFE_ROOT ?? ""),
		agentImage: image.startsWith(`${base}/`) || (!current.ROBO_PI_AGENT_IMAGE && !existsSync(image)) ? "" : image,
	};
}

function validTag(tag: string): boolean {
	return /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$/.test(tag);
}

function manifest(file: string): { tag: string; source_sha256: string } {
	try {
		const image = JSON.parse(readFileSync(file, "utf8"));
		if (
			typeof image.tag === "string" &&
			validTag(image.tag) &&
			typeof image.source_sha256 === "string" &&
			/^[0-9a-f]{64}$/.test(image.source_sha256) &&
			Array.isArray(image.features) &&
			image.features.includes("skill_selection") &&
			image.features.includes("tool_registry")
		)
			return image;
	} catch {
		// One actionable error for a missing, malformed or incompatible manifest.
	}
	throw new Error("Choose a valid agent-image.json or clear Agent image to build it.");
}

// Setup can run before Python exists. Do not inherit model credentials or relay subprocess logs into the UI.
function commands(options: SetupOptions, base: string) {
	const input = options.env ?? process.env;
	const env: NodeJS.ProcessEnv = {
		UV_PYTHON_INSTALL_DIR: join(base, "python"),
		UV_CACHE_DIR: join(base, "cache"),
		GIT_TERMINAL_PROMPT: "0",
		PIP_NO_INPUT: "1",
		PIP_DISABLE_PIP_VERSION_CHECK: "1",
		PYTHONDONTWRITEBYTECODE: "1",
	};
	for (const key of [
		"HOME",
		"PATH",
		"USER",
		"LANG",
		"TMPDIR",
		"DOCKER_HOST",
		"DOCKER_CONTEXT",
		"DOCKER_CONFIG",
		"DOCKER_TLS_VERIFY",
		"DOCKER_CERT_PATH",
		"CONTAINER_HOST",
		"CONTAINER_CONNECTION",
		"CONTAINERS_CONF",
		"CONTAINERS_STORAGE_CONF",
		"CONTAINERS_REGISTRIES_CONF",
		"REGISTRY_AUTH_FILE",
		"PODMAN_COMPOSE_PROVIDER",
		"XDG_RUNTIME_DIR",
		"XDG_CONFIG_HOME",
		"XDG_DATA_HOME",
		"SSH_AUTH_SOCK",
		"HTTP_PROXY",
		"HTTPS_PROXY",
		"NO_PROXY",
		"http_proxy",
		"https_proxy",
		"no_proxy",
		"SSL_CERT_FILE",
		"UV_SYSTEM_CERTS",
		"UV_HTTP_TIMEOUT",
		"UV_PYTHON_INSTALL_MIRROR",
		"UV_DEFAULT_INDEX",
		"UV_INDEX",
		"UV_INDEX_URL",
		"UV_EXTRA_INDEX_URL",
		"UV_CONFIG_FILE",
		"NODE_EXTRA_CA_CERTS",
		"NODE_USE_ENV_PROXY",
	]) {
		if (input[key]) env[key] = input[key];
	}
	const { signal } = options;
	return function run(command: string, args: string[], failure?: string, cwd = options.root): Promise<string | null> {
		signal?.throwIfAborted();
		return new Promise((resolveRun, reject) => {
			const child = spawn(command, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
			// Capture only short replies such as Git revisions, never the full build output.
			let result = "";
			child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
				if (result.length < 1024) result += chunk.slice(0, 1024);
			});
			let escalation: NodeJS.Timeout | undefined;
			const terminate = (name: NodeJS.Signals) => {
				if (child.pid) {
					try {
						process.kill(-child.pid, name);
					} catch {
						child.kill(name);
					}
				}
			};
			const stop = () => {
				terminate("SIGTERM");
				escalation = setTimeout(() => terminate("SIGKILL"), 5000).unref();
			};
			signal?.addEventListener("abort", stop, { once: true });
			child.on("error", () => {
				/* close follows even if the executable was not found */
			});
			child.on("close", (code) => {
				clearTimeout(escalation);
				signal?.removeEventListener("abort", stop);
				if (signal?.aborted) reject(new Error("Environment setup cancelled."));
				else if (code === 0) resolveRun(result.trim());
				else if (failure) reject(new Error(failure));
				else resolveRun(null);
			});
		});
	};
}
type Run = ReturnType<typeof commands>;

async function downloadUv(run: Run, tmp: string): Promise<string> {
	const archive = ARCHIVES[`${process.platform}-${process.arch}`];
	if (!archive) throw new Error("Install Python 3.12+ with venv or uv for this platform, then retry.");
	const [target, digest] = archive;
	const file = join(tmp, "uv.tar.gz");
	const url = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${target}.tar.gz`;
	const failure = "Could not install a private uv. Check GitHub connectivity or install Python 3.12+ with venv.";
	await run(
		"curl",
		["--proto", "=https", "--proto-redir", "=https", "-fsSL", "--retry", "2", url, "-o", file],
		failure,
	);
	if (createHash("sha256").update(readFileSync(file)).digest("hex") !== digest)
		throw new Error("uv checksum mismatch. Download discarded.");
	await run("tar", ["-xzf", file, "-C", tmp, "--strip-components=1", `uv-${target}/uv`], failure);
	return join(tmp, "uv");
}

const PYTHON_CHECK = [
	"import sys, importlib.metadata as m",
	"assert sys.version_info >= (3, 12) and m.version('harbor') == '0.23.0'",
	"import numpy, scipy, yaml, jsonschema, PIL, pi_embodied",
].join("\n");

async function preparePython(options: SetupOptions, run: Run, base: string, previous?: string): Promise<string> {
	const usable = async (python: string) =>
		existsSync(join(dirname(python), "harbor")) && (await run(python, ["-I", "-c", PYTHON_CHECK])) !== null;
	if (previous && (await usable(previous))) return previous;
	if (previous && previous === (options.env ?? process.env).ROBO_PI_PYTHON && !previous.startsWith(`${base}/`))
		throw new Error(
			"ROBO_PI_PYTHON needs the Python integration with [efe]. Install it there or unset ROBO_PI_PYTHON and retry.",
		);
	const tmp = mkdtempSync(join(base, "setup-"));
	const dest = mkdtempSync(join(base, "venv-"));
	const python = join(dest, "bin/python");
	try {
		options.output("Preparing a private Python 3.12+ environment…");
		let uv = (await run("uv", ["--version"])) !== null ? "uv" : "";
		if (!uv) {
			for (const candidate of ["python3.12", "python3"]) {
				if ((await run(candidate, ["-I", "-c", "import sys; assert sys.version_info >= (3,12)"])) === null)
					continue;
				if ((await run(candidate, ["-I", "-m", "venv", dest])) !== null) break;
			}
			if (!existsSync(join(dest, "bin/pip"))) uv = await downloadUv(run, tmp);
		}
		if (uv) {
			await run(
				uv,
				["venv", "--python", "3.12", "--clear", dest],
				"Could not prepare Python 3.12. Check network access or install Python 3.12 with venv.",
			);
		}
		options.output("Installing the Python integration and Harbor 0.23.0…");
		// Build outside the checkout so setuptools never creates local files in the source tree.
		const source = join(options.root, "integrations/embodied");
		cpSync(join(source, "pyproject.toml"), join(tmp, "pyproject.toml"));
		cpSync(join(source, "pi_embodied"), join(tmp, "pi_embodied"), {
			recursive: true,
			filter: (p) => !p.endsWith("__pycache__"),
		});
		const spec = `${tmp}[efe]`;
		const failure = "Installing Robo-Pi and Harbor failed. Check PyPI access and available space, then retry.";
		if (uv) await run(uv, ["pip", "install", "--python", python, spec], failure);
		else await run(python, ["-I", "-m", "pip", "install", spec], failure);
		if (!(await usable(python)))
			throw new Error("Python dependencies could not load. Check your platform and retry.");
		return python;
	} catch (error) {
		rmSync(dest, { recursive: true, force: true });
		throw error;
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

async function prepareEfe(run: Run, base: string, custom: string, engine: EnvironmentEngine) {
	const root = custom || join(base, `efe-${EFE.slice(0, 9)}`);
	if (!custom && !existsSync(root)) {
		const temp = mkdtempSync(join(base, "fetch-"));
		const failure =
			"Could not download the EFE tasks. Check Git and GitHub access or choose an existing EFE checkout.";
		try {
			const git = (args: string[]) => run("git", ["-C", temp, ...args], failure);
			await git(["init", "-q"]);
			await git(["remote", "add", "origin", "https://github.com/mll-lab-nu/embodied-first-exam.git"]);
			await git(["fetch", "--depth", "1", "--filter=blob:none", "origin", EFE]);
			await git([
				"sparse-checkout",
				"set",
				"scripts",
				...SUITES.map((name) => `tasks/${name}`),
				"docs",
				"images/monitor",
				"ci_checks/benchmarks",
			]);
			await git(["checkout", "-q", "--detach", EFE]);
			renameSync(temp, root);
		} finally {
			rmSync(temp, { recursive: true, force: true });
		}
	}
	const gitRoot = await run("git", ["-C", root, "rev-parse", "--show-toplevel"]);
	const revision = await run("git", ["-C", root, "rev-parse", "HEAD"]);
	if (
		!gitRoot ||
		realpathSync(gitRoot) !== realpathSync(root) ||
		!revision ||
		(!custom && revision !== EFE) ||
		!existsSync(join(root, "scripts/stamp_mtimes.py")) ||
		(engine === "podman" && !existsSync(join(root, "scripts/efe.py")))
	)
		throw new Error(
			"Select an EFE Git checkout with its staging scripts, or clear EFE root to download the pinned tasks.",
		);
	const tasks = scanEfeTasks(root);
	if (tasks.length === 0)
		throw new Error(
			"No complete standard or realtime tasks found. Check EFE root or clear it for the default tasks.",
		);
	return { root, revision, count: tasks.length };
}

async function prepareEngine(run: Run, engine: EnvironmentEngine, python: string) {
	if (engine === "docker") {
		await run(
			"docker",
			["info", "--format", "{{.ServerVersion}}"],
			"Install and start Docker, confirm docker info works, then retry. You can also choose Podman.",
		);
		await run("docker", ["compose", "version"], "Install Docker Compose v2, then retry.");
		await run("docker", ["buildx", "version"], "Install Docker Buildx, then retry.");
	} else {
		// Harbor detects the available compose frontend and checks the Podman API socket when needed.
		await run(
			python,
			["-I", "-c", "from harbor.environments.podman import PodmanEnvironment; PodmanEnvironment.preflight()"],
			"Start Podman, enable its API socket or install podman-compose, then retry.",
		);
	}
}

async function prepareImage(
	options: SetupOptions,
	run: Run,
	base: string,
	engine: EnvironmentEngine,
	python: string,
	custom: string,
	previous?: string,
) {
	const available = async (tag: string) => (await run(engine, ["image", "inspect", tag])) !== null;
	if (custom) {
		const { tag } = manifest(custom);
		if (!(await available(tag)))
			throw new Error(`The selected image is missing in ${engine}. Load it or clear Agent image to build it.`);
		return { file: custom, tag };
	}
	options.output("Preparing the agent build context…");
	const dir = mkdtempSync(join(base, "build-"));
	const context = join(dir, "image");
	const file = join(context, "agent-image.json");
	const tag = `robo-pi:agent-${randomUUID()}`;
	let keep = false;
	try {
		await run(
			python,
			["-m", "pi_embodied", "image-context", "--output", context, "--tag", tag],
			"Could not create the agent image context. Check your Robo-Pi Git checkout and model data.",
			join(options.root, "integrations/embodied"),
		);
		const next = manifest(file);
		if (previous?.startsWith(`${base}/`) && existsSync(previous)) {
			let old: ReturnType<typeof manifest> | undefined;
			try {
				old = manifest(previous);
			} catch {
				// A damaged managed manifest can be replaced with a fresh build.
			}
			if (old?.source_sha256 === next.source_sha256 && (await available(old.tag)))
				return { file: previous, tag: old.tag };
		}
		options.output("Building the Robo-Pi agent image. The first build may take several minutes…");
		await run(
			engine,
			["build", "--tag", tag, "--file", join(context, "Containerfile"), context],
			"Agent image build failed. Check container storage and access to Docker Hub, npm and PyPI, then retry.",
		);
		if (!(await available(tag)))
			throw new Error("The container engine could not find the built image. Check your container context.");
		keep = true;
		return { file, tag };
	} finally {
		// The manifest is all prepare needs. Discard the temporary copy of the source tree.
		rmSync(keep ? join(context, "source") : dir, { recursive: true, force: true });
	}
}

/**
 * Build outside the CLI installation so updates never remove the user's environment.
 * Save each completed dependency separately so a missing container engine doesn't block
 * the Library, offline tools, or the EFE task picker.
 */
export async function setupEnvironment(config: EnvironmentConfig, options: SetupOptions): Promise<NodeJS.ProcessEnv> {
	const { engine } = config;
	if (engine !== "docker" && engine !== "podman") throw new Error("Choose Docker or Podman.");
	options.signal?.throwIfAborted();
	const env = options.env ?? process.env;
	const file = settings(env);
	const base = join(dirname(file), "environment");
	mkdirSync(base, { recursive: true, mode: 0o700 });
	const run = commands(options, base);
	const path = (value: string) =>
		value.trim()
			? resolve(options.cwd ?? process.cwd(), value.trim().replace(/^~(?=\/|$)/, env.HOME || homedir()))
			: "";
	const previous = readSettings(env);
	const saved: NodeJS.ProcessEnv = { ...previous, ROBO_PI_ENGINE: engine };
	const save = (complete = false) => {
		options.signal?.throwIfAborted();
		// Never pair a previously working image with a new engine or checkout if a replacement fails.
		if (!complete && previous.ROBO_PI_AGENT_IMAGE && existsSync(previous.ROBO_PI_AGENT_IMAGE)) return;
		const temp = `${file}.${randomUUID()}`;
		writeFileSync(temp, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600, flag: "wx" });
		renameSync(temp, file);
	};
	options.output("Checking Python and Harbor…");
	const python = await preparePython(options, run, base, env.ROBO_PI_PYTHON || previous.ROBO_PI_PYTHON);
	saved.ROBO_PI_PYTHON = python;
	save();
	options.output(config.efeRoot ? "Checking your EFE checkout…" : "Preparing the four EFE benchmarks…");
	const efe = await prepareEfe(run, base, path(config.efeRoot), engine);
	saved.EFE_ROOT = efe.root;
	save();
	options.output(`Found ${efe.count} EFE tasks at ${efe.revision.slice(0, 9)}.`);
	if ((await run(process.execPath, ["packages/ai/scripts/check-model-data.ts"])) === null) {
		options.output("Downloading the pinned Pi model catalogue…");
		await run(
			process.execPath,
			["scripts/update-model-catalog-pin.mjs", "--hydrate"],
			"Cannot hydrate the model catalogue. Check pi.dev access and your Robo-Pi installation.",
		);
	}
	options.output(`Checking ${engine} and Compose…`);
	await prepareEngine(run, engine, python);
	const image = await prepareImage(
		options,
		run,
		base,
		engine,
		python,
		path(config.agentImage),
		previous.ROBO_PI_AGENT_IMAGE,
	);
	saved.AGENT_IMAGE = image.tag;
	saved.ROBO_PI_AGENT_IMAGE = image.file;
	if (image.file.startsWith(`${base}/`)) saved.RUN_ROOT = dirname(dirname(image.file));
	else delete saved.RUN_ROOT;
	save(true);
	options.output(`Ready for EFE tasks with ${engine}.`);
	return withPython(saved, env);
}
