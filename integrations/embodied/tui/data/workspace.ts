import { basename, isAbsolute, relative } from "node:path";
import type { DoctorReport } from "./doctor.ts";
import type { Inventory } from "./inventory.ts";
import type { RunList } from "./runs.ts";
import { emptySelection, type RunSelection } from "./selection.ts";
import type { Frame } from "./trial.ts";

/** A value that arrives after the first frame: Home and Library render each state explicitly. */
export type Loadable<T> = { status: "loading" } | { status: "ready"; value: T } | { status: "error"; error: string };

/** The bundled recorded trial Home offers first, with two of its camera frames for the preview. */
export interface DemoTrial {
	name: string;
	/** Path shown in commands, relative to the repository root. */
	command: string;
	path: string;
	model: string | null;
	task: string | null;
	cells: number;
	reward: number | null;
	started: string | null;
	frames: { frame: Frame; caption: string }[];
}

/** What Home and Library share: loaded once, kept while moving between screens. */
export interface Workspace {
	/** Where Robo-Pi runs, for the header. */
	location: string;
	/** Repository root that inventory paths are relative to. */
	root: string;
	profilesPath?: string;
	/** Saved setup paths only. Credentials are resolved separately for the selected live model. */
	environment?: NodeJS.ProcessEnv;
	configuredKeys?: string[];
	inventory: Loadable<Inventory>;
	doctor: Loadable<DoctorReport>;
	runs: RunList;
	demo: DemoTrial | null;
	/** The recorded run of Home's "Run your Tool on a recording" command. */
	localDemo: string | null;
	selection: RunSelection;
}

/**
 * Where Robo-Pi runs, as the header shows it. Inside the repository, or in a folder that contains it such as a
 * worktree's parent, that is the repository name and the folder below it, so a checkout path like
 * ~/.capy/worktrees/jam_…/robo-pi never shows. Elsewhere it is the path with the home folder written as ~.
 */
export function workspaceLabel(location: string, root: string): string {
	const below = relative(root, location);
	const inside = !below.startsWith("..") && !isAbsolute(below);
	if (inside && below) return `${basename(root)}/${below}`;
	const above = relative(location, root);
	if (inside || (!above.startsWith("..") && !isAbsolute(above))) return basename(root);
	return location.replace(/^\/(Users|home)\/[^/]+/, "~");
}

export function emptyWorkspace(): Workspace {
	return {
		location: "",
		root: "",
		inventory: { status: "loading" },
		doctor: { status: "loading" },
		runs: { directory: "", source: "default", exists: false, runs: [] },
		demo: null,
		localDemo: null,
		selection: emptySelection(),
	};
}
