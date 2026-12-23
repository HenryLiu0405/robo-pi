import type { KeybindingsManager } from "@earendil-works/pi-tui";
import { footer, header, hintKey, type KeyHint } from "../components/chrome.ts";
import { label, panel, selectRow } from "../components/panel.ts";
import { columns, fit, formatClock, frameRows, hang, wrap } from "../components/text.ts";
import { methodCount } from "../data/inventory.ts";
import {
	type Blocker,
	type CommandStep,
	checkForm,
	commandPlan,
	type FormChecks,
	formPath,
	formProfiles,
	jobPath,
	type ListField,
	type Probe,
	type RunForm,
	shellLines,
	shellQuote,
	type TextField,
	workspaceProbe,
} from "../data/newrun.ts";
import type { RunExit } from "../data/process.ts";
import { type RunSummary, scanRuns, summarizeRun } from "../data/runs.ts";
import { type EfeTask, scanEfeTasks, searchTasks } from "../data/task-catalog.ts";
import type { Workspace } from "../data/workspace.ts";
import type { Theme } from "../theme/palette.ts";
import { shortPath } from "./home.ts";
import { printable } from "./library.ts";
import type { ScreenContext, ScreenFrame } from "./replay.ts";

/** A command running from the New run screen: its steps, the output so far and how it ended. */
export interface RunProgress {
	steps: CommandStep[];
	prepareOnly: boolean;
	/** Index of the step running now, or of the step that ended the run. */
	current: number;
	lines: string[];
	elapsedMs: number;
	/** Ctrl+C asked once; a second press or enter stops the run. */
	confirmStop: boolean;
	stopping: boolean;
	exit: RunExit | null;
	/** Rows scrolled up from the newest output; 0 follows the output. */
	scroll: number;
}

interface TaskPicker {
	index: number;
	tasks: EfeTask[];
	benchmarks: string[];
	benchmark: string;
	query: string;
	matches: EfeTask[];
	cursor: number;
}

export interface NewRunState {
	form: RunForm;
	picker: TaskPicker | null;
	/** Id of the selected form row; null selects the first. */
	selected: string | null;
	/** Collapsed groups the user opened, such as "skills" or "grounding". */
	open: string[];
	/** The single-line field being typed into, with the text so far. */
	editing: { id: string; value: string } | null;
	/** True while the recorded cell's code is in the editor. */
	editingCode: boolean;
	/** The form takes the keys, or the command pane scrolls. */
	pane: "form" | "command";
	commandScroll: number;
	run: RunProgress | null;
	message: string | null;
}

export function initialNewRunState(form: RunForm): NewRunState {
	return {
		form,
		picker: null,
		selected: null,
		open: [],
		editing: null,
		editingCode: false,
		pane: "form",
		commandScroll: 0,
		run: null,
		message: null,
	};
}

export function startProgress(form: RunForm, prepareOnly: boolean): RunProgress {
	return {
		steps: commandPlan(form, prepareOnly),
		prepareOnly,
		current: 0,
		lines: [],
		elapsedMs: 0,
		confirmStop: false,
		stopping: false,
		exit: null,
		scroll: 0,
	};
}

type ChoiceField =
	| "kind"
	| "trialKind"
	| "executionMode"
	| "profile"
	| "generalSkills"
	| "skillReading"
	| "officialTools"
	| "environment"
	| "transparentEgress";

interface Option {
	value: string;
	label: string;
}

export type FormRow =
	| { kind: "section"; id: null; title: string }
	| { kind: "choice"; id: ChoiceField; label: string; options: readonly Option[]; value: string }
	| { kind: "text"; id: TextField; label: string; value: string; placeholder: string }
	| { kind: "item"; id: string; field: ListField; index: number; label: string; value: string }
	| { kind: "add"; id: string; field: ListField; label: string; text: string }
	| { kind: "fold"; id: string; group: string; label: string; open: boolean; summary: string }
	| { kind: "code"; id: "code"; label: string; value: string };

const KIND_OPTIONS: readonly Option[] = [
	{ value: "prepare", label: "single task" },
	{ value: "batch", label: "batch" },
	{ value: "local", label: "recorded cell" },
];
const TRIAL_OPTIONS: readonly Option[] = [
	{ value: "evaluation", label: "evaluation" },
	{ value: "regression", label: "regression" },
];
const EXECUTION_OPTIONS: readonly Option[] = [
	{ value: "", label: "auto" },
	{ value: "repl", label: "repl" },
	{ value: "native", label: "native" },
];
const SWITCH_OPTIONS: readonly Option[] = [
	{ value: "on", label: "on" },
	{ value: "off", label: "off" },
];
const READING_OPTIONS: readonly Option[] = [
	{ value: "required_before_first_action", label: "required first" },
	{ value: "on_demand", label: "on demand" },
	{ value: "off", label: "off" },
];
const RUNTIME_OPTIONS: readonly Option[] = [
	{ value: "docker", label: "docker" },
	{ value: "podman", label: "podman" },
];
const EGRESS_OPTIONS: readonly Option[] = [
	{ value: "off", label: "off" },
	{ value: "on", label: "on" },
];

function choiceValue(form: RunForm, field: ChoiceField): string {
	return field === "transparentEgress" ? (form.transparentEgress ? "on" : "off") : form[field];
}

function setChoice(form: RunForm, field: ChoiceField, value: string): RunForm {
	if (field === "transparentEgress") return { ...form, transparentEgress: value === "on" };
	return { ...form, [field]: value };
}

function profileOptions(form: RunForm, workspace: Workspace): Option[] {
	const names = formProfiles(form, workspace).items.map((p) => p.name);
	if (form.profile && !form.profiles && !names.includes(form.profile)) names.push(form.profile);
	return [{ value: "", label: "none" }, ...names.map((name) => ({ value: name, label: name }))];
}

function listSummary(form: RunForm, fields: readonly [ListField, string][]): string {
	const set = fields.filter(([field]) => form[field].length).map(([field, name]) => `${form[field].length} ${name}`);
	return set.length ? set.join(" · ") : fields.map(([, name]) => name).join(" · ");
}

/** The form's rows for its kind. Advanced groups add their rows only when open. */
export function formRows(form: RunForm, workspace: Workspace, open: readonly string[]): FormRow[] {
	const rows: FormRow[] = [];
	const section = (title: string) => rows.push({ kind: "section", id: null, title });
	const choice = (id: ChoiceField, name: string, options: readonly Option[]) =>
		rows.push({ kind: "choice", id, label: name, options, value: choiceValue(form, id) });
	const text = (id: TextField, name: string, placeholder: string) =>
		rows.push({ kind: "text", id, label: name, value: form[id], placeholder });
	const list = (field: ListField, name: string, add: string) => {
		const values = form[field];
		values.forEach((value, index) => {
			rows.push({ kind: "item", id: `${field}:${index}`, field, index, label: index ? "" : name, value });
		});
		if (field === "tasks" && form.kind === "prepare" && values.length) return;
		rows.push({ kind: "add", id: `${field}:add`, field, label: values.length ? "" : name, text: add });
	};
	const fold = (group: string, name: string, summary: string, body: () => void) => {
		const isOpen = open.includes(group);
		rows.push({ kind: "fold", id: `fold:${group}`, group, label: name, open: isOpen, summary });
		if (isOpen) body();
	};
	section("Task");
	choice("kind", "Kind", KIND_OPTIONS);
	if (form.kind === "local") {
		text("observation", "Observation", "a recording to mount as observation.json");
		rows.push({ kind: "code", id: "code", label: "Code", value: form.code });
		section("Tools");
		list("localTools", "Tool bundles", "+ add tool bundle");
		section("Output");
		text("localOutput", "Output", "a new folder for the traces");
		return rows;
	}
	list("tasks", form.kind === "prepare" ? "Task" : "Tasks", "+ add task  (exact EFE task ID)");
	choice("trialKind", "Trial kind", TRIAL_OPTIONS);
	if (form.trialKind === "regression") text("snapshot", "Snapshot", "manifest of the frozen controller");
	fold("trial", "Advanced", `execution mode ${form.executionMode || "auto"}`, () =>
		choice("executionMode", "Execution mode", EXECUTION_OPTIONS),
	);
	if (form.trialKind === "evaluation") {
		section("Model");
		choice("profile", "Profile", profileOptions(form, workspace));
		fold("model", "Advanced", `profiles ${form.profiles || "models.json"}`, () =>
			text("profiles", "Profiles file", "integrations/embodied/models.json"),
		);
	}
	section("Skills");
	choice("generalSkills", "General skills", SWITCH_OPTIONS);
	list("skillDirs", "Project skills", "+ add skill folder");
	choice("skillReading", "Reading", READING_OPTIONS);
	const skillLists: [ListField, string][] = [
		["includeSkills", "include"],
		["excludeSkills", "exclude"],
		["replaceSkills", "replace"],
	];
	fold("skills", "Advanced", listSummary(form, skillLists), () => {
		list("includeSkills", "Include", "+ add group or method");
		list("excludeSkills", "Exclude", "+ add group or method");
		list("replaceSkills", "Replace", "+ add skill folder");
	});
	section("Tools");
	choice("officialTools", "Official tools", SWITCH_OPTIONS);
	list("toolDirs", "Project tools", "+ add tool bundle");
	list("toolHosts", "Tool hosts", "+ add host");
	const toolLists: [ListField, string][] = [
		["includeTools", "include"],
		["excludeTools", "exclude"],
		["replaceTools", "replace"],
	];
	fold("tools", "Advanced", listSummary(form, toolLists), () => {
		list("includeTools", "Include", "+ add official Tool");
		list("excludeTools", "Exclude", "+ add Tool");
		list("replaceTools", "Replace", "+ add Tool a bundle replaces");
	});
	section("Environment");
	choice("environment", "Runtime", RUNTIME_OPTIONS);
	text("efeRoot", "EFE root", "an embodied-first-exam checkout");
	text("agentImage", "Agent image", "agent-image.json from image-context");
	text("output", "Output", "a new folder for the job");
	fold("environment", "Advanced", `transparent egress ${form.transparentEgress ? "on" : "off"}`, () =>
		choice("transparentEgress", "Egress", EGRESS_OPTIONS),
	);
	section("Grounding");
	fold("grounding", "SAM3", form.sam3Url || form.sam3Root ? "set" : "off · saved masks work without it", () => {
		text("sam3Url", "SAM3 URL", "http://host:port of a running sidecar");
		text("sam3Root", "SAM3 root", "checkout for a Podman sidecar");
	});
	return rows;
}

function selectable(rows: readonly FormRow[]): Exclude<FormRow, { id: null }>[] {
	return rows.filter((row): row is Exclude<FormRow, { id: null }> => row.id !== null);
}

const LABEL = 15;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function spinner(elapsedMs: number): string {
	return SPINNER[Math.floor(elapsedMs / 100) % SPINNER.length]!;
}

interface RowContext {
	theme: Theme;
	workspace: Workspace;
	state: NewRunState;
	blocked: Set<string>;
	browse: string;
	width: number;
	codeEditor?: (width: number) => string[];
}

function editingText(theme: Theme, value: string): string {
	return theme.fg("text", value) + theme.fg("accent", "▏");
}

/** One form row as screen lines: the row itself, then any status lines under it. */
function rowLines(row: Exclude<FormRow, { id: null }>, context: RowContext): string[] {
	const { theme, workspace, state, blocked, width } = context;
	const head = theme.fg("muted", fit(row.label, LABEL));
	const line = (value: string) => `  ${head}${value}`;
	const editing = state.editing?.id === row.id ? state.editing.value : null;
	const value = (text: string) => (blocked.has(row.id) ? theme.fg("error", text) : theme.fg("text", text));
	const inventory = workspace.inventory.status === "ready" ? workspace.inventory.value : null;
	switch (row.kind) {
		case "choice": {
			if (row.id === "profile") {
				const profile = formProfiles(state.form, workspace).items.find((each) => each.name === row.value);
				const facts = profile ? `  ${profile.model ?? "?"} · ${profile.max_images ?? "?"} images/request` : "";
				const shown = `${theme.fg("dim", "‹ ")}${theme.fg(row.value ? "text" : "dim", row.value || "none")}${theme.fg("dim", " ›")}`;
				const thinking = theme.fg("dim", ` · thinking ${profile?.thinking ?? "medium"}`);
				const status = !row.value
					? theme.fg("dim", "← → picks one; Library → Models compares them")
					: !inventory && !state.form.profiles
						? theme.fg("dim", "reading models.json…")
						: !profile
							? theme.fg("skill", "not in the selected profiles file")
							: profile.ready
								? theme.fg("ok", "✓ ready") + thinking
								: theme.fg("error", `✗ ${profile.missing.join(" + ")} unset`) + thinking;
				return [line(shown + theme.fg("dim", facts)), `  ${" ".repeat(LABEL)}${status}`];
			}
			const options = row.options
				.map((option) =>
					option.value === row.value
						? `${theme.fg("accent", "◉")} ${theme.fg("text", option.label)}`
						: `${theme.fg("dim", "○")} ${theme.fg("dim", option.label)}`,
				)
				.join("  ");
			let note = "";
			if (row.id === "generalSkills" && inventory && row.value === "on")
				note = theme.fg("dim", `   ${methodCount(inventory)} methods`);
			if (row.id === "officialTools" && inventory && row.value === "on")
				note = theme.fg(
					"dim",
					`   ${inventory.tools.items.filter((tool) => tool.source === "official").length} Tools`,
				);
			return [line(options + note)];
		}
		case "text":
			if (editing !== null) return [line(editingText(theme, editing))];
			return [line(row.value ? value(row.value) : theme.fg("dim", row.placeholder))];
		case "item": {
			if (editing !== null) return [line(editingText(theme, editing))];
			const unused = row.field === "tasks" && state.form.kind === "prepare" && row.index > 0;
			return [
				line(
					unused ? theme.fg("dim", `${row.value}  batch only`) : `${value(row.value)}${theme.fg("faint", "  ×")}`,
				),
			];
		}
		case "add":
			if (row.field === "tasks" && editing === null && context.browse) {
				return [line(theme.fg("accent", `+ choose EFE task  (${context.browse} to search)`))];
			}
			return [line(editing !== null ? editingText(theme, editing) : theme.fg("dim", row.text))];
		case "fold":
			return [line(`${theme.fg("dim", row.open ? "▾ " : "▸ ")}${theme.fg("dim", row.summary)}`)];
		case "code": {
			const hint = state.editingCode
				? theme.fg("accent", "editing · esc done")
				: theme.fg("dim", "a Python cell · e edits it");
			const inner = width - 4;
			const body =
				state.editingCode && context.codeEditor
					? context.codeEditor(inner).map((text) => `   ${text}`)
					: (row.value ? row.value.split("\n") : [""]).flatMap((code) =>
							wrap(theme.fg("cell", code), inner - 1, "  ").map(
								(part) => `   ${theme.bg("surface", fit(` ${part}`, inner))}`,
							),
						);
			const empty = row.value.trim()
				? []
				: [`   ${theme.fg(blocked.has("code") ? "error" : "dim", "the cell is empty")}`];
			return [line(hint), ...body, ...empty];
		}
	}
}

function formPane(
	theme: Theme,
	workspace: Workspace,
	state: NewRunState,
	checks: FormChecks,
	browse: string,
	width: number,
	height: number,
	codeEditor: ((width: number) => string[]) | undefined,
): string[] {
	const rows = formRows(state.form, workspace, state.open);
	const selectedId = currentRow(rows, state)?.id;
	const blocked = new Set(checks.blockers.map((blocker) => blocker.id));
	const context: RowContext = { theme, workspace, state, blocked, browse, width, codeEditor };
	const lines: string[] = [];
	let at = 0;
	rows.forEach((row, index) => {
		if (row.id === null) {
			if (index) lines.push("");
			lines.push(` ${label(theme, row.title)}`);
			return;
		}
		if (row.id === selectedId) at = lines.length;
		rowLines(row, context).forEach((text, line) => {
			lines.push(selectRow(theme, text, width, line === 0 && row.id === selectedId));
		});
	});
	const start = Math.max(0, Math.min(at - Math.floor(height / 3), lines.length - height));
	return lines.slice(start, start + height);
}

function currentRow(rows: readonly FormRow[], state: NewRunState): Exclude<FormRow, { id: null }> | undefined {
	const choices = selectable(rows);
	return choices.find((row) => row.id === state.selected) ?? choices[0];
}

function commandLines(theme: Theme, steps: readonly CommandStep[], width: number): string[] {
	return steps.flatMap((step) =>
		shellLines(step).flatMap((text, index) =>
			hang(text, width - 3, "        ").map((part, at) => {
				const flag = at === 0 ? part.match(/^(\s*)(--[a-z0-9-]+)(.*)$/) : null;
				const styled = flag
					? theme.fg("text", flag[1]!) + theme.fg("muted", flag[2]!) + theme.fg("text", flag[3]!)
					: theme.fg("text", part);
				const lead = index === 0 && at === 0 ? theme.fg("dim", "$ ") : "  ";
				return theme.bg("surface", fit(` ${lead}${styled}`, width));
			}),
		),
	);
}

const RECORDED: Record<RunForm["kind"], [string, string][]> = {
	prepare: [
		["job.json, manifest.json", "EFE commit · seed · hashes"],
		["harness-result.json", "loaded Skills and Tools"],
		["model-requests.jsonl", "methods delivered"],
		["resources/tool-calls.jsonl", "every robot.call"],
		["resources/receipts.jsonl", "measured actions"],
		["verifier/reward.txt", "task score"],
	],
	batch: [],
	local: [
		["workspace/observation.json", "the recording"],
		["tools.json", "the Tools the cell could call"],
		["resources/repl-cells.jsonl", "the cell, its output and errors"],
		["resources/tool-calls.jsonl", "every robot.call"],
		["resources/resources.jsonl", "outputs and images"],
	],
};

function blockerLines(theme: Theme, blocker: Blocker, width: number): string[] {
	const head = hang(blocker.label + (blocker.live ? " · live run" : ""), width - 2, "").map(
		(line, at) => `${at ? "  " : `${theme.fg("error", "✗")} `}${theme.fg("text", line)}`,
	);
	const fixes = blocker.fix.flatMap((fix) => hang(fix, width - 2, "    ").map((line) => `  ${theme.fg("dim", line)}`));
	return [...head, ...fixes];
}

/** The exact commands, the checks with their fixes, and what the run records. Scrolls when it does not fit. */
function previewPane(theme: Theme, state: NewRunState, checks: FormChecks, width: number): string[] {
	const { form } = state;
	const lines = commandLines(theme, commandPlan(form, false), width);
	if (form.kind === "prepare") lines.push(theme.fg("dim", "p prepare only runs the first command"));
	if (form.kind === "batch") lines.push(theme.fg("dim", "p prepare only adds --prepare-only"));
	lines.push("", label(theme, "Checks"));
	const { blockers, passed, pending } = checks;
	for (const blocker of blockers) lines.push(...blockerLines(theme, blocker, width));
	for (const text of pending) lines.push(`${theme.fg("skill", "⠋")} ${theme.fg("dim", text)}`);
	for (const text of passed) lines.push(`${theme.fg("ok", "✓")} ${theme.fg("muted", text)}`);
	if (!blockers.length && !pending.length && !passed.length) lines.push(theme.fg("ok", "✓ nothing blocks this run"));
	if (blockers.length && blockers.every((blocker) => blocker.live) && form.kind !== "local") {
		const note = "p still works: it writes job.json and the manifests so you can inspect them first.";
		lines.push("", ...wrap(theme.fg("skill", note), width));
	}
	const recorded = RECORDED[form.kind === "batch" ? "prepare" : form.kind];
	lines.push(
		"",
		label(theme, "What gets recorded") + theme.fg("dim", form.kind === "local" ? "" : "  per task"),
		...recorded.map(([file, about]) => theme.fg("text", fit(file, 28)) + theme.fg("dim", about)),
	);
	return lines;
}

function blockerStatus(theme: Theme, form: RunForm, checks: FormChecks): string {
	const { blockers } = checks;
	if (!blockers.length) return theme.fg("ok", "ready · enter runs");
	const count = `${blockers.length} ${blockers.length === 1 ? "blocker" : "blockers"}`;
	if (form.kind !== "local" && blockers.every((blocker) => blocker.live))
		return theme.fg("skill", `${count} · p prepare only works`);
	return theme.fg("error", count);
}

function formHints(state: NewRunState, row: FormRow | undefined, browse: string): KeyHint[] {
	if (state.editingCode)
		return [
			{ keys: "robo.done", action: "done" },
			{ keys: "robo.run", action: "new line" },
			{ keys: "robo.pane", action: "indent" },
		];
	if (state.editing)
		return [
			{ keys: "robo.run", action: "keep" },
			{ keys: "robo.erase", action: "delete" },
			{ keys: "robo.done", action: "cancel" },
		];
	const run: KeyHint[] =
		browse && !state.form.tasks.length
			? [{ keys: "robo.run", action: "choose a task" }]
			: [
					{ keys: "robo.run", action: "run" },
					...(state.form.kind === "local" ? [] : [{ keys: "robo.prepareOnly" as const, action: "prepare only" }]),
				];
	if (state.pane === "command")
		return [
			{ keys: ["robo.up", "robo.down"], action: "scroll" },
			{ keys: "robo.pane", action: "form" },
			...run,
			{ keys: "robo.back", action: "back to the form" },
		];
	const change: KeyHint[] =
		row?.kind === "choice"
			? [{ keys: ["robo.previous", "robo.next"], action: "choose" }]
			: row?.kind === "fold"
				? [{ keys: "robo.edit", action: row.open ? "collapse" : "expand" }]
				: row?.kind === "item"
					? [
							{ keys: "robo.edit", action: "edit" },
							{ keys: "robo.erase", action: "remove" },
						]
					: row
						? [{ keys: "robo.edit", action: row.kind === "add" ? "add" : "edit" }]
						: [];
	return [
		{ keys: ["robo.up", "robo.down"], action: "field" },
		...change,
		...(browse ? [{ keys: "robo.filter" as const, action: "tasks" }] : []),
		...run,
		{ keys: "robo.pane", action: "command" },
		{ keys: "robo.back", action: "back" },
	];
}

function exitText(theme: Theme, run: RunProgress, saved: RunSummary | null): string {
	const clock = formatClock(run.elapsedMs / 1000);
	const { exit } = run;
	if (!exit) {
		if (run.stopping) return theme.fg("skill", `${spinner(run.elapsedMs)} stopping · ${clock}`);
		return theme.fg("skill", `${spinner(run.elapsedMs)} running · ${clock}`);
	}
	if (exit.error) return theme.fg("error", `✗ could not start · ${clock}`);
	if (saved?.outcome?.status === "ERROR") return theme.fg("error", `ERROR · ${saved.outcome.reason} · ${clock}`);
	if (exit.code === 0 && saved?.outcome) {
		const { status } = saved.outcome;
		return theme.fg(status === "PASSED" ? "ok" : status === "FAILED" ? "error" : "dim", `${status} · ${clock}`);
	}
	if (exit.code === 0) return theme.fg("ok", `✓ exit 0 · ${clock}`);
	if (exit.signal) return theme.fg("error", `■ stopped (${exit.signal}) · ${clock}`);
	return theme.fg("error", `✗ exit ${exit.code} · ${clock}`);
}

/** Where a finished run can be replayed: the recorded cell's output, or the first trial Harbor wrote. */
export function replayTarget(
	form: RunForm,
	workspace: Workspace,
	probe: Probe = workspaceProbe(workspace),
): string | null {
	const output = formPath(form.kind === "local" ? form.localOutput : form.output, workspace.location, probe);
	if (!output || !probe.exists(output)) return null;
	if (form.kind === "local") return output;
	return scanRuns(output)[0]?.path ?? null;
}

function watchTarget(form: RunForm): string {
	const output = form.output.replace(/\/+$/, "");
	return form.kind === "batch" ? `${output}/${form.tasks[0] ?? "TASK"}/jobs` : `${output}/jobs`;
}

function runSide(theme: Theme, state: NewRunState, width: number, probe: Probe): string[] {
	const run = state.run!;
	const { form } = state;
	const lines = [label(theme, "Steps")];
	run.steps.forEach((step, index) => {
		const mark =
			index < run.current || (run.exit?.code === 0 && index === run.current)
				? theme.fg("ok", "✓")
				: index === run.current
					? run.exit
						? theme.fg("error", "✗")
						: theme.fg("skill", spinner(run.elapsedMs))
					: theme.fg("dim", "○");
		shellLines(step).forEach((text, at) => {
			const parts = hang(text.replace(/ \\$/, ""), width - 2, "      ");
			parts.forEach((part, index) => {
				const lead = at === 0 && index === 0 ? `${mark} ` : "  ";
				lines.push(lead + theme.fg(at === 0 ? "text" : "dim", part));
			});
		});
	});
	const output = form.kind === "local" ? form.localOutput : form.output;
	lines.push("", label(theme, "Output folder"), ...hang(output, width, "").map((row) => theme.fg("text", row)));
	const harbor = form.kind !== "local" && !run.prepareOnly;
	if (run.confirmStop) {
		lines.push(
			"",
			...wrap(theme.fg("error", "Stop this run? ctrl+c again or enter stops it; esc keeps it running."), width),
		);
	} else if (run.exit) {
		const ok = run.exit.code === 0 && !run.exit.error;
		lines.push("", label(theme, ok ? "Next" : "What happened"));
		if (run.exit.error) lines.push(...wrap(theme.fg("error", run.exit.error), width));
		if (!ok) lines.push(...wrap(theme.fg("dim", "esc goes back to the form; fix it and run again."), width));
		else if (form.kind === "local") lines.push(...wrap(theme.fg("muted", "enter opens it in Replay"), width));
		else if (run.prepareOnly) {
			const job =
				form.kind === "prepare"
					? jobPath(form)
					: `${form.output.replace(/\/+$/, "")}/${form.tasks[0] ?? "TASK"}/job.json`;
			lines.push(
				...wrap(theme.fg("muted", "Staged. Inspect job.json, then run it:"), width),
				...hang(`harbor run --yes --config ${job}`, width, "  ").map((row) => theme.fg("text", row)),
			);
		} else lines.push(...wrap(theme.fg("muted", "enter replays the trial"), width));
	}
	if (harbor && !run.confirmStop && !run.exit) {
		const cli = probe.env.ROBO_PI_MANAGED === "1" ? "robo-pi" : "bin/robo-pi";
		lines.push(
			"",
			label(theme, "Watch it live"),
			...hang(`${cli} watch ${shellQuote(watchTarget(form))}`, width, "  ").map((row) => theme.fg("text", row)),
			...wrap(theme.fg("dim", "in another terminal, while Harbor runs"), width),
		);
	}
	return lines;
}

function outputPane(theme: Theme, run: RunProgress, width: number, height: number): { lines: string[]; limit: number } {
	const wrapped = run.lines.flatMap((text) => wrap(theme.fg("muted", text), width));
	while (wrapped.length && !wrapped.at(-1)) wrapped.pop();
	if (!wrapped.length) return { lines: [theme.fg("dim", run.exit ? "no output" : "waiting for output…")], limit: 0 };
	const limit = Math.max(0, wrapped.length - height);
	const scroll = Math.min(run.scroll, limit);
	const end = wrapped.length - scroll;
	return { lines: wrapped.slice(Math.max(0, end - height), end), limit };
}

function runHints(run: RunProgress, replay: boolean): KeyHint[] {
	if (run.confirmStop)
		return [
			{ keys: "robo.interrupt", action: "stop" },
			{ keys: "robo.run", action: "stop" },
			{ keys: "robo.done", action: "keep running" },
		];
	if (!run.exit)
		return [
			{ keys: "robo.interrupt", action: "stop" },
			{ keys: ["robo.up", "robo.down"], action: "scroll" },
		];
	return [
		...(replay ? [{ keys: "robo.run" as const, action: "replay" }] : []),
		{ keys: ["robo.up", "robo.down"], action: "scroll" },
		{ keys: "robo.back", action: "back to the form" },
	];
}

function kindSummary(form: RunForm): string {
	if (form.kind === "local") return "recorded cell · no simulator, model or key";
	const count = form.kind === "prepare" ? Math.min(1, form.tasks.length) : form.tasks.length;
	return `${count} ${count === 1 ? "task" : "tasks"} · ${form.trialKind}`;
}

function renderTaskPicker(state: NewRunState, picker: TaskPicker, context: ScreenContext): ScreenFrame {
	const { theme, keys, width, height } = context;
	const { matches, benchmark, benchmarks, cursor, query } = picker;
	const counts = `${matches.length ? cursor + 1 : 0} of ${matches.length}`;
	const inner = width - 4;
	const suites = benchmark || `All (${benchmarks.length - 1})`;
	// Give exact IDs priority on smaller terminals. The benchmark and timing are also searchable.
	const taskRow = (benchmark: string, mode: string, id: string) =>
		`  ${inner >= 96 ? `${fit(benchmark, 21)} ` : ""}${inner >= 64 ? fit(mode, 11) : ""}${id}`;
	const rows = [
		`  ${theme.fg("muted", "Search     ")}${editingText(theme, query)}${query ? "" : theme.fg("dim", "Type a name or ID, e.g. reach standard")}`,
		`  ${theme.fg("muted", "Benchmark  ")}${theme.fg("accent", `‹ ${suites} ›`)}`,
		"",
		label(theme, ` ${taskRow("Benchmark", "Mode", "Task ID")}`),
	];
	const room = Math.max(1, height - 5 - rows.length);
	const start = Math.max(0, Math.min(cursor - Math.floor(room / 2), matches.length - room));
	for (const [i, task] of matches.slice(start, start + room).entries()) {
		const mode = task.id.endsWith("-realtime") ? "realtime" : "standard";
		const item = taskRow(
			theme.fg("muted", task.benchmark),
			theme.fg(mode === "realtime" ? "skill" : "dim", mode),
			theme.fg("text", task.id),
		);
		rows.push(selectRow(theme, item, inner, start + i === cursor));
	}
	if (!matches.length) rows.push(theme.fg("dim", "   No matches. Change the filter or use manual ID."));
	const hints: KeyHint[] = [
		{ keys: ["robo.up", "robo.down"], action: "task" },
		{ keys: ["robo.previous", "robo.next"], action: "benchmark" },
		{ keys: "robo.run", action: "select" },
		{ keys: "robo.pane", action: "manual ID" },
		{ keys: "robo.done", action: "cancel" },
	];
	const lines = [
		header(theme, ["runs", "new", "choose a task"], theme.fg("dim", kindSummary(state.form)), width),
		"",
		...panel(theme, rows, {
			title: "EFE tasks",
			width,
			height: height - 3,
			focus: true,
			meta: theme.fg("dim", counts),
		}),
		footer(theme, keys, hints, "", width),
	];
	return { lines: frameRows(lines, width, height), images: [] };
}

/** New run: the form over every flag, the exact command, the checks, and the run itself once it starts. */
export function renderNewRun(workspace: Workspace, state: NewRunState, context: ScreenContext): ScreenFrame {
	const { theme, keys, width, height } = context;
	if (state.picker) return renderTaskPicker(state, state.picker, context);
	const probe = context.probe ?? workspaceProbe(workspace);
	const paneHeight = Math.max(8, height - 3);
	const { run } = state;
	if (run) {
		const left = Math.max(36, Math.min(60, Math.round(width * 0.38)));
		const right = width - left - 1;
		const output = outputPane(theme, run, right - 4, paneHeight - 2);
		const target =
			run.exit && !run.prepareOnly && (run.exit.code === 0 || state.form.kind !== "local")
				? replayTarget(state.form, workspace, probe)
				: null;
		const replay = !!target;
		const saved = target && state.form.kind === "prepare" ? summarizeRun(target) : null;
		const panes = columns(
			[
				panel(theme, runSide(theme, state, left - 4, probe), { title: "Run", width: left, height: paneHeight }),
				panel(theme, output.lines, {
					title: "Output",
					width: right,
					height: paneHeight,
					focus: true,
					meta: exitText(theme, run, saved),
				}),
			],
			[left, right],
		);
		const body = frameRows(
			[
				header(
					theme,
					["runs", "new", run.exit ? "finished" : "running"],
					theme.fg("dim", kindSummary(state.form)),
					width,
				),
				"",
				...panes,
			],
			width,
			height - 1,
		);
		const status = state.message
			? theme.fg("skill", state.message)
			: run.confirmStop
				? theme.fg("error", "stop the run?")
				: run.scroll
					? theme.fg("dim", `${run.scroll} lines up`)
					: "";
		body.push(footer(theme, keys, runHints(run, replay), status, width));
		return {
			lines: body.map((line) => fit(line, width)),
			images: [],
			scroll: { transcript: 0, evidence: 0, detail: output.limit },
		};
	}
	const checks = checkForm(state.form, workspace, probe);
	const browse =
		state.form.kind !== "local" && !checks.blockers.some((b) => b.id === "efeRoot")
			? hintKey(keys, "robo.filter")
			: "";
	if (browse) {
		const empty = checks.blockers.find((b) => b.id === "tasks");
		if (empty) empty.fix = [`Press ${browse} to choose a task from this checkout`];
	}
	const left = Math.max(58, Math.min(76, Math.round(width * 0.52)));
	const right = width - left - 1;
	const location = shortPath(workspace.location, Math.max(12, right - 30));
	const preview = previewPane(theme, state, checks, right - 4);
	const room = paneHeight - 2;
	const limit = Math.max(0, preview.length - room);
	const scroll = Math.min(state.commandScroll, limit);
	const shown = preview.slice(scroll, scroll + room);
	if (scroll < limit && state.pane === "form")
		shown[room - 1] = theme.fg("dim", `↓ ${limit - scroll} more · tab scrolls`);
	const position = limit ? theme.fg("dim", `${scroll + 1}–${scroll + shown.length} of ${preview.length} · `) : "";
	const panes = columns(
		[
			panel(theme, formPane(theme, workspace, state, checks, browse, left - 4, room, context.codeEditor), {
				title: "New run",
				width: left,
				height: paneHeight,
				focus: state.pane === "form",
			}),
			panel(theme, shown, {
				title: "Command",
				width: right,
				height: paneHeight,
				focus: state.pane === "command",
				meta: position + theme.fg("dim", `from ${location}`),
			}),
		],
		[left, right],
	);
	const body = frameRows(
		[header(theme, ["runs", "new"], theme.fg("dim", kindSummary(state.form)), width), "", ...panes],
		width,
		height - 1,
	);
	const row = currentRow(formRows(state.form, workspace, state.open), state);
	const status = state.message ? theme.fg("skill", state.message) : blockerStatus(theme, state.form, checks);
	body.push(footer(theme, keys, formHints(state, row, browse), status, width));
	return {
		lines: body.map((line) => fit(line, width)),
		images: [],
		scroll: { transcript: 0, evidence: 0, detail: limit },
	};
}

/** What a key did on New run. The host starts or stops the command and opens the code editor. */
export type NewRunResult =
	| { kind: "state"; state: NewRunState }
	| { kind: "launch"; state: NewRunState }
	| { kind: "stop"; state: NewRunState }
	| { kind: "editCode"; state: NewRunState }
	| { kind: "replay"; path: string }
	| { kind: "back" };

function setText(form: RunForm, field: TextField, value: string): RunForm {
	return { ...form, [field]: value };
}

function setItem(form: RunForm, field: ListField, index: number, value: string): RunForm {
	const list = [...form[field]];
	if (value) list[index] = value;
	else list.splice(index, 1);
	return { ...form, [field]: list };
}

function commit(form: RunForm, row: FormRow | undefined, value: string): RunForm {
	const text = value.trim();
	switch (row?.kind) {
		case "text":
			return setText(form, row.id, text);
		case "item":
			return setItem(form, row.field, row.index, text);
		case "add":
			return text ? { ...form, [row.field]: [...form[row.field], text] } : form;
		default:
			return form;
	}
}

function editTaskId(state: NewRunState, index: number, query = ""): NewRunState {
	const value = state.form.tasks[index];
	const id = value === undefined ? "tasks:add" : `tasks:${index}`;
	return { ...state, picker: null, pane: "form", selected: id, editing: { id, value: query || value || "" } };
}

/** Open the same picker from Setup and New run. The form retains the chosen model, tools and environment. */
export function chooseEfeTask(
	workspace: Workspace,
	state: NewRunState,
	index = state.form.kind === "batch" ? state.form.tasks.length : 0,
	probe: Probe = workspaceProbe(workspace),
): NewRunState {
	const root = state.form.efeRoot ? formPath(state.form.efeRoot, workspace.location, probe) : null;
	const catalog = root ? scanEfeTasks(root) : [];
	const selected = state.form.tasks[index];
	const tasks = catalog.filter((task) => task.id === selected || !state.form.tasks.includes(task.id));
	if (!tasks.length) {
		const message = catalog.length
			? "All tasks are already selected"
			: "No EFE tasks found · check Home → Environments";
		return { ...editTaskId(state, index), message };
	}
	const benchmarks = ["", ...new Set(tasks.map((task) => task.benchmark))];
	const cursor = Math.max(
		0,
		tasks.findIndex((task) => task.id === selected),
	);
	return {
		...state,
		picker: { index, tasks, benchmarks, benchmark: "", query: "", matches: tasks, cursor },
		message: null,
	};
}

function updateTaskPicker(state: NewRunState, picker: TaskPicker, data: string, keys: KeybindingsManager): NewRunState {
	const { index, tasks, benchmarks, benchmark, query, matches, cursor } = picker;
	const filter = (text: string, suite = benchmark) => ({
		...state,
		picker: { ...picker, query: text, benchmark: suite, matches: searchTasks(tasks, suite, text), cursor: 0 },
	});
	const text = printable(data);
	if (text !== undefined) return filter(query + text);
	if (keys.matches(data, "robo.erase")) return filter(query.slice(0, -1));
	if (keys.matches(data, "robo.done")) return { ...state, picker: null };
	if (keys.matches(data, "robo.pane")) return editTaskId(state, index, query);
	const step = keys.matches(data, "robo.previous") ? -1 : keys.matches(data, "robo.next") ? 1 : 0;
	if (step)
		return filter(query, benchmarks[(benchmarks.indexOf(benchmark) + step + benchmarks.length) % benchmarks.length]);
	const delta = keys.matches(data, "robo.up") ? -1 : keys.matches(data, "robo.down") ? 1 : 0;
	if (delta)
		return { ...state, picker: { ...picker, cursor: Math.max(0, Math.min(cursor + delta, matches.length - 1)) } };
	if (keys.matches(data, "robo.run") && matches[cursor]) {
		const form = setItem(state.form, "tasks", index, matches[cursor].id);
		const selected = form.kind === "batch" ? "tasks:add" : "tasks:0";
		return { ...state, picker: null, form, pane: "form", selected, commandScroll: 0 };
	}
	return state;
}

function cycle(form: RunForm, row: Extract<FormRow, { kind: "choice" }>, delta: number): RunForm {
	const at = row.options.findIndex((option) => option.value === row.value);
	const next = row.options[(at + delta + row.options.length) % row.options.length]!;
	return setChoice(form, row.id, next.value);
}

function updateRunning(
	workspace: Workspace,
	state: NewRunState,
	run: RunProgress,
	data: string,
	keys: KeybindingsManager,
	frame: ScreenFrame | undefined,
	probe: Probe,
): NewRunResult | undefined {
	const change = (changed: Partial<RunProgress>): NewRunResult => ({
		kind: "state",
		state: { ...state, message: null, run: { ...run, ...changed } },
	});
	if (!run.exit) {
		if (run.confirmStop) {
			if (keys.matches(data, "robo.interrupt") || keys.matches(data, "robo.run"))
				return { kind: "stop", state: { ...state, run: { ...run, confirmStop: false, stopping: true } } };
			if (keys.matches(data, "robo.done") || keys.matches(data, "robo.back")) return change({ confirmStop: false });
			return { kind: "state", state };
		}
		if (keys.matches(data, "robo.interrupt") || keys.matches(data, "robo.back"))
			return run.stopping ? { kind: "state", state } : change({ confirmStop: true });
	}
	const delta = keys.matches(data, "robo.up") ? 1 : keys.matches(data, "robo.down") ? -1 : 0;
	if (delta) {
		const limit = frame?.scroll?.detail ?? 0;
		return change({ scroll: Math.max(0, Math.min(limit, run.scroll + delta)) });
	}
	if (!run.exit) return undefined;
	if (keys.matches(data, "robo.run")) {
		const path =
			!run.prepareOnly && (run.exit.code === 0 || state.form.kind !== "local")
				? replayTarget(state.form, workspace, probe)
				: null;
		if (path) return { kind: "replay", path };
		return { kind: "state", state: { ...state, message: "Nothing to replay from this run" } };
	}
	if (keys.matches(data, "robo.back")) return { kind: "state", state: { ...state, run: null, message: null } };
	return undefined;
}

/**
 * New run keys. Enter runs and p prepares only, unless a blocker stops it; e or space edits or toggles the selected
 * row; left and right pick a choice; backspace removes a list item. While a command runs, ctrl+c or esc asks
 * before stopping it. Returns undefined for keys the app handles (keys, glossary).
 */
export function updateNewRun(
	workspace: Workspace,
	state: NewRunState,
	data: string,
	keys: KeybindingsManager,
	frame: ScreenFrame | undefined,
	probe: Probe = workspaceProbe(workspace),
): NewRunResult | undefined {
	const next = (changed: NewRunState): NewRunResult => ({ kind: "state", state: { ...changed, message: null } });
	if (state.run) return updateRunning(workspace, state, state.run, data, keys, frame, probe);
	if (state.picker) return next(updateTaskPicker(state, state.picker, data, keys));
	const rows = formRows(state.form, workspace, state.open);
	const row = currentRow(rows, state);
	if (state.editing) {
		const { editing } = state;
		const text = printable(data);
		if (text !== undefined) return next({ ...state, editing: { ...editing, value: editing.value + text } });
		if (keys.matches(data, "robo.erase"))
			return next({ ...state, editing: { ...editing, value: editing.value.slice(0, -1) } });
		if (keys.matches(data, "robo.run")) {
			const target = selectable(rows).find((each) => each.id === editing.id);
			const form = commit(state.form, target, editing.value);
			if (editing.id === "profiles") {
				const { items } = formProfiles(form, workspace, probe);
				if (!items.some((each) => each.name === form.profile))
					form.profile = items.length === 1 ? items[0]!.name : "";
			}
			return next({ ...state, form, editing: null });
		}
		if (keys.matches(data, "robo.done")) return next({ ...state, editing: null });
		return { kind: "state", state };
	}
	const editingTask =
		(row?.kind === "item" || row?.kind === "add") &&
		row.field === "tasks" &&
		state.pane === "form" &&
		(keys.matches(data, "robo.edit") || keys.matches(data, "robo.toggle"));
	const firstTask = !state.form.tasks.length && keys.matches(data, "robo.run");
	if (state.form.kind !== "local" && (editingTask || firstTask || keys.matches(data, "robo.filter"))) {
		const index = editingTask && row.kind === "item" ? row.index : undefined;
		return { kind: "state", state: chooseEfeTask(workspace, state, index, probe) };
	}
	if (keys.matches(data, "robo.pane")) return next({ ...state, pane: state.pane === "form" ? "command" : "form" });
	const delta = keys.matches(data, "robo.up") ? -1 : keys.matches(data, "robo.down") ? 1 : 0;
	if (state.pane === "command") {
		if (delta) {
			const limit = frame?.scroll?.detail ?? 0;
			return next({ ...state, commandScroll: Math.max(0, Math.min(limit, state.commandScroll + delta)) });
		}
		if (keys.matches(data, "robo.back")) return next({ ...state, pane: "form" });
	}
	const choices = selectable(rows);
	if (delta) {
		const at = Math.max(
			0,
			choices.findIndex((each) => each.id === row?.id),
		);
		return next({ ...state, selected: choices[Math.max(0, Math.min(choices.length - 1, at + delta))]?.id ?? null });
	}
	const step = keys.matches(data, "robo.previous") ? -1 : keys.matches(data, "robo.next") ? 1 : 0;
	if (step && row?.kind === "choice") return next({ ...state, form: cycle(state.form, row, step) });
	if (row && (keys.matches(data, "robo.edit") || keys.matches(data, "robo.toggle"))) {
		switch (row.kind) {
			case "choice":
				return next({ ...state, form: cycle(state.form, row, 1) });
			case "text":
			case "item":
				return next({ ...state, editing: { id: row.id, value: row.value } });
			case "add":
				return next({ ...state, editing: { id: row.id, value: "" } });
			case "fold":
				return next({
					...state,
					open: row.open ? state.open.filter((group) => group !== row.group) : [...state.open, row.group],
				});
			case "code":
				return { kind: "editCode", state: { ...state, editingCode: true, message: null } };
		}
	}
	if (row?.kind === "item" && keys.matches(data, "robo.erase")) {
		const form = setItem(state.form, row.field, row.index, "");
		const after = selectable(formRows(form, workspace, state.open)).map((each) => each.id);
		const selected = [`${row.field}:${row.index}`, `${row.field}:${row.index - 1}`, `${row.field}:add`].find((id) =>
			after.includes(id),
		);
		return next({ ...state, form, selected: selected ?? null });
	}
	const prepareOnly = keys.matches(data, "robo.prepareOnly");
	if (prepareOnly || keys.matches(data, "robo.run")) {
		if (prepareOnly && state.form.kind === "local")
			return {
				kind: "state",
				state: { ...state, message: "A recorded cell has nothing to prepare; enter runs it" },
			};
		const { blockers } = checkForm(state.form, workspace, probe);
		const stopping = prepareOnly ? blockers.filter((blocker) => !blocker.live) : blockers;
		if (stopping.length) {
			const live = !prepareOnly && state.form.kind !== "local" && blockers.every((blocker) => blocker.live);
			const count = `${stopping.length} ${stopping.length === 1 ? "blocker" : "blockers"}`;
			return {
				kind: "state",
				state: { ...state, message: `${count}: see Checks${live ? " · p prepare only still works" : ""}` },
			};
		}
		return { kind: "launch", state: { ...state, message: null, run: startProgress(state.form, prepareOnly) } };
	}
	if (keys.matches(data, "robo.back")) return { kind: "back" };
	return undefined;
}
