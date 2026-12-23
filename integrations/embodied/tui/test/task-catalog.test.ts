import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initialForm, runArgs } from "../data/newrun.ts";
import { scanEfeTasks, searchTasks } from "../data/task-catalog.ts";
import { emptyWorkspace, type Workspace } from "../data/workspace.ts";
import { createKeybindings } from "../keybindings.ts";
import { chooseEfeTask, initialNewRunState, type NewRunState, renderNewRun, updateNewRun } from "../screens/newrun.ts";
import { createTheme } from "../theme/palette.ts";

const keys = createKeybindings();
const enter = "\r";
const down = "\x1b[B";
const right = "\x1b[C";
const esc = "\x1b";
const standard = "metaworldplus-reach-i00-standard";
const realtime = "metaworldplus-reach-i00-standard-realtime";
const kitchen = "robocasa365-kitchen-standard";

function checkout(t: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "efe with spaces-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	function task(suite: string, id: string) {
		const dir = join(root, "tasks", suite, id);
		mkdirSync(join(dir, "environment"), { recursive: true });
		for (const name of [
			"task.toml",
			"DIGEST",
			"instruction.md",
			"environment/Dockerfile",
			"environment/docker-compose.yaml",
		]) {
			writeFileSync(join(dir, name), "");
		}
		return dir;
	}
	task("metaworldplus", standard);
	task("metaworldplus", realtime);
	task("robocasa365", kitchen);
	const image = join(root, "agent-image.json");
	writeFileSync(image, "{}");
	const profilesPath = join(root, "models.json");
	writeFileSync(profilesPath, JSON.stringify({ "my-model": { model: "deployment", key_env: "TEST_MODEL_KEY" } }));
	const workspace: Workspace = {
		...emptyWorkspace(),
		location: root,
		profilesPath,
		configuredKeys: ["TEST_MODEL_KEY"],
		environment: { EFE_ROOT: root, ROBO_PI_AGENT_IMAGE: image },
	};
	workspace.selection.profile = "my-model";
	const press = (state: NewRunState, ...events: string[]) =>
		events.reduce((current, event) => {
			const result = updateNewRun(workspace, current, event, keys, undefined);
			assert.ok(result?.kind === "state", `Unexpected ${result?.kind} while choosing a task`);
			return result.state;
		}, state);
	const screen = (state: NewRunState, width = 120) => {
		const frame = renderNewRun(workspace, state, {
			theme: createTheme("dark", "truecolor"),
			keys,
			width,
			height: 30,
			images: "text",
		});
		return stripVTControlCharacters(frame.lines.join("\n"));
	};
	return { root, task, workspace, press, screen };
}

test("EFE catalog skips unsupported, incomplete and ambiguous tasks and separates timing modes", (t) => {
	const { root, task } = checkout(t);
	task("metaworldplus", "private-privileged");
	task("alpha", "ambiguous-standard");
	task("beta", "ambiguous-standard");
	rmSync(join(task("beta", "broken-standard"), "environment/Dockerfile"));
	const tasks = scanEfeTasks(root);
	assert.deepEqual(
		tasks.map((task) => task.id),
		[standard, realtime, kitchen],
	);
	assert.deepEqual(
		searchTasks(tasks, "", "Reach STANDARD").map((task) => task.id),
		[standard],
	);
	assert.deepEqual(
		searchTasks(tasks, "metaworldplus", "realtime").map((task) => task.id),
		[realtime],
	);
	assert.deepEqual(searchTasks(tasks, "metaworldplus", "kitchen"), []);
});

test("New run picks a real task before launching, keeps model selection and reloads only on reopening", (t) => {
	const { workspace, task, press, screen } = checkout(t);
	const form = initialForm(workspace);
	const initial = initialNewRunState(form);
	assert.match(screen(initial), /choose EFE task/);
	const picker = press(initial, enter);
	assert.match(screen(picker), /1 of 3/);
	task("custom", "custom-new-standard");
	const found = press(picker, right, ..."reach", down);
	assert.match(screen(found), /2 of 2/);
	assert.equal(found.picker?.benchmark, "metaworldplus");
	const selected = press(found, enter);
	assert.deepEqual(selected.form.tasks, [realtime]);
	assert.equal(selected.form.profile, "my-model");
	assert.equal(selected.picker, null);
	assert.equal(selected.run, null);
	assert.match(screen(press(selected, "/")), /of 4/);
	const replaced = press(selected, "e", ..."kitchen", enter);
	assert.deepEqual(replaced.form.tasks, [kitchen]);
	const launch = updateNewRun(workspace, replaced, enter, keys, undefined);
	assert.ok(launch?.kind === "launch");
	assert.deepEqual(runArgs(replaced.form).slice(1, 3), ["--task", kitchen]);
	workspace.environment = { ...workspace.environment, ROBO_PI_MANAGED: "1" };
	const running = screen(launch.state, 160);
	assert.match(running, /robo-pi watch/);
	assert.doesNotMatch(running, /bin\/robo-pi watch/);
});

test("batch appends distinct tasks and allows cancel, manual IDs and edits", (t) => {
	const { workspace, press, screen } = checkout(t);
	const initial = initialNewRunState(initialForm(workspace, "batch"));
	const first = press(initial, down, " ", enter);
	assert.deepEqual(first.form.tasks, [standard]);
	const next = press(first, "/");
	assert.deepEqual(
		next.picker?.tasks.map((task) => task.id),
		[realtime, kitchen],
	);
	const second = press(next, down, enter);
	assert.deepEqual(second.form.tasks, [standard, kitchen]);
	const missing = press(second, "/", ..."missing", enter);
	assert.match(screen(missing), /No matches/);
	assert.deepEqual(press(missing, esc).form.tasks, second.form.tasks);
	const manual = press(missing, "\t", ..."-standard", enter);
	assert.deepEqual(manual.form.tasks, [standard, kitchen, "missing-standard"]);
});

test("Setup opens the same picker and scrolling keeps the selected task visible on a small terminal", (t) => {
	const { workspace, task, press, screen } = checkout(t);
	for (let i = 0; i < 30; i++) task("custom", `custom-reach-i${String(i).padStart(2, "0")}-standard`);
	const state = chooseEfeTask(workspace, initialNewRunState(initialForm(workspace)));
	const last = press(state, ..."custom", ...Array(32).fill(down));
	assert.match(screen(last, 78), /custom-reach-i29-standard/);
	assert.deepEqual(press(last, enter).form.tasks, ["custom-reach-i29-standard"]);
});

test("a missing EFE checkout points to setup and preserves manual task input", (t) => {
	const { workspace, press } = checkout(t);
	const initial = initialNewRunState({ ...initialForm(workspace), efeRoot: "not-installed" });
	const manual = press(initial, down, "e");
	assert.match(manual.message ?? "", /Home → Environments/);
	assert.deepEqual(press(manual, ...standard, enter).form.tasks, [standard]);
});
