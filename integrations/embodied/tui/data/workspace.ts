import type { DoctorReport } from "./doctor.ts";
import type { Inventory } from "./inventory.ts";
import type { RunList } from "./runs.ts";
import { emptySelection, type RunSelection } from "./selection.ts";
import type { Frame } from "./trial.ts";

/** A value that arrives after the first frame: Home and Library render each state explicitly. */
export type Loadable<T> = { status: "loading" } | { status: "ready"; value: T } | { status: "error"; error: string };

/** The bundled real trial Home offers first, with two of its camera frames for the preview. */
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
	inventory: Loadable<Inventory>;
	doctor: Loadable<DoctorReport>;
	runs: RunList;
	demo: DemoTrial | null;
	/** The recorded run of Home's "Run your Tool on a recording" command. */
	localDemo: string | null;
	selection: RunSelection;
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
