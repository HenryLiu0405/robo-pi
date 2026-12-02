import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDoctorReport } from "../data/doctor.ts";
import { loadInventory } from "../data/inventory.ts";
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
