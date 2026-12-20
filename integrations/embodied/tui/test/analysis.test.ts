import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { TrialWatcher } from "../data/live.ts";
import { checkForm, formProfiles, initialForm, runArgs } from "../data/newrun.ts";
import { scanRuns, summarizeRun } from "../data/runs.ts";
import { loadTrial } from "../data/trial.ts";
import { parseArgs, REPOSITORY_ROOT } from "../launch.ts";
import { formRows } from "../screens/newrun.ts";
import { fixtureWorkspace, visible } from "./helpers.ts";

function temp(t: TestContext) {
	const path = mkdtempSync(join(tmpdir(), "robo-pi-reports-"));
	t.after(() => rmSync(path, { recursive: true, force: true }));
	return path;
}

function save(path: string, value: unknown) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(value));
}

test("Runs, Watch, Replay and analyze agree on an invalid zero in a nested batch", (t) => {
	const runs = temp(t);
	const job = join(runs, "run-1/batch/reach");
	const trial = join(job, "jobs/reach/reach__a");
	save(join(job, "job.json"), {});
	save(join(job, "staged/agent/pi-embodied/harness-result.json"), { task: "ignore" });
	save(join(trial, "agent/pi-embodied/harness-result.json"), { task: "reach", termination: "agent_settled" });
	save(join(trial, "verifier/reward.txt"), 0);
	const watcher = new TrialWatcher(trial);
	t.after(() => watcher.dispose());
	assert.equal(watcher.refresh()?.trial?.outcome.status, "FAILED");
	save(join(trial, "result.json"), { exception_info: { exception_type: "SetupException" } });
	const expected = { status: "ERROR", reason: "SetupException", rawReward: 0 };
	assert.deepEqual(watcher.refresh()?.trial?.outcome, expected);
	const found = scanRuns(runs);
	assert.equal(found.length, 1);
	assert.deepEqual(found[0]?.outcome, expected);
	const replay = loadTrial(trial);
	assert.deepEqual(replay.outcome, expected);
	assert.equal(replay.reward, null);
	assert.equal(
		replay.steps.some((step) => step.kind === "verifier"),
		false,
	);
	const json = execFileSync(join(REPOSITORY_ROOT, "bin/robo-pi"), ["analyze", runs, "--json"], { encoding: "utf8" });
	const report = JSON.parse(json);
	assert.equal(report.summary.valid, 0);
	assert.equal(report.trials[0].status, expected.status);
	assert.equal(report.trials[0].reason, expected.reason);
	assert.equal(report.trials[0].reward, expected.rawReward);
});

test("A setup exception without any agent files is visible, and a missing verdict stays unscored", (t) => {
	const path = temp(t);
	save(join(path, "result.json"), { exception_info: { exception_type: "SetupException" } });
	assert.equal(summarizeRun(path)?.outcome?.status, "ERROR");
	assert.equal(loadTrial(path).kind, "trial");
	save(join(path, "result.json"), { trial_name: "reach" });
	save(join(path, "verifier/reward.json"), { reward: 0, no_verdict: 1 });
	assert.equal(loadTrial(path).outcome.status, "UNSCORED");
	assert.equal(summarizeRun(path)?.reward, null);
});

test("Profiles file drives New run choices and preflight, even for names that match built-ins", (t) => {
	const dir = temp(t);
	const file = join(dir, "my models.json");
	save(file, {
		astra: { model: "alpha", key_env: "CUSTOM_KEY", url_env: "CUSTOM_URL" },
		other: { model: "beta", key_env: "TEST_KEY" },
	});
	const options = parseArgs(["run", "--profiles", file], {});
	assert.equal(options.profiles, file);
	assert.equal(parseArgs(["run"], { ROBO_PI_PROFILES: file }).profiles, file);
	const workspace = { ...fixtureWorkspace(), location: dir, profilesPath: options.profiles };
	const form = { ...initialForm(workspace), profile: "astra" };
	const probe = { exists: () => true, home: dir, env: { CUSTOM_URL: "private-value" } };
	const profiles = formProfiles(form, workspace, probe);
	assert.deepEqual(profiles.items[0]?.missing, ["CUSTOM_KEY"]);
	assert.ok(!JSON.stringify(profiles).includes("private-value"));
	const choice = formRows(form, workspace, []).find((r) => r.id === "profile");
	assert.ok(choice?.kind === "choice");
	assert.deepEqual(
		choice.options.map((o) => o.value),
		["", "astra", "other"],
	);
	const checks = checkForm(form, workspace, probe);
	assert.equal(checks.blockers.find((b) => b.id === "profile:key")?.live, true);
	assert.equal(
		checks.blockers.some((b) => b.id === "profile:url"),
		false,
	);
	assert.ok(checkForm(form, workspace, { ...probe, env: {} }).blockers.some((b) => b.id === "profile:url" && !b.live));
	const args = runArgs(form);
	assert.equal(args[args.indexOf("--profiles") + 1], "my models.json");
	assert.equal(args[args.indexOf("--profile") + 1], "astra");
	save(file, {});
	assert.ok(checkForm(form, workspace, probe).blockers.some((b) => b.id === "profiles"));
});

test("replay demo opens the real bundled trial without launching a job", (t) => {
	const out = execFileSync(join(REPOSITORY_ROOT, "bin/robo-pi"), ["replay", "demo", "--print", "--images", "text"], {
		cwd: temp(t),
		encoding: "utf8",
	});
	assert.match(visible(out), /c3_3a|retrieve-meat/i);
});
