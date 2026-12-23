import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import type { DoctorCheck } from "./doctor.ts";
import type { Inventory, Profile } from "./inventory.ts";
import { isObject, num, str } from "./trial.ts";
import type { Workspace } from "./workspace.ts";

/**
 * The New run form: one field per flag of 'python -m pi_embodied prepare', 'batch' and 'local'
 * (integrations/embodied/pi_embodied/__main__.py). Empty strings and lists mean "flag not given", so argparse
 * applies its default. commandPlan turns the form into the exact commands the screen previews and runs.
 */
export type RunKind = "prepare" | "batch" | "local";
export const RUN_KINDS: readonly RunKind[] = ["prepare", "batch", "local"];
export const TRIAL_KINDS = ["evaluation", "regression"] as const;
export const EXECUTION_MODES = ["", "repl", "native"] as const;
export const SKILL_READING = ["required_before_first_action", "on_demand", "off"] as const;
export const ENVIRONMENTS = ["docker", "podman"] as const;
export const SWITCH = ["on", "off"] as const;

export interface RunForm {
	kind: RunKind;
	/** --task: one for prepare, repeatable for batch. */
	tasks: string[];
	trialKind: (typeof TRIAL_KINDS)[number];
	/** --snapshot MANIFEST, regression only. */
	snapshot: string;
	/** --execution-mode; "" lets the trial kind pick (evaluation: repl, regression: native). */
	executionMode: (typeof EXECUTION_MODES)[number];
	/** --profiles FILE; "" is integrations/embodied/models.json. */
	profiles: string;
	/** --profile NAME; evaluation only. */
	profile: string;
	generalSkills: (typeof SWITCH)[number];
	skillDirs: string[];
	skillReading: (typeof SKILL_READING)[number];
	includeSkills: string[];
	excludeSkills: string[];
	replaceSkills: string[];
	officialTools: (typeof SWITCH)[number];
	toolDirs: string[];
	includeTools: string[];
	excludeTools: string[];
	replaceTools: string[];
	toolHosts: string[];
	environment: (typeof ENVIRONMENTS)[number];
	efeRoot: string;
	agentImage: string;
	output: string;
	transparentEgress: boolean;
	sam3Url: string;
	sam3Root: string;
	/** Recorded cell ('local'): --observation, --code, --tool and --output. */
	observation: string;
	code: string;
	localTools: string[];
	localOutput: string;
}

export type ListField =
	| "tasks"
	| "skillDirs"
	| "includeSkills"
	| "excludeSkills"
	| "replaceSkills"
	| "toolDirs"
	| "includeTools"
	| "excludeTools"
	| "replaceTools"
	| "toolHosts"
	| "localTools";

export type TextField =
	| "snapshot"
	| "profiles"
	| "efeRoot"
	| "agentImage"
	| "output"
	| "sam3Url"
	| "sam3Root"
	| "observation"
	| "localOutput";

/** The demo_rl call Home's "Run your Tool on a recording" shows, so the recorded cell runs as it is. */
export const DEMO_CODE = [
	"import json",
	"from pathlib import Path",
	'obs = json.loads(Path("observation.json").read_text())',
	'args = {"position": obs["position"], "goal": obs["goal"]}',
	'print(robot.call("demo_rl", args)["value"])',
].join("\n");
export const DEFAULT_AGENT_IMAGE_TAG = "pi-embodied:extensions";

function expandHome(path: string, home: string): string {
	return path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

/** A path as the user would type it from where Robo-Pi runs: relative inside it, ~/ under home, else absolute. */
export function displayPath(path: string, location: string, home = homedir()): string {
	const base = expandHome(location, home);
	const full = resolve(base, path);
	const inside = relative(base, full);
	if (!inside) return ".";
	if (!inside.startsWith("..") && !isAbsolute(inside)) return inside;
	if (full.startsWith(`${home}/`)) return `~${full.slice(home.length)}`;
	return full;
}

function stamp(now: Date): string {
	const two = (value: number) => String(value).padStart(2, "0");
	return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}

/**
 * A form for the next run. The Library's selection fills the Skill and Tool flags and the profile; Skill bundles
 * listed with --skill and selected in the inventory are added as --skill. Output folders go under the runs folder.
 */
export function initialForm(workspace: Workspace, kind: RunKind = "prepare", now = new Date()): RunForm {
	const { location, root, selection } = workspace;
	const shown = (path: string) => displayPath(resolve(root, path), location);
	const inventory = workspace.inventory.status === "ready" ? workspace.inventory.value : null;
	const toolDirs = selection.tools.bundles.map(shown);
	const localTools = [...new Set([...(inventory?.tools.selection.bundles ?? []).map(shown), ...toolDirs])];
	const bundleNames = new Set((inventory?.skills.bundles ?? []).map((bundle) => bundle.name));
	const bundles = (inventory?.skills.bundles ?? [])
		.filter((bundle) => bundle.selected && !selection.skills.exclude.includes(bundle.name))
		.map((bundle) => shown(bundle.path));
	const doctor = workspace.doctor.status === "ready" ? workspace.doctor.value : null;
	const container = doctor?.groups.flatMap((group) => group.checks).find((check) => check.id === "container");
	const runs = workspace.runs.directory;
	const env = workspace.environment;
	const engine = env?.ROBO_PI_ENGINE;
	return {
		kind,
		tasks: [],
		trialKind: "evaluation",
		snapshot: "",
		executionMode: "",
		profiles: workspace.profilesPath ? displayPath(workspace.profilesPath, location) : "",
		profile: selection.profile ?? "",
		generalSkills: "on",
		skillDirs: bundles,
		skillReading: "required_before_first_action",
		includeSkills: [...selection.skills.include],
		excludeSkills: selection.skills.exclude.filter((name) => !bundleNames.has(name)),
		replaceSkills: [],
		officialTools: "on",
		toolDirs,
		includeTools: [...selection.tools.include],
		excludeTools: [...selection.tools.exclude],
		replaceTools: [],
		toolHosts: [],
		environment:
			engine === "docker" || engine === "podman"
				? engine
				: container?.status === "ok" && container.detail.toLowerCase().includes("docker")
					? "docker"
					: "podman",
		efeRoot: env?.EFE_ROOT ? displayPath(env.EFE_ROOT, location) : "$EFE_ROOT",
		agentImage: env?.ROBO_PI_AGENT_IMAGE
			? displayPath(env.ROBO_PI_AGENT_IMAGE, location)
			: process.env.RUN_ROOT && existsSync(join(process.env.RUN_ROOT, "image/agent-image.json"))
				? "$RUN_ROOT/image/agent-image.json"
				: existsSync(join(runs, "image/agent-image.json"))
					? displayPath(join(runs, "image/agent-image.json"), location)
					: "runs/image/agent-image.json",
		output: displayPath(join(runs, `run-${stamp(now)}`), location),
		transparentEgress: false,
		sam3Url: "",
		sam3Root: "",
		observation: shown("integrations/embodied/examples/observation.json"),
		code: DEMO_CODE,
		localTools: localTools.length ? localTools : [shown("integrations/embodied/examples/policies")],
		localOutput: displayPath(join(runs, `local-${stamp(now)}`), location),
	};
}

/** One command the run executes. "python" is replaced by the interpreter Robo-Pi found when it runs. */
export interface CommandStep {
	program: "python" | "harbor";
	args: string[];
}

function repeat(flag: string, values: readonly string[]): string[] {
	return values.flatMap((value) => [flag, value]);
}

function given(flag: string, value: string): string[] {
	return value ? [flag, value] : [];
}

/** Arguments after 'python -m pi_embodied'. Prepare-only adds --prepare-only to a batch. */
export function runArgs(form: RunForm, prepareOnly = false): string[] {
	if (form.kind === "local") {
		return [
			"local",
			...repeat("--tool", form.localTools),
			"--observation",
			form.observation,
			"--code",
			form.code,
			...given("--output", form.localOutput),
		];
	}
	const evaluation = form.trialKind === "evaluation";
	return [
		form.kind,
		...repeat("--task", form.kind === "prepare" ? form.tasks.slice(0, 1) : form.tasks),
		"--efe-root",
		form.efeRoot,
		"--environment",
		form.environment,
		"--agent-image",
		form.agentImage,
		"--output",
		form.output,
		...(evaluation ? [] : ["--trial-kind", form.trialKind]),
		...(evaluation ? [] : given("--snapshot", form.snapshot)),
		...given("--execution-mode", form.executionMode),
		...(evaluation ? given("--profiles", form.profiles) : []),
		...(evaluation ? given("--profile", form.profile) : []),
		...(form.generalSkills === "on" ? [] : ["--general-skills", form.generalSkills]),
		...repeat("--skill", form.skillDirs),
		...(form.skillReading === "required_before_first_action" ? [] : ["--skill-reading", form.skillReading]),
		...repeat("--include-skill", form.includeSkills),
		...repeat("--exclude-skill", form.excludeSkills),
		...repeat("--replace-skill", form.replaceSkills),
		...(form.officialTools === "on" ? [] : ["--official-tools", form.officialTools]),
		...repeat("--tool", form.toolDirs),
		...repeat("--include-tool", form.includeTools),
		...repeat("--exclude-tool", form.excludeTools),
		...repeat("--replace-tool", form.replaceTools),
		...repeat("--tool-host", form.toolHosts),
		...given("--sam3-url", form.sam3Url),
		...given("--sam3-root", form.sam3Root),
		...(form.transparentEgress ? ["--transparent-egress"] : []),
		...(form.kind === "batch" && prepareOnly ? ["--prepare-only"] : []),
	];
}

/** Where prepare writes the Harbor job, as typed in the form. */
export function jobPath(form: RunForm): string {
	return `${form.output.replace(/\/+$/, "") || "."}/job.json`;
}

/**
 * The commands a run executes in order. Prepare stages the job and then runs it with Harbor; batch runs Harbor
 * itself unless it only prepares; a recorded cell is one local command.
 */
export function commandPlan(form: RunForm, prepareOnly = false): CommandStep[] {
	const python: CommandStep = { program: "python", args: ["-m", "pi_embodied", ...runArgs(form, prepareOnly)] };
	if (form.kind !== "prepare" || prepareOnly) return [python];
	return [python, { program: "harbor", args: ["run", "--yes", "--config", jobPath(form)] }];
}

const SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;
const HOME_PATH = /^~\/[A-Za-z0-9_@%+=:,./-]*$/;
const VARIABLE = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))(\/[A-Za-z0-9_@%+=:,./-]*)?$/;

/** Quote one argument for a POSIX shell. A leading ~/ or $NAME stays unquoted so the shell expands it. */
export function shellQuote(value: string): string {
	if (SAFE.test(value) || HOME_PATH.test(value) || VARIABLE.test(value)) return value;
	return `'${value.replaceAll("'", "'\\''")}'`;
}

/** A step as the lines of a shell command: one flag and its values per line, joined with backslashes. */
export function shellLines(step: CommandStep): string[] {
	const lead = step.program === "python" ? 3 : 2;
	const groups: string[][] = [[step.program, ...step.args.slice(0, lead)]];
	for (const arg of step.args.slice(lead)) {
		const last = groups.at(-1)!;
		if (arg.startsWith("--") || !last[0]!.startsWith("--")) groups.push([arg]);
		else last.push(arg);
	}
	const lines: string[] = [];
	groups.forEach((group, index) => {
		const text = group.map((arg, at) => (index === 0 && at === 0 ? arg : shellQuote(arg))).join(" ");
		const parts = text.split("\n");
		const end = index === groups.length - 1;
		parts.forEach((part, at) => {
			const indent = index > 0 && at === 0 ? "    " : "";
			lines.push(`${indent}${part}${!end && at === parts.length - 1 ? " \\" : ""}`);
		});
	});
	return lines;
}

/** Expand a leading ~/ or $NAME the way the shell does for the previewed command, or name the unset variable. */
export function expandArgument(
	value: string,
	env: NodeJS.ProcessEnv,
	home = homedir(),
): { value: string; unset: string | null } {
	if (value === "~" || value.startsWith("~/")) return { value: expandHome(value, home), unset: null };
	const match = value.match(VARIABLE);
	if (!match) return { value, unset: null };
	const name = (match[1] ?? match[2])!;
	const set = env[name];
	if (!set) return { value, unset: name };
	return { value: set + (match[3] ?? ""), unset: null };
}

/** What the checks read from the machine. Tests pass a fixed probe so frames do not depend on this shell. */
export interface Probe {
	exists(path: string): boolean;
	env: NodeJS.ProcessEnv;
	home: string;
}

export function systemProbe(): Probe {
	return { exists: existsSync, env: process.env, home: homedir() };
}

export function workspaceProbe(workspace: Workspace): Probe {
	return { ...systemProbe(), env: { ...process.env, ...workspace.environment } };
}

/**
 * Something that stops the run. A live blocker only stops running the trial, so prepare-only still works; any
 * other blocker stops staging too. The fix is a command or a step in the form, never a variable's value.
 */
export interface Blocker {
	id: string;
	label: string;
	fix: string[];
	live: boolean;
}

export interface FormChecks {
	blockers: Blocker[];
	/** Form checks that pass, shown with a check mark. */
	passed: string[];
	/** Checks that are not decided yet, such as the doctor still running. */
	pending: string[];
}

const TASK_ID = /^[^/\s]+-(standard|realtime)$/;

/** Readable Skill entries the form leaves, to warn before Python's "needs at least one readable skill". */
export function readableSkills(form: RunForm, inventory: Inventory): number {
	const include = new Set(form.includeSkills);
	const exclude = new Set(form.excludeSkills);
	let count = 0;
	for (const group of inventory.skills.groups) {
		if (exclude.has(group.name)) continue;
		for (const method of group.methods) {
			if (exclude.has(method.name)) continue;
			if (form.generalSkills === "on" || include.has(method.name) || include.has(group.name)) count++;
		}
	}
	for (const dir of form.skillDirs) {
		const name = basename(dir.replace(/\/+$/, ""));
		const known = inventory.skills.bundles.find((bundle) => bundle.name === name);
		if (!exclude.has(name) && (known?.readable ?? true)) count++;
	}
	return count;
}

function doctorChecks(workspace: Workspace, group: string): DoctorCheck[] {
	if (workspace.doctor.status !== "ready") return [];
	return workspace.doctor.value.groups.find((each) => each.id === group)?.checks ?? [];
}

/** A path field as the run sees it: expanded and absolute, or null while it names an unset variable. */
export function formPath(value: string, location: string, probe: Probe): string | null {
	const expanded = expandArgument(value, probe.env, probe.home);
	return expanded.unset ? null : resolve(expandHome(location, probe.home), expanded.value);
}

type FormProfile = Pick<Profile, "name" | "model" | "max_images" | "thinking" | "env" | "ready" | "missing">;

/** An edited file replaces the built-in choices, including their credential requirements. */
export function formProfiles(
	form: RunForm,
	workspace: Workspace,
	probe = workspaceProbe(workspace),
): {
	items: FormProfile[];
	error?: string;
} {
	if (!form.profiles) {
		return { items: workspace.inventory.status === "ready" ? workspace.inventory.value.profiles.items : [] };
	}
	const file = formPath(form.profiles, workspace.location, probe);
	if (!file || !probe.exists(file)) return { items: [], error: "Profiles file not found" };
	try {
		const entries: unknown = JSON.parse(readFileSync(file, "utf8"));
		if (!isObject(entries) || !Object.keys(entries).length)
			return { items: [], error: "Expected a map of model profiles" };
		const items: FormProfile[] = [];
		for (const [name, entry] of Object.entries(entries)) {
			if (!isObject(entry) || !str(entry.model) || !str(entry.key_env))
				return { items: [], error: "Expected model and key_env in each profile" };
			const env = ["url", "key"].flatMap((role) => {
				const variable = str(entry[`${role}_env`]);
				const stored =
					variable &&
					role === "key" &&
					file === workspace.profilesPath &&
					workspace.configuredKeys?.includes(variable);
				const supplied = variable && !variable.startsWith("ROBO_PI_LOGIN_") && probe.env[variable];
				return variable ? [{ name: variable, role, set: Boolean(supplied || stored) }] : [];
			});
			const missing = env.filter((v) => !v.set).map((v) => v.name);
			items.push({
				name,
				model: str(entry.model),
				max_images: num(entry.max_images),
				thinking: str(entry.thinking),
				env,
				ready: !missing.length,
				missing,
			});
		}
		return { items };
	} catch {
		return { items: [], error: "Cannot read profiles JSON" };
	}
}

/** Blockers from the form itself, the doctor and the inventory, each with its fix. */
export function checkForm(form: RunForm, workspace: Workspace, probe: Probe = workspaceProbe(workspace)): FormChecks {
	const blockers: Blocker[] = [];
	const passed: string[] = [];
	const pending: string[] = [];
	const block = (id: string, label: string, fix: string[], live = false) => {
		blockers.push({ id, label, fix, live });
	};
	/** A path field: blocks when empty or unset, else returns the absolute path to check. */
	const path = (id: string, value: string, what: string, fix: string[]): string | null => {
		if (!value) {
			block(id, `${what} is empty`, fix);
			return null;
		}
		const full = formPath(value, workspace.location, probe);
		if (!full) block(id, `${expandArgument(value, probe.env, probe.home).unset} is unset`, fix);
		return full;
	};
	const mustExist = (id: string, value: string, what: string, fix: string[]) => {
		const full = path(id, value, what, fix);
		if (full && !probe.exists(full)) block(id, `${what} not found: ${value}`, fix);
	};
	const fresh = (id: string, value: string) => {
		const full = path(id, value, "Output", ["e on Output, then type a new folder"]);
		if (!full) return;
		if (probe.exists(full)) block(id, `Output exists: ${value}`, ["e on Output, then type a new folder"]);
		else passed.push("fresh output directory");
	};
	if (workspace.doctor.status === "loading") pending.push("checking this machine…");
	if (workspace.doctor.status === "error") pending.push("doctor could not run · machine checks skipped");

	if (form.kind === "local") {
		for (const check of doctorChecks(workspace, "recorded")) {
			if (check.status === "fail") block(`doctor:${check.id}`, `${check.label}: ${check.detail}`, check.fix ?? []);
		}
		mustExist("observation", form.observation, "Observation", ["e on Observation, then type a recording path"]);
		if (!form.code.trim()) block("code", "The cell has no code", ["e on Code, then write a Python cell"]);
		form.localTools.forEach((dir, index) => {
			mustExist(`localTools:${index}`, dir, "Tool bundle", ["Remove it, or point it at a folder with tools.py"]);
		});
		fresh("localOutput", form.localOutput);
		return { blockers, passed, pending };
	}

	const evaluation = form.trialKind === "evaluation";
	if (!form.tasks.length) block("tasks", "No task", ["e on + add task, then type an exact EFE task ID"]);
	for (const task of form.kind === "prepare" ? form.tasks.slice(0, 1) : form.tasks) {
		if (!TASK_ID.test(task))
			block(`task:${task}`, `${task} is not an exact task ID`, [
				"Use the full ID, ending in -standard or -realtime",
			]);
	}
	if (new Set(form.tasks).size !== form.tasks.length)
		block("tasks:duplicate", "A task is listed twice", ["Select the copy and press backspace"]);

	const efe = path("efeRoot", form.efeRoot, "EFE root", ["export EFE_ROOT=/absolute/path/to/embodied-first-exam"]);
	if (efe && !probe.exists(join(efe, "tasks")))
		block("efeRoot", `No EFE checkout at ${form.efeRoot}`, ["Point EFE root at a checkout with a tasks/ folder"]);
	mustExist("agentImage", form.agentImage, "Agent image manifest", [
		`python -m pi_embodied image-context --tag ${DEFAULT_AGENT_IMAGE_TAG} --output ${shellQuote(form.agentImage.replace(/\/agent-image\.json$/, ""))}`,
	]);
	fresh("output", form.output);

	if (!evaluation) {
		if (!form.snapshot)
			block("snapshot", "Regression needs --snapshot", ["e on Snapshot, then type the frozen controller manifest"]);
		else mustExist("snapshot", form.snapshot, "Snapshot manifest", ["e on Snapshot, then fix the path"]);
		if (form.executionMode === "repl")
			block("executionMode", "Regression runs native", ["Set Execution mode to auto or native"]);
		const selections = [
			form.skillDirs,
			form.includeSkills,
			form.excludeSkills,
			form.replaceSkills,
			form.toolDirs,
			form.includeTools,
			form.excludeTools,
			form.replaceTools,
			form.toolHosts,
		];
		if (selections.some((list) => list.length))
			block("regression:selection", "Regression takes no Skill or Tool selection", [
				"Clear the Skill and Tool lists, or switch to evaluation",
			]);
	} else {
		if (form.executionMode === "native")
			block("executionMode", "Evaluation runs repl", ["Set Execution mode to auto or repl"]);
		const inventory = workspace.inventory.status === "ready" ? workspace.inventory.value : null;
		if (!form.profile) block("profile", "No model profile", ["← → on Profile, or space in Library → Models"]);
		const { items, error } = formProfiles(form, workspace, probe);
		const profile = items.find((each) => each.name === form.profile);
		if (error) block("profiles", error, ["Check the Profiles file under Model → Advanced"]);
		else if (form.profile && (inventory || form.profiles) && !profile)
			block("profile", `No profile named ${form.profile}`, ["← → on Profile to pick one from the selected file"]);
		if (profile) {
			const unset = profile.env.filter((variable) => !variable.set && !variable.role.startsWith("fallback"));
			const urls = unset.filter((variable) => variable.role === "url").map((variable) => variable.name);
			const keys = unset.filter((variable) => variable.role !== "url").map((variable) => variable.name);
			const exports = (names: string[]) => names.map((name) => `export ${name}=...`);
			if (urls.length) block("profile:url", `${urls.join(" + ")} unset`, exports(urls));
			if (keys.some((key) => key.startsWith("ROBO_PI_LOGIN_")))
				block("profile:key", "ChatGPT login unavailable", ["Reconnect in Models or run robo-pi login"], true);
			else if (keys.length) block("profile:key", `${keys.join(" + ")} unset`, exports(keys), true);
		}
		if (inventory && form.skillReading === "required_before_first_action") {
			if (readableSkills(form, inventory)) passed.push("reading has a readable entry");
			else
				block("skillReading", "Reading is required but no Skill is readable", [
					"Turn General skills on, add a Skill, or set Reading to on demand",
				]);
		}
	}
	form.skillDirs.forEach((dir, index) => {
		mustExist(`skillDirs:${index}`, dir, "Skill folder", ["Remove it, or point it at a folder with SKILL.md"]);
	});
	form.toolDirs.forEach((dir, index) => {
		mustExist(`toolDirs:${index}`, dir, "Tool bundle", ["Remove it, or point it at a folder with tools.py"]);
	});
	for (const check of doctorChecks(workspace, "live")) {
		if (check.status !== "fail" || check.id === "efe_root") continue;
		block(`doctor:${check.id}`, `${check.label}: ${check.detail}`, check.fix ?? [], true);
	}
	return { blockers, passed, pending };
}
