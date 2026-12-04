import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDoctorReport } from "../data/doctor.ts";
import { loadInventory } from "../data/inventory.ts";
import { type LiveView, TrialWatcher } from "../data/live.ts";
import { TrialPlayer } from "../data/player.ts";
import { scanRuns } from "../data/runs.ts";
import { emptySelection } from "../data/selection.ts";
import { loadTrial } from "../data/trial.ts";
import type { Workspace } from "../data/workspace.ts";
import { demoTrial, REPOSITORY_ROOT } from "../launch.ts";

export const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
export const SNAPSHOTS = fileURLToPath(new URL("./snapshots/", import.meta.url));

/** Terminal text without escape sequences: SGR colors, OSC sequences and Kitty graphics. */
export function visible(line: string): string {
	return line
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
		.replace(/\x1b_[^\x1b]*\x1b\\/g, "")
		.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

/** Home and Library data from fixtures only. Dates that depend on the checkout are blanked so snapshots match. */
export function fixtureWorkspace(): Workspace {
	const runs = scanRuns(join(FIXTURES, "trials")).map((run) => ({
		...run,
		started: run.kind === "local" ? null : run.started,
	}));
	return {
		location: "/home/user/robo-pi",
		root: REPOSITORY_ROOT,
		inventory: { status: "ready", value: loadInventory(join(FIXTURES, "inventory/default.json")) },
		doctor: { status: "ready", value: loadDoctorReport(join(FIXTURES, "doctor/macbook-pro.json")) },
		runs: { directory: join(FIXTURES, "trials"), source: "flag", exists: true, runs },
		demo: demoTrial(loadTrial(join(FIXTURES, "trials/c3_3a-retrieve-meat"))),
		localDemo: join(FIXTURES, "trials/local-demo-rl"),
		selection: emptySelection(),
	};
}

/** A path as the repository sees it, so snapshots do not contain this machine's checkout location. */
export function repositoryPath(path: string): string {
	return relative(REPOSITORY_ROOT, path);
}

/** A fixture trial written into a temporary directory by the dev player, and a watcher on it. */
export interface PlayedTrial {
	player: TrialPlayer;
	watcher: TrialWatcher;
	/** Advance the player until the trial has at least count steps (or ends), and return the latest view. */
	until(count: number): LiveView;
	dispose(): void;
}

export function playFixture(name = "c3_3a-retrieve-meat"): PlayedTrial {
	const temporary = mkdtempSync(join(tmpdir(), "robo-pi-watch-test-"));
	const player = new TrialPlayer(join(FIXTURES, "trials", name), join(temporary, name));
	const watcher = new TrialWatcher(player.directory, () => player.clock());
	let view = watcher.refresh()!;
	return {
		player,
		watcher,
		until(count) {
			while (!player.done && (view.trial?.steps.length ?? 0) < count) {
				player.step();
				view = watcher.refresh() ?? view;
			}
			return view;
		},
		dispose() {
			watcher.dispose();
			rmSync(temporary, { recursive: true, force: true });
		},
	};
}

/** Paths in a view are temporary; snapshots show fixed ones so they match on every machine. */
export function fixedPaths(view: LiveView): LiveView {
	return { ...view, directory: "runs/c3_3a-retrieve-meat", evidence: "runs/c3_3a-retrieve-meat/agent/pi-embodied" };
}
