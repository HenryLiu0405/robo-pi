import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { type AppModel, homeModel, libraryModel, renderApp, update } from "../app.ts";
import { formatClock, formatSeconds, formatTokens } from "../components/text.ts";
import { loadInventory } from "../data/inventory.ts";
import { scanRuns, summarizeRun } from "../data/runs.ts";
import {
	emptySelection,
	methodState,
	selectionFlags,
	skillCounts,
	toggleGroup,
	toggleMethod,
	toggleProfile,
	toggleTool,
	toolSelected,
} from "../data/selection.ts";
import { workspaceLabel } from "../data/workspace.ts";
import { createKeybindings } from "../keybindings.ts";
import { homeItems } from "../screens/home.ts";
import { currentRow, libraryRows } from "../screens/library.ts";
import { createTheme } from "../theme/palette.ts";
import { FIXTURES, fixtureWorkspace, visible } from "./helpers.ts";

const keys = createKeybindings();
const KEY = { up: "\x1b[A", down: "\x1b[B", enter: "\r", escape: "\x1b", tab: "\t", space: " ", backspace: "\x7f" };

function press(model: AppModel, ...inputs: string[]): ReturnType<typeof update> {
	let result: ReturnType<typeof update> = { model, effect: "none" };
	for (const input of inputs) result = update(result.model, input, keys);
	return result;
}

describe("number formatting", () => {
	it("keeps token counts to three figures", () => {
		assert.deepEqual([950, 1000, 1500, 12_345, 123_456, 999_499, 999_500, 3_587_300, 12_000_000].map(formatTokens), [
			"950",
			"1k",
			"1.5k",
			"12.3k",
			"123k",
			"999k",
			"1M",
			"3.59M",
			"12M",
		]);
	});

	it("rolls seconds into minutes and hours", () => {
		assert.deepEqual([0.05, 5, 9.96, 42, 59.6, 61, 3700].map(formatSeconds), [
			"<0.1 s",
			"5.0 s",
			"10 s",
			"42 s",
			"1:00",
			"1:01",
			"1:01:40",
		]);
		assert.equal(formatClock(3725), "1:02:05");
	});
});

describe("inventory fixture", () => {
	const inventory = loadInventory(join(FIXTURES, "inventory/default.json"));

	it("lists 35 methods in 8 groups, the example bundles and four profiles", () => {
		assert.equal(
			inventory.skills.groups.reduce((sum, group) => sum + group.methods.length, 0),
			35,
		);
		assert.equal(inventory.skills.groups.length, 8);
		assert.deepEqual(
			inventory.skills.bundles.map((bundle) => bundle.name),
			["reach-feedback"],
		);
		assert.equal(inventory.tools.items.filter((tool) => tool.source === "official").length, 22);
		assert.deepEqual(
			inventory.profiles.items.map((profile) => profile.name),
			["astra", "sol", "terra", "gemini"],
		);
	});
});

describe("run selection", () => {
	const inventory = loadInventory(join(FIXTURES, "inventory/default.json"));
	const grasp = inventory.skills.groups.find((group) => group.name === "grasp-transport")!;

	it("excludes and restores a method and a group as prepare flags", () => {
		let selection = toggleMethod(emptySelection(), grasp, "verify-the-lift");
		assert.equal(methodState(selection, grasp, "verify-the-lift"), "excluded");
		assert.deepEqual(selectionFlags(selection), ["--exclude-skill verify-the-lift"]);
		selection = toggleGroup(selection, grasp);
		assert.deepEqual(selection.skills.exclude, ["grasp-transport"]);
		assert.equal(methodState(selection, grasp, "handover"), "group excluded");
		assert.deepEqual(skillCounts(inventory, selection), { readable: 31, excluded: 5 });
		selection = toggleGroup(selection, grasp);
		assert.deepEqual(selection.skills, { include: [], exclude: [] });
	});

	it("excludes an official Tool by name and loads an example Tool with its bundle", () => {
		const solve = inventory.tools.items.find((tool) => tool.name === "solve_ik")!;
		const demo = inventory.tools.items.find((tool) => tool.name === "demo_rl")!;
		let selection = toggleTool(emptySelection(), solve);
		assert.equal(toolSelected(selection, solve), false);
		assert.equal(toolSelected(selection, demo), false);
		selection = toggleTool(selection, demo);
		assert.equal(toolSelected(selection, demo), true);
		selection = toggleProfile(selection, "gemini");
		assert.deepEqual(selectionFlags(selection), [
			"--profile gemini",
			"--tool integrations/embodied/examples/policies",
			"--exclude-tool solve_ik",
		]);
	});
});

describe("runs directory", () => {
	it("finds Harbor trials and local runs and reads them without parsing sessions", () => {
		const runs = scanRuns(join(FIXTURES, "trials"));
		assert.deepEqual(runs.map((run) => run.name).sort(), [
			"c3_3a-retrieve-meat",
			"local-demo-rl",
			"synthetic-proposal-chain",
		]);
		const real = runs.find((run) => run.name === "c3_3a-retrieve-meat")!;
		assert.equal(real.kind, "trial");
		assert.equal(real.model, "gemini-4-argon");
		assert.equal(real.reward, 1);
		assert.equal(real.cells, 66);
		assert.equal(real.started, "2026-11-25");
		assert.equal(summarizeRun(join(FIXTURES, "trials/local-demo-rl"))?.kind, "local");
		assert.equal(summarizeRun(FIXTURES), null);
	});

	it("returns nothing for a folder that does not exist", () => {
		assert.deepEqual(scanRuns(join(FIXTURES, "no-such-folder")), []);
	});
});

describe("home keys", () => {
	const workspace = fixtureWorkspace();

	it("moves the selection and opens the bundled trial", () => {
		const moved = press(homeModel(workspace), KEY.down, KEY.down, KEY.up);
		assert.equal(moved.model.route.screen === "home" && moved.model.route.state.selected, 1);
		const opened = press(homeModel(workspace), KEY.enter);
		assert.deepEqual(opened.open, { kind: "replay", path: workspace.demo!.path });
	});

	it("explains a disabled entry instead of opening it", () => {
		const live = homeItems(workspace).findIndex((item) => item.kind === "start" && item.id === "live");
		const result = press(homeModel(workspace), ...Array(live).fill(KEY.down), KEY.enter);
		assert.equal(result.open, undefined);
		assert.match(
			result.model.route.screen === "home" ? (result.model.route.state.message ?? "") : "",
			/not built yet/,
		);
	});

	it("opens the library and doctor, and back returns home before q exits", () => {
		const library = press(homeModel(workspace), "s");
		assert.equal(library.model.route.screen, "library");
		const back = press(library.model, "q");
		assert.equal(back.model.route.screen, "home");
		assert.equal(back.effect, "render");
		assert.equal(press(back.model, "q").effect, "exit");
		const doctor = press(homeModel(workspace), "d");
		assert.equal(
			doctor.model.route.screen === "doctor" && doctor.model.route.report?.host.name,
			"Leonardo的MacBook Pro",
		);
	});
});

describe("library keys", () => {
	const workspace = fixtureWorkspace();

	it("moves through the open group and toggles the selected method", () => {
		const model = press(libraryModel(workspace, "skills"), KEY.down).model;
		assert.equal(
			model.route.screen === "library" && model.route.state.selected.skills,
			"method:search-and-reacquire",
		);
		const toggled = press(model, KEY.space).model;
		assert.deepEqual(toggled.workspace?.selection.skills.exclude, ["search-and-reacquire"]);
	});

	it("filters while typing, keeps q as text, and clears with esc", () => {
		const typed = press(libraryModel(workspace, "skills"), "/", "l", "i", "f", "t", "q").model;
		assert.ok(typed.route.screen === "library");
		if (typed.route.screen !== "library") return;
		assert.equal(typed.route.state.filter, "liftq");
		const erased = press(typed, KEY.backspace).model;
		assert.ok(erased.route.screen === "library" && erased.route.state.filter === "lift");
		if (erased.route.screen !== "library") return;
		const rows = libraryRows(workspace, erased.route.state).filter((row) => row.kind === "method");
		assert.ok(rows.some((row) => row.id === "method:verify-the-lift"));
		const kept = press(erased, KEY.enter).model;
		assert.ok(kept.route.screen === "library" && !kept.route.state.filtering && kept.route.state.filter === "lift");
		const cleared = press(kept, KEY.escape).model;
		assert.ok(cleared.route.screen === "library" && cleared.route.state.filter === "");
		assert.equal(press(cleared, KEY.escape).effect, "exit");
	});

	it("tab moves to the next tab, enter opens the detail and esc returns to the list", () => {
		const tools = press(libraryModel(workspace, "skills"), KEY.tab).model;
		assert.ok(tools.route.screen === "library" && tools.route.state.tab === "tools");
		const detail = press(tools, KEY.enter).model;
		assert.ok(detail.route.screen === "library" && detail.route.state.focus === "detail");
		const list = press(detail, KEY.escape).model;
		assert.ok(list.route.screen === "library" && list.route.state.focus === "list");
	});

	it("opens a run in replay", () => {
		const runs = libraryModel(workspace, "runs");
		assert.ok(runs.route.screen === "library");
		if (runs.route.screen !== "library") return;
		const row = currentRow(workspace, runs.route.state);
		assert.deepEqual(press(runs, KEY.enter).open, { kind: "replay", path: row?.kind === "run" ? row.run.path : "" });
	});
});

describe("explicit loading, empty and error states", () => {
	const text = (model: AppModel) =>
		renderApp(model, { theme: createTheme("dark"), keys, width: 120, height: 36, images: "text" })
			.lines.map(visible)
			.join("\n");

	it("says what is still loading and where runs would come from", () => {
		const workspace = {
			...fixtureWorkspace(),
			inventory: { status: "loading" as const },
			doctor: { status: "loading" as const },
			runs: { directory: "/home/someone/.robo-pi/runs", source: "default" as const, exists: false, runs: [] },
		};
		const home = text(homeModel(workspace));
		assert.match(home, /checking this machine/);
		assert.match(home, /loading…/);
		assert.match(home, /No runs in ~\/\.robo-pi\/runs/);
		assert.match(home, /the folder does not exist/);
		assert.match(text(libraryModel(workspace, "skills")), /reading the inventory/);
	});

	it("shows why the inventory failed", () => {
		const workspace = {
			...fixtureWorkspace(),
			inventory: { status: "error" as const, error: "No module named numpy" },
		};
		const library = text(libraryModel(workspace, "tools"));
		assert.match(library, /The inventory could not be/);
		assert.match(library, /No module named numpy/);
		assert.match(text(homeModel(workspace)), /unavailable · see Library/);
	});

	it("says when a filter matches nothing", () => {
		const model = press(libraryModel(fixtureWorkspace(), "models"), "/", "z", "z").model;
		assert.match(text(model), /No match for "zz"/);
	});
});

describe("workspace label", () => {
	const root = "/Users/leo/.capy/worktrees/jam_01M8W16YMWR93375R9P4KDM8CM/robo-pi";

	it("names the repository instead of the checkout path", () => {
		assert.equal(workspaceLabel(root, root), "robo-pi");
		assert.equal(workspaceLabel(join(root, "integrations/embodied"), root), "robo-pi/integrations/embodied");
		assert.equal(workspaceLabel("/Users/leo/.capy/worktrees/jam_01M8W16YMWR93375R9P4KDM8CM", root), "robo-pi");
	});

	it("writes other folders from the home folder", () => {
		assert.equal(workspaceLabel("/Users/leo/trials", root), "~/trials");
	});
});
