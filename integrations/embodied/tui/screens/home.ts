import type { KeybindingsManager } from "@earendil-works/pi-tui";
import type { ImagePlacement } from "../components/camera.ts";
import { camera } from "../components/camera.ts";
import { footer, header, hintKey, type KeyHint, PRODUCT, PRODUCT_LINE } from "../components/chrome.ts";
import { label, selectRow } from "../components/panel.ts";
import { columns, fit, frameRows, spread, visibleWidth, wrap } from "../components/text.ts";
import type { CheckStatus, DoctorReport } from "../data/doctor.ts";
import { type Inventory, methodCount } from "../data/inventory.ts";
import { DEMO_CODE, shellQuote } from "../data/newrun.ts";
import type { RunList, RunSummary } from "../data/runs.ts";
import { type Workspace, workspaceLabel } from "../data/workspace.ts";
import type { RoboKeybinding } from "../keybindings.ts";
import type { Theme, Token } from "../theme/palette.ts";
import type { LibraryTab } from "./library.ts";
import type { ScreenContext, ScreenFrame } from "./replay.ts";

export interface HomeState {
	/** Index into homeItems(). */
	selected: number;
	/** One line of feedback, such as why a disabled entry does nothing. */
	message: string | null;
}

export function initialHomeState(): HomeState {
	return { selected: 0, message: null };
}

export type StartId = "replay" | "local" | "doctor" | "live" | "models" | "environments";

export type HomeItem =
	| { kind: "start"; id: StartId }
	| { kind: "browse"; tab: LibraryTab }
	| { kind: "recent"; run: RunSummary };

export const BROWSE: readonly { tab: LibraryTab; key: RoboKeybinding; title: string }[] = [
	{ tab: "skills", key: "robo.skills", title: "Skills" },
	{ tab: "tools", key: "robo.tools", title: "Tools" },
	{ tab: "runs", key: "robo.runs", title: "Runs" },
];

/** Runs Home lists under Recent: the bundled trial first, then what the runs directory holds, newest first. */
export function recentRuns(workspace: Workspace, limit = 6): RunSummary[] {
	const demo = workspace.demo;
	const bundled: RunSummary[] = demo
		? [
				{
					name: demo.name,
					path: demo.path,
					kind: "trial",
					task: demo.task,
					model: demo.model,
					reward: demo.reward,
					cells: demo.cells,
					started: demo.started,
					bundled: true,
				},
			]
		: [];
	const others = workspace.runs.runs.filter((run) => run.path !== demo?.path);
	return [...bundled, ...others].slice(0, limit);
}

export function homeItems(workspace: Workspace): HomeItem[] {
	return [
		...(["replay", "models", "environments", "live", "local", "doctor"] as const).map(
			(id): HomeItem => ({ kind: "start", id }),
		),
		...BROWSE.map(({ tab }): HomeItem => ({ kind: "browse", tab })),
		...recentRuns(workspace).map((run): HomeItem => ({ kind: "recent", run })),
	];
}

const managed = process.env.ROBO_PI_MANAGED === "1";
const cli = managed ? "robo-pi" : "bin/robo-pi";

/** Commands shown as they would be typed: "$ " starts a command, other lines continue it. */
const LOCAL_COMMAND = [
	managed
		? '$ E="$HOME/.local/share/robo-pi/current/repo/integrations/embodied/examples"'
		: "$ E=integrations/embodied/examples",
	'$ python -m pi_embodied local --tool "$E/policies" \\',
	'    --observation "$E/observation.json" \\',
	"    --output /tmp/robo-local \\",
	...`    --code ${shellQuote(DEMO_CODE)}`.split("\n"),
	`$ ${cli} replay /tmp/robo-local`,
];

function check(report: DoctorReport, id: string) {
	for (const group of report.groups) {
		const found = group.checks.find((each) => each.id === id);
		if (found) return found;
	}
	return undefined;
}

const MARK: Record<CheckStatus, [string, Token]> = {
	ok: ["✓", "ok"],
	fail: ["✗", "error"],
	warn: ["!", "skill"],
	skip: ["○", "dim"],
};

/** python ✓ node ✓ docker ✗ model key ✗, from the doctor summary. */
function readiness(theme: Theme, workspace: Workspace): string {
	const { doctor } = workspace;
	if (doctor.status === "loading") return theme.fg("skill", "⠋ checking this machine");
	if (doctor.status === "error") {
		if (workspace.demo) return theme.fg("skill", "Replay ready · set up Environments");
		return theme.fg("error", "doctor could not run");
	}
	const report = doctor.value;
	const parts: [string, CheckStatus][] = [
		["python", check(report, "python")?.status ?? "skip"],
		["node", check(report, "node")?.status ?? "skip"],
		[workspace.environment?.ROBO_PI_ENGINE ?? "container", check(report, "container")?.status ?? "skip"],
		["model key", report.summary.profiles_ready.length ? "ok" : "fail"],
	];
	return parts
		.map(([name, status]) => `${theme.fg("dim", name)} ${theme.fg(MARK[status][1], MARK[status][0])}`)
		.join("  ");
}

function liveBlockers(report: DoctorReport): string[] {
	const live = report.groups.find((group) => group.id === "live");
	return (live?.checks ?? []).filter((each) => each.status === "fail").map((each) => each.label);
}

function startRow(theme: Theme, workspace: Workspace, id: StartId, width: number, keys: KeybindingsManager): string {
	const { doctor } = workspace;
	const report = doctor.status === "ready" ? doctor.value : null;
	const titles: Record<StartId, string> = {
		replay: "Replay a recorded trial",
		models: "Models",
		environments: "Environments",
		local: "Run your Tool on a recording",
		doctor: "Check this machine",
		live: "Run a live EFE task",
	};
	let meta: string;
	switch (id) {
		case "models":
			meta = workspace.selection.profile
				? theme.fg("accent", workspace.selection.profile)
				: theme.fg("muted", "connect a model");
			break;
		case "environments":
			meta = workspace.environment?.ROBO_PI_AGENT_IMAGE
				? theme.fg("muted", workspace.environment.ROBO_PI_ENGINE ?? "configured")
				: theme.fg("muted", "prepare EFE");
			break;
		case "replay":
			meta = `${theme.fg("text", "30 s")}${theme.fg("dim", " · no install")}`;
			break;
		case "local":
			meta =
				report && !report.summary.recorded_ready
					? `${theme.fg("text", "2 min")}${theme.fg("dim", " · ")}${theme.fg("error", "blocked · see doctor")}`
					: `${theme.fg("text", "2 min")}${theme.fg("dim", " · Python 3.12")}`;
			break;
		case "doctor":
			meta = `${theme.fg("text", "10 s")}${theme.fg("dim", " · Python 3.12")}`;
			break;
		case "live": {
			const blockers = report ? liveBlockers(report).length : 0;
			meta = report
				? blockers
					? theme.fg("skill", `${blockers} ${blockers === 1 ? "blocker" : "blockers"}`)
					: report.summary.profiles_ready.length
						? theme.fg("ok", "ready")
						: theme.fg("skill", "set up Models")
				: theme.fg("dim", "Docker · EFE · model key");
			break;
		}
	}
	const title = theme.fg("text", titles[id]) + (id === "doctor" ? theme.fg("dim", " (doctor)") : "");
	const titleWidth = Math.max(20, Math.min(31, width - 27));
	const shortcut = {
		models: "robo.models",
		environments: "robo.environments",
		live: "robo.newRun",
		doctor: "robo.doctor",
	} as const;
	const key = id === "replay" || id === "local" ? " " : hintKey(keys, shortcut[id]);
	return ` ${theme.bold(theme.fg("accent", key))}  ${fit(title, titleWidth)}${meta}`;
}

function browseCount(theme: Theme, workspace: Workspace, tab: LibraryTab): string {
	if (tab === "runs") {
		const count = recentRuns(workspace, Number.POSITIVE_INFINITY).length;
		return `${theme.fg("text", String(count))}${theme.fg("dim", count === 1 ? " run · " : " runs · ")}${theme.fg("dim", shortPath(workspace.runs.directory, 26))}`;
	}
	const { inventory } = workspace;
	if (inventory.status === "loading") return theme.fg("dim", "loading…");
	if (inventory.status === "error") return theme.fg("error", "unavailable · see Library");
	const value = inventory.value;
	const number = (count: number) => theme.fg("text", String(count));
	switch (tab) {
		case "skills":
			return `${number(methodCount(value))}${theme.fg("dim", " methods in ")}${number(value.skills.groups.length)}${theme.fg("dim", " groups")}${
				value.skills.bundles.length ? theme.fg("dim", ` · ${value.skills.bundles.length} bundle`) : ""
			}`;
		case "tools": {
			const official = value.tools.items.filter((tool) => tool.source === "official").length;
			return `${number(official)}${theme.fg("dim", " official · ")}${number(value.tools.items.length - official)}${theme.fg("dim", " from bundles")}`;
		}
		case "models": {
			const ready = value.profiles.items.filter((profile) => profile.ready).length;
			return `${number(value.profiles.items.length)}${theme.fg("dim", " profiles · ")}${theme.fg(ready ? "ok" : "skill", `${ready} ready`)}`;
		}
	}
}

/** A path with the home folder as ~, cut to its last whole folders when it is wider than width. */
export function shortPath(path: string, width: number): string {
	const home = path.replace(/^\/(Users|home)\/[^/]+/, "~");
	if (home.length <= width) return home;
	const parts = home.split("/");
	let tail = parts.pop() ?? "";
	while (parts.length && tail.length + parts.at(-1)!.length + 3 <= width) tail = `${parts.pop()}/${tail}`;
	return `…/${tail}`.slice(0, Math.max(width, 3));
}

export function verdictMark(theme: Theme, run: RunSummary): string {
	if (run.outcome?.status === "ERROR") return theme.fg("error", "!");
	if (run.reward === null) return theme.fg("dim", "○");
	return run.reward >= 1 ? theme.fg("ok", "✓") : theme.fg("error", "✗");
}

function runFacts(theme: Theme, run: RunSummary): string {
	const facts = [run.bundled ? "bundled demo" : run.kind, `${run.cells} ${run.cells === 1 ? "cell" : "cells"}`];
	if (run.started && !run.bundled) facts.push(run.started);
	return theme.fg("dim", facts.join(" · "));
}

function emptyRuns(theme: Theme, runs: RunList, width: number): string[] {
	const where = shortPath(runs.directory, width);
	return [
		...wrap(theme.fg("muted", `No runs in ${where}${runs.exists ? "" : " (the folder does not exist yet)"}.`), width),
		...wrap(theme.fg("dim", "Point --output there, or open another folder with --runs DIR."), width),
	];
}

interface Row {
	text: string;
	item: number | null;
}

function listRows(theme: Theme, keys: ScreenContext["keys"], workspace: Workspace, width: number): Row[] {
	const rows: Row[] = [];
	const items = homeItems(workspace);
	rows.push({ text: label(theme, "Start here"), item: null }, { text: "", item: null });
	let index = 0;
	for (const item of items) {
		if (item.kind !== "start") continue;
		rows.push({ text: startRow(theme, workspace, item.id, width, keys), item: index });
		index++;
	}
	rows.push({ text: "", item: null }, { text: label(theme, "Browse"), item: null }, { text: "", item: null });
	for (const entry of BROWSE) {
		const key = theme.bold(theme.fg("text", hintKey(keys, entry.key)));
		rows.push({
			text: ` ${key}  ${fit(theme.fg("text", entry.title), 10)}${browseCount(theme, workspace, entry.tab)}`,
			item: index,
		});
		index++;
	}
	rows.push({ text: "", item: null }, { text: label(theme, "Recent"), item: null }, { text: "", item: null });
	const recent = items.filter((item) => item.kind === "recent");
	for (const item of recent) {
		const run = item.run;
		rows.push({
			text: ` ${verdictMark(theme, run)} ${fit(theme.fg("text", run.name), 25)} ${runFacts(theme, run)}`,
			item: index,
		});
		index++;
	}
	if (!workspace.runs.runs.length) {
		rows.push({ text: "", item: null });
		for (const line of emptyRuns(theme, workspace.runs, width - 2)) rows.push({ text: ` ${line}`, item: null });
	}
	return rows;
}

function command(theme: Theme, lines: readonly string[], width: number): string[] {
	return lines.flatMap((line) => {
		const typed = line.startsWith("$ ");
		const text = typed ? line.slice(2) : line;
		return wrap(theme.fg("text", text), width - 3, "    ").map((part, index) =>
			theme.bg("surface", fit(` ${index === 0 && typed ? theme.fg("dim", "$ ") : "  "}${part}`, width)),
		);
	});
}

function grammar(theme: Theme): string {
	const arrow = theme.fg("faint", " → ");
	return [
		theme.fg("accent", "◇ think"),
		theme.fg("cell", "▸ python"),
		theme.fg("call", "⚙ robot.call"),
		theme.fg("action", "⇢ act"),
		theme.fg("ok", "✓ receipt"),
	].join(arrow);
}

interface Preview {
	rows: string[];
	image?: { block: string[]; placements: ImagePlacement[]; row: number };
}

function replayPreview(
	theme: Theme,
	workspace: Workspace,
	width: number,
	height: number,
	context: ScreenContext,
): Preview {
	const demo = workspace.demo;
	const rows = [theme.bold(theme.fg("text", "Replay a recorded trial"))];
	if (!demo) {
		rows.push(...wrap(theme.fg("error", "The bundled trial is missing from fixtures/trials."), width));
		return { rows };
	}
	const verdict =
		demo.reward === null
			? "no verifier score"
			: demo.reward >= 1
				? "the verifier passed it"
				: "the verifier failed it";
	const about = `${demo.model ?? "A model"} works the ${demo.task ?? demo.name} task in a simulated kitchen: ${demo.cells} Python cells, and ${verdict}. Step through what it thought, the Python it ran, the Tools it called and what the simulator measured after each action.`;
	rows.push(...wrap(theme.fg("muted", about), width), "", grammar(theme), "");
	const frameWidth = Math.max(10, Math.floor((width - 2) / 2));
	const frameHeight = Math.max(4, Math.min(12, height - rows.length - 5));
	const blocks = demo.frames
		.slice(0, 2)
		.map(({ frame }) => camera(theme, frame, frameWidth, frameHeight, context.images, "no frame"));
	const top = rows.length;
	const placements: ImagePlacement[] = [];
	for (let line = 0; line < frameHeight; line++) {
		rows.push(blocks.map((block) => fit(block.rows[line] ?? "", frameWidth)).join("  "));
	}
	blocks.forEach((block, index) => {
		if (block.image)
			placements.push({
				...block.image,
				row: block.image.row + top,
				col: block.image.col + index * (frameWidth + 2),
			});
	});
	rows.push(
		demo.frames
			.slice(0, 2)
			.map(({ caption }) => fit(theme.fg("dim", caption), frameWidth))
			.join("  "),
	);
	rows.push(
		"",
		...wrap(
			`${theme.fg("dim", "Same as  ")}${theme.fg("text", `${cli} replay ${managed ? "demo" : demo.command}`)}`,
			width,
			"         ",
		),
	);
	return { rows, image: { block: [], placements, row: top } };
}

function localPreview(theme: Theme, workspace: Workspace, width: number): Preview {
	const rows = [
		theme.bold(theme.fg("text", "Run your Tool on a recording")),
		...wrap(
			`${theme.bold(theme.fg("accent", "Plug your model in."))} ${theme.fg("muted", "Wrap it as a Tool in a tools.py bundle, then run one Python cell against a recorded observation, in the same kernel and Tool service a live trial uses. No simulator, model or key.")}`,
			width,
		),
		"",
		...command(theme, LOCAL_COMMAND, width),
		"",
	];
	if (workspace.localDemo)
		rows.push(
			...wrap(theme.fg("dim", "Enter replays a run of this command recorded earlier (local-demo-rl)."), width),
		);
	const doctor = workspace.doctor;
	if (doctor.status === "ready") {
		rows.push(
			"",
			doctor.value.summary.recorded_ready
				? theme.fg("ok", "✓ This machine passes the recorded checks.")
				: theme.fg("error", "✗ The recorded checks fail on this machine. Open doctor (d)."),
		);
	}
	rows.push("", ...wrap(theme.fg("dim", "README: Run a custom Tool on a recorded observation."), width));
	return { rows };
}

function doctorPreview(theme: Theme, workspace: Workspace, width: number): Preview {
	const rows = [
		theme.bold(theme.fg("text", "Check this machine")),
		...wrap(
			theme.fg(
				"muted",
				"Groups what this machine can run by what each group unlocks, from replaying a recording to a live EFE task. Every failure comes with its cause and the command that fixes it.",
			),
			width,
		),
		"",
	];
	const { doctor } = workspace;
	if (doctor.status === "loading") rows.push(theme.fg("skill", "⠋ checking this machine…"));
	else if (doctor.status === "error")
		rows.push(theme.fg("error", "The checks could not run."), ...wrap(theme.fg("muted", doctor.error), width));
	else {
		const report = doctor.value;
		for (const group of report.groups) {
			if (group.id === "optional") continue;
			const failed = group.checks.filter((each) => each.status === "fail").length;
			const ready = group.checks.filter((each) => each.status === "ok").length;
			const status =
				group.id === "profiles"
					? theme.fg(ready ? "ok" : "skill", `${ready} of ${group.checks.length} ready`)
					: group.id === "terminal"
						? theme.fg(
								"dim",
								group.checks.map((each) => `${each.label.toLowerCase()} ${MARK[each.status][0]}`).join(" · "),
							)
						: failed
							? theme.fg("error", `${failed} ${failed === 1 ? "blocker" : "blockers"}`)
							: theme.fg("ok", "ready");
			rows.push(`${fit(label(theme, group.title), 18)}${status}`);
		}
		const first = report.groups
			.filter((group) => group.id === "recorded" || group.id === "live")
			.flatMap((group) => group.checks)
			.find((each) => each.status === "fail");
		if (first)
			rows.push(
				"",
				...wrap(
					`${theme.fg("dim", "Next fix  ")}${theme.fg("error", first.label)}${theme.fg("dim", ` · ${first.detail}`)}`,
					width,
				),
			);
		rows.push(
			"",
			theme.fg("dim", `${report.host.name} · ${report.host.os} · ${report.elapsed_seconds.toFixed(1)} s`),
		);
	}
	rows.push("", `${theme.fg("dim", "Same as  ")}${theme.fg("text", `${cli} doctor`)}`);
	return { rows };
}

function livePreview(theme: Theme, workspace: Workspace, width: number): Preview {
	const rows = [
		theme.bold(theme.fg("text", "Run a live EFE task")),
		...wrap(
			theme.fg(
				"muted",
				"Connect a model and prepare Environments first. Then press Enter to open New run. Search the task list, review the command and press Enter to start the trial.",
			),
			width,
		),
		"",
		...wrap(
			`${label(theme, "Needs")}  ${theme.fg("text", "Docker or Podman · Harbor · EFE checkout · a model key")}`,
			width,
			"       ",
		),
	];
	const { doctor } = workspace;
	if (doctor.status === "ready") {
		const blockers = liveBlockers(doctor.value);
		const ready = doctor.value.summary.profiles_ready;
		rows.push(
			...wrap(
				`${label(theme, "Here")}   ${blockers.length ? theme.fg("error", `missing ${blockers.join(", ")}`) : theme.fg("ok", "live checks pass")}${theme.fg("dim", " · ")}${
					ready.length ? theme.fg("ok", `${ready.join(", ")} ready`) : theme.fg("skill", "no model profile ready")
				}`,
				width,
				"       ",
			),
		);
	}
	rows.push(
		"",
		...wrap(
			theme.fg(
				"muted",
				"Try searching for reach to find MetaWorld+ Reach. Press p on the form to prepare the task without starting the simulator or calling the model.",
			),
			width,
		),
	);
	return { rows };
}

function browsePreview(theme: Theme, workspace: Workspace, tab: LibraryTab, width: number): Preview {
	const titles: Record<LibraryTab, string> = {
		skills: "Skills",
		tools: "Tools",
		models: "Model profiles",
		runs: "Runs",
	};
	const about: Record<LibraryTab, string> = {
		skills:
			"Short written procedures the model reads before it acts. Each group's index says when to read which method. Choose what the next run includes.",
		tools: "Python functions a cell can call with robot.call: official ones for perception, geometry and motion, and bundles you write around your own model.",
		models:
			"The model deployments in models.json and whether this shell has their environment variables. Values are never read out.",
		runs: "Trial directories on this machine. Open one to replay it step by step.",
	};
	const rows = [theme.bold(theme.fg("text", titles[tab])), ...wrap(theme.fg("muted", about[tab]), width), ""];
	if (tab === "runs") {
		const runs = recentRuns(workspace, Number.POSITIVE_INFINITY);
		const source = { flag: "--runs", env: "ROBO_PI_RUNS", default: "default" }[workspace.runs.source];
		rows.push(
			`${label(theme, "Folder")}  ${theme.fg("text", shortPath(workspace.runs.directory, width - 10))}${theme.fg("dim", ` · ${source}`)}`,
		);
		if (!workspace.runs.runs.length) rows.push("", ...emptyRuns(theme, workspace.runs, width));
		else rows.push(theme.fg("dim", `${runs.length} runs including the bundled trial`));
		return { rows };
	}
	const { inventory } = workspace;
	if (inventory.status === "loading") return { rows: [...rows, theme.fg("skill", "⠋ reading the inventory…")] };
	if (inventory.status === "error")
		return {
			rows: [
				...rows,
				theme.fg("error", "The inventory could not be read."),
				...wrap(theme.fg("muted", inventory.error), width),
			],
		};
	rows.push(...browseList(theme, inventory.value, tab, width));
	return { rows };
}

function browseList(theme: Theme, inventory: Inventory, tab: LibraryTab, width: number): string[] {
	switch (tab) {
		case "skills": {
			const snapshot = inventory.skills.snapshot;
			const rows = inventory.skills.groups.map(
				(group) => `${fit(theme.fg("text", group.name), 28)}${theme.fg("dim", String(group.methods.length))}`,
			);
			if (snapshot?.repository)
				rows.push(
					"",
					theme.fg("dim", `from ${snapshot.repository} @ ${(snapshot.commit ?? "").slice(0, 7)} · SNAPSHOT.json`),
				);
			return rows;
		}
		case "tools": {
			const sources = new Map<string, number>();
			for (const tool of inventory.tools.items) sources.set(tool.source, (sources.get(tool.source) ?? 0) + 1);
			return [...sources].map(
				([source, count]) => `${fit(theme.fg("text", source), 28)}${theme.fg("dim", String(count))}`,
			);
		}
		case "models":
			return inventory.profiles.items.map((profile) =>
				spread(
					`${profile.ready ? theme.fg("ok", "✓") : theme.fg("error", "✗")} ${theme.fg("text", profile.name)}${theme.fg("dim", ` · ${profile.model ?? "?"}`)}`,
					profile.ready ? theme.fg("ok", "ready") : theme.fg("dim", `needs ${profile.missing.join(" + ")}`),
					width,
				),
			);
		case "runs":
			return [];
	}
}

function runPreview(theme: Theme, run: RunSummary, width: number): Preview {
	const verdict =
		run.outcome?.status === "ERROR"
			? theme.fg("error", `ERROR · ${run.outcome.reason}`)
			: run.reward === null
				? theme.fg("dim", "no verifier score")
				: run.reward >= 1
					? theme.fg("ok", "verifier passed")
					: theme.fg("error", "verifier failed");
	const fact = (name: string, value: string | null) =>
		`${fit(label(theme, name), 10)}${theme.fg("text", value ?? "—")}`;
	return {
		rows: [
			theme.bold(theme.fg("text", run.name)),
			`${theme.fg("dim", run.bundled ? "bundled with Robo-Pi · " : run.kind === "local" ? "local run · " : "")}${verdict}`,
			"",
			fact("Task", run.task),
			fact("Model", run.model ?? (run.kind === "local" ? "none · recorded cell" : null)),
			fact("Cells", String(run.cells)),
			fact("Started", run.started),
			"",
			...wrap(
				`${theme.fg("dim", "Same as  ")}${theme.fg("text", `${cli} replay ${shortPath(run.path, 200)}`)}`,
				width,
				"         ",
			),
		],
	};
}

function preview(
	theme: Theme,
	workspace: Workspace,
	item: HomeItem | undefined,
	width: number,
	height: number,
	context: ScreenContext,
): Preview {
	if (!item) return { rows: [] };
	if (item.kind === "browse") return browsePreview(theme, workspace, item.tab, width);
	if (item.kind === "recent") return runPreview(theme, item.run, width);
	switch (item.id) {
		case "models":
			return {
				rows: [
					theme.bold(theme.fg("text", "Connect a model")),
					"",
					...wrap(
						theme.fg(
							"muted",
							"Choose an existing profile or add an OpenAI Responses, Azure or Gemini deployment. You can test the connection before saving it for new runs.",
						),
						width,
					),
				],
			};
		case "environments":
			return {
				rows: [
					theme.bold(theme.fg("text", "Prepare an EFE environment")),
					"",
					...wrap(
						theme.fg(
							"muted",
							"Set up Python, Harbor, EFE tasks and an agent image. Use Docker or Podman on this machine. You can reuse an existing checkout and image.",
						),
						width,
					),
				],
			};
		case "replay":
			return replayPreview(theme, workspace, width, height, context);
		case "local":
			return localPreview(theme, workspace, width);
		case "doctor":
			return doctorPreview(theme, workspace, width);
		case "live":
			return livePreview(theme, workspace, width);
	}
}

function card(theme: Theme, width: number): string[] {
	const border = (text: string) => theme.fg("faint", text);
	const inner = width - 4;
	const lines = [
		`${theme.fg("accent", "◆")} ${theme.bold(theme.fg("text", PRODUCT))}${theme.fg("muted", ` — ${PRODUCT_LINE}`)}`,
		`  ${theme.bold(theme.fg("accent", "First live task"))}${theme.fg("muted", "   Models  →  Environments  →  Run a live EFE task")}`,
	];
	return [
		border(`╭${"─".repeat(width - 2)}╮`),
		...lines.map((line) => `${border("│")} ${fit(line, inner)} ${border("│")}`),
		border(`╰${"─".repeat(width - 2)}╯`),
	];
}

function enterAction(item: HomeItem | undefined): string | null {
	if (!item) return null;
	if (item.kind === "browse") return "open";
	if (item.kind === "recent") return "replay";
	return {
		models: "configure",
		environments: "configure",
		replay: "replay",
		local: "replay recording",
		doctor: "check",
		live: "new run",
	}[item.id];
}

function hints(item: HomeItem | undefined): KeyHint[] {
	const action = enterAction(item);
	return [
		{ keys: ["robo.up", "robo.down"], action: "move" },
		...(action ? [{ keys: "robo.expand" as const, action }] : []),
		{ keys: "robo.doctor", action: "doctor" },
		{ keys: "robo.keys", action: "keys" },
		{ keys: "robo.back", action: "quit" },
	];
}

/** Home shows setup and run actions, the library, recent runs and a preview. */
export function renderHome(workspace: Workspace, state: HomeState, context: ScreenContext): ScreenFrame {
	const { theme, keys, width, height } = context;
	const items = homeItems(workspace);
	const selected = Math.max(0, Math.min(state.selected, items.length - 1));
	const item = items[selected];
	const where = shortPath(workspaceLabel(workspace.location, workspace.root), 40);
	const lines = [header(theme, ["home"], theme.fg("dim", where), width), ""];
	lines.push(...card(theme, width - 2).map((line) => ` ${line}`), "");
	const bodyTop = lines.length;
	const bodyHeight = Math.max(6, height - bodyTop - 1);
	const left = Math.max(56, Math.min(76, Math.round(width * 0.48)));
	const right = width - left - 5;
	const rows = listRows(theme, keys, workspace, left);
	const start = Math.max(0, rows.findIndex((row) => row.item === selected) - bodyHeight + 1);
	const list = rows
		.slice(start, start + bodyHeight)
		.map((row) => selectRow(theme, row.text, left, row.item === selected));
	const shown = preview(theme, workspace, item, right, bodyHeight, context);
	lines.push(...columns([list, shown.rows.slice(0, bodyHeight)], [left + 1, right], 3).map((line) => ` ${line}`));
	const body = frameRows(lines, width, height - 1);
	const status = state.message ? theme.fg("skill", state.message) : readiness(theme, workspace);
	const room = width - visibleWidth(status) - 4;
	body.push(footer(theme, keys, room > 40 ? hints(item) : hints(item).slice(0, 2), status, width));
	const images = (shown.image?.placements ?? []).map((placement) => ({
		...placement,
		row: placement.row + bodyTop,
		col: placement.col + 1 + left + 1 + 3,
	}));
	return { lines: body.map((line) => fit(line, width)), images };
}

/** What a key did on Home: a new state, or a screen to open. */
export type HomeResult =
	| { kind: "setup"; page: "models" | "environments" }
	| { kind: "state"; state: HomeState }
	| { kind: "library"; tab: LibraryTab }
	| { kind: "doctor" }
	| { kind: "newrun" }
	| { kind: "replay"; path: string };

/** Home keys. Returns undefined for keys the app handles (back, keys, glossary). */
export function updateHome(
	workspace: Workspace,
	state: HomeState,
	data: string,
	keys: KeybindingsManager,
): HomeResult | undefined {
	const items = homeItems(workspace);
	const delta = keys.matches(data, "robo.up") ? -1 : keys.matches(data, "robo.down") ? 1 : 0;
	if (delta) {
		const selected = Math.max(0, Math.min(items.length - 1, state.selected + delta));
		return { kind: "state", state: { selected, message: null } };
	}
	if (keys.matches(data, "robo.doctor")) return { kind: "doctor" };
	if (keys.matches(data, "robo.environments")) return { kind: "setup", page: "environments" };
	if (keys.matches(data, "robo.models")) return { kind: "setup", page: "models" };
	if (keys.matches(data, "robo.newRun")) return { kind: "newrun" };
	const browse = BROWSE.find((entry) => keys.matches(data, entry.key));
	if (browse) return { kind: "library", tab: browse.tab };
	if (!keys.matches(data, "robo.expand")) return undefined;
	const item = items[Math.max(0, Math.min(state.selected, items.length - 1))];
	if (!item) return { kind: "state", state };
	if (item.kind === "browse") return { kind: "library", tab: item.tab };
	if (item.kind === "recent") return { kind: "replay", path: item.run.path };
	switch (item.id) {
		case "models":
		case "environments":
			return { kind: "setup", page: item.id };
		case "replay":
			return workspace.demo
				? { kind: "replay", path: workspace.demo.path }
				: { kind: "state", state: { ...state, message: "The bundled trial is missing." } };
		case "local":
			return workspace.localDemo
				? { kind: "replay", path: workspace.localDemo }
				: { kind: "state", state: { ...state, message: "Run the command shown, then replay its --output." } };
		case "doctor":
			return { kind: "doctor" };
		case "live":
			return { kind: "newrun" };
	}
}
