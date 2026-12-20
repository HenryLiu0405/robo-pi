import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { newRunModel, renderApp, update } from "../app.ts";
import { hang } from "../components/text.ts";
import { pythonCandidates } from "../data/doctor.ts";
import {
	checkForm,
	commandPlan,
	displayPath,
	expandArgument,
	initialForm,
	type Probe,
	type RunForm,
	runArgs,
	shellLines,
	shellQuote,
} from "../data/newrun.ts";
import { appendOutput, type RunExit, startRun } from "../data/process.ts";
import { emptySelection } from "../data/selection.ts";
import { loadTrial } from "../data/trial.ts";
import type { Workspace } from "../data/workspace.ts";
import { createKeybindings } from "../keybindings.ts";
import { EMBODIED_DIRECTORY, openScreen, parseArgs, REPOSITORY_ROOT } from "../launch.ts";
import { initialNewRunState, type NewRunState, startProgress, updateNewRun } from "../screens/newrun.ts";
import { createTheme } from "../theme/palette.ts";
import { FIXTURES, fixtureWorkspace, visible } from "./helpers.ts";

const keys = createKeybindings();
const KEY = { up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", enter: "\r", escape: "\x1b", tab: "\t", erase: "\x7f" };
const NOW = new Date(2026, 11, 3, 10, 15, 0);
/** Files in the checkout exist; nothing else does, and no variable is set. */
const probe: Probe = { exists: existsSync, env: {}, home: "/home/robo" };

function workspace(): Workspace {
	return { ...fixtureWorkspace(), location: REPOSITORY_ROOT };
}

async function localForm(...args: string[]): Promise<RunForm> {
	const options = parseArgs(["run", "local", ...args]);
	options.inventory = join(FIXTURES, "inventory/default.json");
	options.doctorReport = join(FIXTURES, "doctor/macbook-pro.json");
	options.runs = join(FIXTURES, "trials");
	const terminal = { images: null, trueColor: true, hyperlinks: true };
	const { model } = await openScreen(options, terminal, "text", REPOSITORY_ROOT);
	assert.ok(model.route.screen === "newrun");
	return model.route.state.form;
}

/** Every flag of prepare set away from its default, so a missing or renamed flag shows up. */
function fullForm(kind: RunForm["kind"], trialKind: RunForm["trialKind"]): RunForm {
	return {
		...initialForm(workspace(), kind, NOW),
		tasks: ["metaworldplus-reach-i00-standard", "metaworldplus-assembly-i00-standard"],
		trialKind,
		snapshot: trialKind === "regression" ? "frozen/manifest.json" : "",
		executionMode: trialKind === "regression" ? "native" : "repl",
		profiles: "custom/models.json",
		profile: "gemini",
		generalSkills: "off",
		skillDirs: ["skills/reach-feedback"],
		skillReading: "on_demand",
		includeSkills: ["grasp-transport"],
		excludeSkills: ["verify-the-lift"],
		replaceSkills: ["skills/replacement"],
		officialTools: "off",
		toolDirs: ["tools/policies"],
		includeTools: ["solve_ik"],
		excludeTools: ["demo_vla"],
		replaceTools: ["demo_rl"],
		toolHosts: ["policy.internal:8080"],
		environment: "docker",
		efeRoot: "/efe",
		agentImage: "runs/image/agent-image.json",
		output: "runs/reach",
		transparentEgress: true,
		sam3Url: "http://sam3:8000",
		sam3Root: "sam3",
		observation: "examples/observation.json",
		code: 'import json\nprint(robot.call("demo_rl", {"goal": [0, 1, 2]})["value"])\nprint(\'it\'s fine\')',
		localTools: ["examples/policies", "examples/more"],
		localOutput: "runs/local",
	};
}

/** A Python that can import pi_embodied from integrations/embodied, or null when this machine has none. */
function findPython(): string | null {
	for (const python of pythonCandidates()) {
		const result = spawnSync(python, ["-c", "import pi_embodied.__main__"], { cwd: EMBODIED_DIRECTORY });
		if (result.status === 0) return python;
	}
	return null;
}

const PARSED = [
	"import argparse, json, sys",
	"from pi_embodied import __main__ as cli",
	"original = argparse.ArgumentParser.parse_args",
	"def parse(self, args=None, namespace=None):",
	"    print(json.dumps(vars(original(self, args, namespace)), default=str))",
	"    raise SystemExit(0)",
	"argparse.ArgumentParser.parse_args = parse",
	"sys.argv = ['pi_embodied', *sys.argv[1:]]",
	"cli.main()",
].join("\n");

const FLAGS = [
	"import argparse, json",
	"from pi_embodied import __main__ as cli",
	"def parse(self, args=None, namespace=None):",
	"    sub = next(a for a in self._actions if isinstance(a, argparse._SubParsersAction))",
	"    names = ('prepare', 'batch', 'local')",
	"    print(json.dumps({n: sorted(o for a in sub.choices[n]._actions for o in a.option_strings) for n in names}))",
	"    raise SystemExit(0)",
	"argparse.ArgumentParser.parse_args = parse",
	"cli.main()",
].join("\n");

function python(script: string, args: readonly string[], interpreter: string): unknown {
	const result = spawnSync(interpreter, ["-c", script, ...args], { cwd: EMBODIED_DIRECTORY, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	return JSON.parse(result.stdout);
}

describe("new run command", () => {
	it("uses the requested local bundles and falls back to the example only without a selection", async () => {
		const form = await localForm("--tool", "./my tools", "--tool", "more");
		const args = runArgs(form);
		assert.deepEqual(
			args.filter((_, i) => args[i - 1] === "--tool"),
			["my tools", "more"],
		);
		assert.deepEqual((await localForm()).localTools, ["integrations/embodied/examples/policies"]);

		const base = workspace();
		base.selection.tools.bundles.push("chosen");
		assert.deepEqual(initialForm(base, "local", NOW).localTools, ["chosen"]);
		assert.ok(base.inventory.status === "ready");
		base.inventory.value.tools.selection.bundles.push("passed", "chosen");
		assert.deepEqual(initialForm(base, "local", NOW).localTools, ["passed", "chosen"]);
	});

	it("builds prepare with the Harbor follow-up and prepare-only without it", () => {
		const form = { ...initialForm(workspace(), "prepare", NOW), tasks: ["metaworldplus-reach-i00-standard"] };
		const plan = commandPlan(form);
		assert.equal(plan.length, 2);
		assert.deepEqual(plan[0]!.args.slice(0, 5), [
			"-m",
			"pi_embodied",
			"prepare",
			"--task",
			"metaworldplus-reach-i00-standard",
		]);
		assert.deepEqual(plan[1], {
			program: "harbor",
			args: ["run", "--yes", "--config", "integrations/embodied/tui/fixtures/trials/run-2026-12-03-101500/job.json"],
		});
		assert.equal(commandPlan(form, true).length, 1);
		assert.ok(!commandPlan(form, true)[0]!.args.includes("--prepare-only"));
	});

	it("adds --prepare-only to a batch and keeps every task", () => {
		const form = fullForm("batch", "evaluation");
		const args = runArgs(form, true);
		assert.deepEqual(
			args.filter((_, index) => args[index - 1] === "--task"),
			form.tasks,
		);
		assert.equal(args.at(-1), "--prepare-only");
		assert.equal(commandPlan(form, false).length, 1, "batch runs Harbor itself");
	});

	it("leaves out the profile in regression and defaults everywhere", () => {
		const regression = runArgs(fullForm("prepare", "regression"));
		assert.ok(!regression.includes("--profile") && !regression.includes("--profiles"));
		assert.ok(regression.includes("--snapshot"));
		const defaults = runArgs({ ...initialForm(workspace(), "prepare", NOW), tasks: ["a-standard"] });
		for (const flag of [
			"--trial-kind",
			"--general-skills",
			"--skill-reading",
			"--official-tools",
			"--transparent-egress",
		])
			assert.ok(!defaults.includes(flag), flag);
	});

	it("previews one flag per line and quotes only what the shell would change", () => {
		assert.equal(shellQuote("runs/a.json"), "runs/a.json");
		assert.equal(shellQuote("$EFE_ROOT"), "$EFE_ROOT");
		assert.equal(shellQuote("~/runs/x"), "~/runs/x");
		assert.equal(shellQuote("it's here"), "'it'\\''s here'");
		const lines = shellLines(commandPlan(fullForm("local", "evaluation"))[0]!);
		assert.equal(lines[0], "python -m pi_embodied local \\");
		assert.equal(lines[1], "    --tool examples/policies \\");
		assert.ok(lines.some((line) => line.startsWith("    --code 'import json")));
		assert.equal(lines.at(-1), "    --output runs/local");
	});

	it("expands ~/ and $NAME like the shell, and names an unset variable", () => {
		assert.deepEqual(expandArgument("$EFE_ROOT/tasks", { EFE_ROOT: "/efe" }), { value: "/efe/tasks", unset: null });
		assert.deepEqual(expandArgument("$EFE_ROOT", {}), { value: "$EFE_ROOT", unset: "EFE_ROOT" });
		assert.equal(expandArgument("~/runs", {}, "/home/robo").value, "/home/robo/runs");
		assert.equal(displayPath("/home/robo/.robo-pi/runs/x", "/elsewhere", "/home/robo"), "~/.robo-pi/runs/x");
	});

	it("fills the form from the Library selection", () => {
		const base = workspace();
		const selection = emptySelection();
		selection.profile = "gemini";
		selection.skills.include.push("grasp-transport");
		selection.skills.exclude.push("verify-the-lift");
		selection.tools.bundles.push("integrations/embodied/examples/policies");
		selection.tools.exclude.push("demo_vla");
		const form = initialForm({ ...base, selection }, "batch", NOW);
		assert.equal(form.profile, "gemini");
		assert.deepEqual(form.includeSkills, ["grasp-transport"]);
		assert.deepEqual(form.excludeSkills, ["verify-the-lift"]);
		assert.deepEqual(form.toolDirs, ["integrations/embodied/examples/policies"]);
		assert.deepEqual(form.excludeTools, ["demo_vla"]);
		assert.deepEqual(form.skillDirs, ["integrations/embodied/examples/reach-feedback"], "listed --skill bundle");
	});
});

describe("new run checks", () => {
	it("splits live-run blockers from staging blockers, each with a fix and no values", () => {
		const form = { ...fullForm("prepare", "evaluation"), profiles: "", generalSkills: "on" as const };
		const { blockers } = checkForm(form, workspace(), { ...probe, env: { GEMINI_API_KEY: "secret-value" } });
		const byId = new Map(blockers.map((blocker) => [blocker.id, blocker]));
		assert.equal(byId.get("doctor:container")?.live, true);
		assert.deepEqual(byId.get("doctor:container")?.fix, ["brew install --cask docker", "open -a Docker"]);
		assert.equal(byId.get("profile:key")?.label, "GEMINI_API_KEY unset", "from the inventory, not this shell");
		assert.equal(byId.get("profile:key")?.live, true);
		assert.equal(byId.get("agentImage")?.live, false);
		for (const blocker of blockers) assert.ok(blocker.fix.length, blocker.id);
		assert.ok(!JSON.stringify(blockers).includes("secret-value"));
	});

	it("blocks regression without a snapshot and required reading with nothing readable", () => {
		const regression = { ...initialForm(workspace(), "prepare", NOW), trialKind: "regression" as const };
		assert.ok(checkForm(regression, workspace(), probe).blockers.some((blocker) => blocker.id === "snapshot"));
		const unreadable = {
			...initialForm(workspace(), "prepare", NOW),
			generalSkills: "off" as const,
			skillDirs: [],
		};
		const blocked = checkForm(unreadable, workspace(), probe).blockers.find((b) => b.id === "skillReading");
		assert.ok(blocked && !blocked.live);
		const onDemand = { ...unreadable, skillReading: "on_demand" as const };
		assert.ok(!checkForm(onDemand, workspace(), probe).blockers.some((b) => b.id === "skillReading"));
	});

	it("needs a fresh output directory", () => {
		const form = { ...initialForm(workspace(), "local", NOW), localOutput: "integrations/embodied/tui" };
		const checks = checkForm(form, workspace(), probe);
		assert.ok(checks.blockers.some((blocker) => blocker.id === "localOutput"));
		const fresh = checkForm(initialForm(workspace(), "local", NOW), workspace(), probe);
		assert.deepEqual(fresh.blockers, [], "the recorded cell demo is ready on a checkout");
		assert.ok(fresh.passed.includes("fresh output directory"));
	});

	it("keeps p prepare only available when only live blockers remain", () => {
		const ready: Probe = {
			exists: (path) => existsSync(path) || !path.includes("run-"),
			env: { EFE_ROOT: "/efe" },
			home: "/home/robo",
		};
		const base = initialForm(workspace(), "prepare", NOW);
		const state = initialNewRunState({ ...base, tasks: ["metaworldplus-reach-i00-standard"], profile: "gemini" });
		const run = updateNewRun(workspace(), state, KEY.enter, keys, undefined, ready);
		assert.equal(run?.kind, "state");
		assert.match(run?.kind === "state" ? (run.state.message ?? "") : "", /p prepare only still works/);
		const prepare = updateNewRun(workspace(), state, "p", keys, undefined, ready);
		assert.equal(prepare?.kind, "launch");
		assert.equal(prepare?.kind === "launch" ? prepare.state.run?.steps.length : 0, 1);
	});
});

describe("new run keys", () => {
	const press = (state: NewRunState, ...data: string[]) =>
		data.reduce((current, key) => {
			const result = updateNewRun(workspace(), current, key, keys, undefined, probe);
			return result && "state" in result ? result.state : current;
		}, state);

	it("adds, edits and removes a task", () => {
		let state = initialNewRunState(initialForm(workspace(), "batch", NOW));
		state = press(state, KEY.down, "e", ..."reach-standard", KEY.enter);
		assert.deepEqual(state.form.tasks, ["reach-standard"]);
		state = press(state, "e", ..."b-standard", KEY.enter);
		assert.deepEqual(state.form.tasks, ["reach-standard", "b-standard"]);
		state = press(state, KEY.up, KEY.erase);
		assert.deepEqual(state.form.tasks, ["reach-standard"]);
		state = press(state, "e", KEY.erase, KEY.erase, KEY.escape);
		assert.deepEqual(state.form.tasks, ["reach-standard"], "esc cancels the edit");
	});

	it("chooses with left and right and opens advanced groups", () => {
		let state = initialNewRunState(initialForm(workspace(), "prepare", NOW));
		state = press(state, KEY.right);
		assert.equal(state.form.kind, "batch");
		state = press(state, KEY.right);
		assert.equal(state.form.kind, "local");
		state = { ...initialNewRunState(initialForm(workspace(), "prepare", NOW)), selected: "fold:grounding" };
		state = press(state, " ", KEY.down, "e", ..."http://sam3:8000", KEY.enter);
		assert.equal(state.form.sam3Url, "http://sam3:8000");
		assert.ok(runArgs(state.form).includes("--sam3-url"));
	});

	it("asks before ctrl+c stops a running command", () => {
		const form = initialForm(workspace(), "local", NOW);
		const state = { ...initialNewRunState(form), run: startProgress(form, false) };
		const asked = updateNewRun(workspace(), state, "\x03", keys, undefined, probe);
		assert.equal(asked?.kind, "state");
		const confirm = asked?.kind === "state" ? asked.state : state;
		assert.equal(confirm.run?.confirmStop, true);
		assert.equal(updateNewRun(workspace(), confirm, KEY.escape, keys, undefined, probe)?.kind, "state");
		const stop = updateNewRun(workspace(), confirm, "\x03", keys, undefined, probe);
		assert.equal(stop?.kind, "stop");
		assert.equal(
			update({ route: { screen: "newrun", state: confirm }, overlay: null, workspace: workspace() }, "\x03", keys)
				.effect,
			"stop",
		);
	});

	it("opens from Home and from the Library with n", () => {
		const home = update(
			{ ...newRunModel(workspace()), route: { screen: "home", state: { selected: 0, message: null } } },
			"n",
			keys,
		);
		assert.equal(home.model.route.screen, "newrun");
		const library = update(
			{
				route: {
					screen: "library",
					state: {
						tab: "skills",
						selected: { skills: null, tools: null, models: null, runs: null },
						filter: "",
						filtering: false,
						focus: "list",
						detailScroll: 0,
						message: null,
					},
				},
				overlay: null,
				workspace: workspace(),
			},
			"n",
			keys,
		);
		assert.equal(library.model.route.screen, "newrun");
		assert.equal(update(library.model, KEY.escape, keys).model.route.screen, "library", "esc goes back");
	});
});

describe("new run output", () => {
	it("keeps the open line, honors carriage returns and drops escape codes", () => {
		let lines = appendOutput([], "one\ntw");
		lines = appendOutput(lines, "o\nprogress 10%\rprogress 90%");
		lines = appendOutput(lines, "\x1b[31mred\x1b[0m\n");
		assert.deepEqual(lines, ["one", "two", "progress 90%red", ""]);
	});
});

describe("new run steps pane", () => {
	it("breaks a long path after a slash, never inside a folder name", () => {
		const rows = hang("--skill integrations/embodied/examples/reach-feedback", 40, "      ");
		assert.deepEqual(rows, ["--skill", "      integrations/embodied/examples/", "      reach-feedback"]);
	});

	/** The Steps side pane of a Harbor run, as text. */
	function harborRun(exit: RunExit | null): string {
		const model = newRunModel(workspace(), "prepare", NOW);
		if (model.route.screen !== "newrun") throw new Error("not the new run screen");
		model.route.state.form.tasks = ["metaworldplus-reach-i00-standard"];
		model.route.state.run = { ...startProgress(model.route.state.form, false), exit };
		const frame = renderApp(model, {
			theme: createTheme("dark"),
			keys,
			width: 140,
			height: 44,
			images: "text",
			probe,
		});
		return frame.lines.map(visible).join("\n");
	}

	it("offers Watch it live only while Harbor runs", () => {
		assert.match(harborRun(null), /WATCH IT LIVE[\s\S]*bin\/robo-pi watch/);
		assert.doesNotMatch(harborRun({ code: 0, signal: null, error: null }), /WATCH IT LIVE|robo-pi watch/);
	});
});

describe("new run against pi_embodied", () => {
	const interpreter = findPython();
	const skip = interpreter ? false : "no Python that imports pi_embodied (set ROBO_PI_PYTHON)";

	it("emits exactly the flags argparse defines", { skip }, () => {
		const defined = python(FLAGS, [], interpreter!) as Record<string, string[]>;
		const emitted = (forms: RunForm[], prepareOnly: boolean) =>
			new Set(forms.flatMap((form) => runArgs(form, prepareOnly).filter((arg) => arg.startsWith("--"))));
		const stage = [fullForm("prepare", "evaluation"), fullForm("prepare", "regression")];
		const cases: [string, Set<string>][] = [
			["prepare", emitted(stage, false)],
			[
				"batch",
				emitted(
					stage.map((form) => ({ ...form, kind: "batch" as const })),
					true,
				),
			],
			["local", emitted([fullForm("local", "evaluation")], false)],
		];
		for (const [command, flags] of cases) {
			assert.deepEqual([...flags, "--help", "-h"].sort(), defined[command], command);
		}
	});

	it("round-trips every field through argparse", { skip }, () => {
		const form = fullForm("batch", "evaluation");
		const parsed = python(PARSED, runArgs(form, true), interpreter!) as Record<string, unknown>;
		assert.deepEqual(parsed, {
			command: "batch",
			efe_root: form.efeRoot,
			output: form.output,
			agent_image: form.agentImage,
			profiles: form.profiles,
			profile: form.profile,
			trial_kind: "evaluation",
			execution_mode: "repl",
			snapshot: null,
			general_skills: "off",
			skill_dirs: form.skillDirs,
			skill_reading: "on_demand",
			include_skill: form.includeSkills,
			exclude_skill: form.excludeSkills,
			replace_skill: form.replaceSkills,
			tool_dirs: form.toolDirs,
			official_tools: "off",
			include_tool: form.includeTools,
			exclude_tool: form.excludeTools,
			replace_tool: form.replaceTools,
			tool_host: form.toolHosts,
			environment: "docker",
			sam3_root: form.sam3Root,
			sam3_url: form.sam3Url,
			transparent_egress: true,
			task: form.tasks,
			prepare_only: true,
		});
		const regression = fullForm("prepare", "regression");
		const single = python(PARSED, runArgs(regression), interpreter!) as Record<string, unknown>;
		assert.equal(single.task, regression.tasks[0]);
		assert.equal(single.trial_kind, "regression");
		assert.equal(single.snapshot, regression.snapshot);
		assert.equal(single.profile, null);
		const local = fullForm("local", "evaluation");
		assert.deepEqual(python(PARSED, runArgs(local), interpreter!), {
			command: "local",
			tool: local.localTools,
			observation: local.observation,
			code: local.code,
			output: local.localOutput,
		});
	});

	it("runs the recorded-cell demo and leaves a replayable trial", { skip, timeout: 120_000 }, async () => {
		const scratch = mkdtempSync(join(tmpdir(), "robo-pi-newrun-"));
		try {
			const form = { ...initialForm(workspace(), "local", NOW), localOutput: join(scratch, "cell") };
			const output: string[] = [];
			const exit = await new Promise<RunExit>((resolve) => {
				startRun(
					commandPlan(form),
					{ cwd: REPOSITORY_ROOT, root: REPOSITORY_ROOT, env: { ...process.env, ROBO_PI_PYTHON: interpreter! } },
					{ output: (text) => output.push(text), step: () => {}, exit: resolve },
				);
			});
			assert.deepEqual(exit, { code: 0, signal: null, error: null }, output.join(""));
			assert.match(output.join(""), /0\.66168.*1\.0.*-0\.79567/);
			const trial = loadTrial(form.localOutput);
			assert.equal(trial.cells.length, 1);
			assert.ok(existsSync(join(form.localOutput, "tools.json")));
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});

	it("passes the selected recording to the selected bundle and reports Tool errors", { skip }, async () => {
		const scratch = mkdtempSync(join(tmpdir(), "robo-pi-local-"));
		try {
			const bundle = join(scratch, "custom");
			cpSync(join(EMBODIED_DIRECTORY, "examples/policies"), bundle, { recursive: true });
			const form = await localForm("--tool", bundle);
			form.observation = join(scratch, "at-goal.json");
			form.localOutput = join(scratch, "success");
			const obs = { position: [1, 2, 3], goal: [1, 2, 3] };
			writeFileSync(form.observation, JSON.stringify(obs));
			const run = () =>
				spawnSync(interpreter!, ["-m", "pi_embodied", ...runArgs(form)], {
					cwd: REPOSITORY_ROOT,
					encoding: "utf8",
					env: { ...process.env, PYTHONPATH: EMBODIED_DIRECTORY },
				});
			const result = run();
			assert.equal(result.status, 0, result.stderr);
			const [call] = loadTrial(form.localOutput).cells[0]!.toolCalls;
			assert.ok(call);
			assert.equal(call.source, "external:custom");
			assert.deepEqual(call.arguments, obs);
			assert.deepEqual(call.outputValue, { action_type: "ee_delta", actions: [[0, 0, 0, 0]] });

			form.localOutput = join(scratch, "failure");
			form.code = 'bad = robot.call("demo_rl", {"position": [1, 2], "goal": [1, 2, 3]})';
			const failure = run();
			assert.equal(failure.status, 1);
			assert.match(failure.stderr, /demo_rl/);
			const cell = loadTrial(form.localOutput).cells[0]!;
			assert.equal(cell.status, "completed");
			assert.equal(cell.tools.demo_rl?.errors, 1);
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});
});
