import { decodeKittyPrintable, type KeybindingsManager } from "@earendil-works/pi-tui";
import { footer, header, type KeyHint, keyHints } from "../components/chrome.ts";
import { markdownRows } from "../components/markdown.ts";
import { label, panel, selectRow } from "../components/panel.ts";
import { columns, fit, frameRows, spread, visibleWidth, wrap } from "../components/text.ts";
import {
	type Inventory,
	type JsonSchema,
	methodCount,
	type Profile,
	type SkillBundle,
	type SkillGroup,
	type SkillMethod,
	skillText,
	type ToolEntry,
} from "../data/inventory.ts";
import type { RunSummary } from "../data/runs.ts";
import {
	bundleState,
	methodState,
	type RunSelection,
	type SkillState,
	selectionFlags,
	skillCounts,
	toggleBundle,
	toggleGroup,
	toggleMethod,
	toggleProfile,
	toggleTool,
	toolCounts,
	toolSelected,
} from "../data/selection.ts";
import type { Workspace } from "../data/workspace.ts";
import type { Theme, Token } from "../theme/palette.ts";
import { recentRuns, shortPath } from "./home.ts";
import type { ScreenContext, ScreenFrame } from "./replay.ts";

export type LibraryTab = "skills" | "tools" | "models" | "runs";
export const LIBRARY_TABS: readonly LibraryTab[] = ["skills", "tools", "models", "runs"];
const TAB_TITLES: Record<LibraryTab, string> = { skills: "Skills", tools: "Tools", models: "Models", runs: "Runs" };

export interface LibraryState {
	tab: LibraryTab;
	/** Selected row id per tab, such as "method:verify-the-lift", "tool:solve_ik", "profile:gemini" or "run:PATH". */
	selected: Record<LibraryTab, string | null>;
	/** Case-insensitive text every tab's list is filtered by. */
	filter: string;
	/** True while typing into the filter. */
	filtering: boolean;
	/** The list moves the selection; the detail pane scrolls. */
	focus: "list" | "detail";
	detailScroll: number;
	/** One line of feedback, such as a run that could not be opened. */
	message: string | null;
}

export function initialLibraryState(tab: LibraryTab = "skills"): LibraryState {
	return {
		tab,
		selected: { skills: null, tools: null, models: null, runs: null },
		filter: "",
		filtering: false,
		focus: "list",
		detailScroll: 0,
		message: null,
	};
}

export type LibraryRow =
	| { id: null; kind: "heading"; text: string }
	| { id: string; kind: "group"; group: SkillGroup; expanded: boolean }
	| { id: string; kind: "method"; group: SkillGroup; method: SkillMethod }
	| { id: string; kind: "bundle"; bundle: SkillBundle }
	| { id: string; kind: "tool"; tool: ToolEntry }
	| { id: string; kind: "profile"; profile: Profile }
	| { id: string; kind: "run"; run: RunSummary };

function matches(filter: string, ...texts: (string | null | undefined)[]): boolean {
	const needle = filter.trim().toLowerCase();
	return !needle || texts.some((text) => text?.toLowerCase().includes(needle));
}

function skillRows(inventory: Inventory, state: LibraryState): LibraryRow[] {
	const rows: LibraryRow[] = [];
	const selected = state.selected.skills;
	const open = selected?.startsWith("group:")
		? selected.slice(6)
		: inventory.skills.groups.find((group) => group.methods.some((method) => `method:${method.name}` === selected))
				?.name;
	const filtering = Boolean(state.filter.trim());
	rows.push({ id: null, kind: "heading", text: "official" });
	for (const group of inventory.skills.groups) {
		const groupHit = matches(state.filter, group.name, group.description);
		const methods = group.methods.filter(
			(method) => groupHit || matches(state.filter, method.name, method.title, method.when),
		);
		if (!methods.length && !groupHit) continue;
		const expanded = filtering || group.name === (open ?? inventory.skills.groups[0]?.name);
		rows.push({ id: `group:${group.name}`, kind: "group", group, expanded });
		if (expanded)
			for (const method of methods) rows.push({ id: `method:${method.name}`, kind: "method", group, method });
	}
	const bundles = inventory.skills.bundles.filter((bundle) => matches(state.filter, bundle.name, bundle.description));
	if (bundles.length) {
		rows.push({ id: null, kind: "heading", text: "" }, { id: null, kind: "heading", text: "project bundles" });
		for (const bundle of bundles) rows.push({ id: `bundle:${bundle.name}`, kind: "bundle", bundle });
	}
	return rows;
}

function toolRows(inventory: Inventory, state: LibraryState): LibraryRow[] {
	const rows: LibraryRow[] = [];
	let source = "";
	for (const tool of inventory.tools.items) {
		if (!matches(state.filter, tool.name, tool.description, tool.source)) continue;
		if (tool.source !== source) {
			if (source) rows.push({ id: null, kind: "heading", text: "" });
			source = tool.source;
			rows.push({ id: null, kind: "heading", text: tool.example ? `${source} · example` : source });
		}
		rows.push({ id: `tool:${tool.name}`, kind: "tool", tool });
	}
	return rows;
}

/** The rows of the current tab, after the filter. Headings have no id and cannot be selected. */
export function libraryRows(workspace: Workspace, state: LibraryState): LibraryRow[] {
	if (state.tab === "runs") {
		return recentRuns(workspace, Number.POSITIVE_INFINITY)
			.filter((run) => matches(state.filter, run.name, run.task, run.model))
			.map((run) => ({ id: `run:${run.path}`, kind: "run", run }));
	}
	const { inventory } = workspace;
	if (inventory.status !== "ready") return [];
	if (state.tab === "skills") return skillRows(inventory.value, state);
	if (state.tab === "tools") return toolRows(inventory.value, state);
	return inventory.value.profiles.items
		.filter((profile) => matches(state.filter, profile.name, profile.model, profile.api))
		.map((profile) => ({ id: `profile:${profile.name}`, kind: "profile", profile }));
}

export function currentRow(workspace: Workspace, state: LibraryState): LibraryRow | undefined {
	const rows = libraryRows(workspace, state).filter((row) => row.id !== null);
	return rows.find((row) => row.id === state.selected[state.tab]) ?? rows[0];
}

function tabCount(workspace: Workspace, tab: LibraryTab): string {
	if (tab === "runs") return String(recentRuns(workspace, Number.POSITIVE_INFINITY).length);
	const { inventory } = workspace;
	if (inventory.status !== "ready") return "…";
	if (tab === "skills") return String(methodCount(inventory.value) + inventory.value.skills.bundles.length);
	if (tab === "tools") return String(inventory.value.tools.items.length);
	return String(inventory.value.profiles.items.length);
}

const STATE_MARK: Record<SkillState, [string, Token]> = {
	selected: ["●", "ok"],
	excluded: ["✗", "error"],
	"group excluded": ["✗", "error"],
	"not selected": ["○", "dim"],
};

function rowText(theme: Theme, workspace: Workspace, row: LibraryRow): string {
	const selection = workspace.selection;
	switch (row.kind) {
		case "heading":
			return row.text ? theme.fg("dim", row.text) : "";
		case "group": {
			const arrow = theme.fg("dim", row.expanded ? "▾ " : "▸ ");
			const excluded = selection.skills.exclude.includes(row.group.name);
			return `${arrow}${theme.fg(excluded ? "dim" : "text", row.group.name)} ${theme.fg("dim", String(row.group.methods.length))}${
				excluded ? theme.fg("error", " excluded") : ""
			}`;
		}
		case "method": {
			const [mark, token] = STATE_MARK[methodState(selection, row.group, row.method.name)];
			return `  ${theme.fg(token, mark)} ${theme.fg("dim", row.method.number)} ${theme.fg("text", row.method.name.replaceAll("-", " "))}`;
		}
		case "bundle": {
			const [mark, token] = STATE_MARK[bundleState(selection, row.bundle.name, row.bundle.selected)];
			return `${theme.fg(token, mark)} ${theme.fg("text", row.bundle.name)} ${theme.fg("call", "--skill")}`;
		}
		case "tool": {
			const on = toolSelected(selection, row.tool);
			const excluded = selection.tools.exclude.includes(row.tool.name);
			return `${theme.fg(on ? "ok" : excluded ? "error" : "dim", on ? "●" : excluded ? "✗" : "○")} ${theme.fg("text", row.tool.name)}`;
		}
		case "profile": {
			const chosen = selection.profile === row.profile.name;
			return spread(
				`${theme.fg(row.profile.ready ? "ok" : "error", row.profile.ready ? "✓" : "✗")} ${theme.fg("text", row.profile.name)}${theme.fg("dim", ` · ${row.profile.model ?? "?"}`)}`,
				chosen ? theme.fg("accent", "next run") : "",
				200,
			).trimEnd();
		}
		case "run": {
			const mark =
				row.run.reward === null
					? theme.fg("dim", "○")
					: row.run.reward >= 1
						? theme.fg("ok", "✓")
						: theme.fg("error", "✗");
			return `${mark} ${theme.fg("text", row.run.name)}${row.run.bundled ? theme.fg("dim", " · bundled") : ""}`;
		}
	}
}

function listPane(theme: Theme, workspace: Workspace, state: LibraryState, width: number, height: number): string[] {
	if (state.tab !== "runs") {
		const { inventory } = workspace;
		if (inventory.status === "loading")
			return [
				theme.fg("skill", "⠋ reading the inventory…"),
				theme.fg("dim", "python -m pi_embodied inventory --json"),
			];
		if (inventory.status === "error")
			return [
				...wrap(theme.fg("error", "The inventory could not be read."), width),
				"",
				...wrap(theme.fg("muted", inventory.error), width),
				"",
				...wrap(theme.fg("dim", "Check with: python -m pi_embodied inventory"), width),
			];
	}
	const rows = libraryRows(workspace, state);
	const intro: string[] = [];
	if (state.tab === "skills" && workspace.inventory.status === "ready") {
		const general = workspace.inventory.value.skills.selection.general_skills;
		intro.push(`${theme.fg("dim", "general skills ")}${theme.fg(general === "on" ? "ok" : "skill", general)}`, "");
	}
	if (!rows.length)
		return [
			...intro,
			...wrap(theme.fg("muted", state.filter ? `No match for "${state.filter}".` : "Nothing to list."), width),
			...(state.filter ? [theme.fg("dim", "esc clears the filter")] : []),
		];
	const selectedId = currentRow(workspace, state)?.id;
	const room = height - intro.length;
	const at = Math.max(
		0,
		rows.findIndex((row) => row.id === selectedId),
	);
	const start = Math.max(0, Math.min(at - Math.floor(room / 2), rows.length - room));
	return [
		...intro,
		...rows
			.slice(start, start + room)
			.map((row) =>
				selectRow(theme, rowText(theme, workspace, row), width, row.id !== null && row.id === selectedId),
			),
	];
}

const READING: Record<string, string> = {
	required_before_first_action: "required before the first action",
	on_demand: "on demand",
	off: "off",
};

function sideSection(theme: Theme, title: string, body: string[]): string[] {
	return [label(theme, title), ...body, ""];
}

function stateLine(theme: Theme, state: SkillState): string {
	switch (state) {
		case "selected":
			return theme.fg("ok", "✓ readable");
		case "excluded":
			return theme.fg("error", "✗ excluded");
		case "group excluded":
			return theme.fg("error", "✗ excluded with its group");
		case "not selected":
			return theme.fg("dim", "○ not selected");
	}
}

function flagsSection(theme: Theme, selection: RunSelection, width: number): string[] {
	const flags = selectionFlags(selection);
	if (!flags.length) return sideSection(theme, "Flags for the next run", [theme.fg("dim", "none · defaults")]);
	return sideSection(
		theme,
		"Flags for the next run",
		flags.flatMap((flag) => wrap(theme.fg("text", flag), width, "  ")),
	);
}

function mentionedTools(inventory: Inventory, text: string): string[] {
	const names = new Set(inventory.tools.items.map((tool) => tool.name));
	const found = new Set<string>();
	for (const match of text.matchAll(/\b(?:robot|tools)\.(\w+)\(|robot\.call\("(\w+)"/g)) {
		const name = match[1] ?? match[2];
		if (name && names.has(name)) found.add(name);
	}
	return [...found].sort();
}

interface Detail {
	title: string;
	meta: string;
	body: string[];
	side: string[];
}

function skillDetail(
	theme: Theme,
	workspace: Workspace,
	inventory: Inventory,
	row: LibraryRow,
	width: number,
	sideWidth: number,
): Detail | null {
	const selection = workspace.selection;
	const reading = READING[inventory.skills.selection.skill_reading] ?? inventory.skills.selection.skill_reading;
	const file = (path: string) => {
		const text = skillText(workspace.root, path);
		return text === null ? wrap(theme.fg("error", `Cannot read ${path}`), width) : markdownRows(theme, text, width);
	};
	const fileSection = (path: string) => sideSection(theme, "File", wrap(theme.fg("dim", path), sideWidth));
	if (row.kind === "method") {
		const { method, group } = row;
		const state = methodState(selection, group, method.name);
		const text = skillText(workspace.root, method.path) ?? "";
		const tools = mentionedTools(inventory, text);
		const snapshot = inventory.skills.snapshot;
		return {
			title: `${method.number}-${method.name}.md`,
			meta: theme.fg("dim", group.name),
			body: file(method.path),
			side: [
				...sideSection(theme, "When to read", wrap(theme.fg("text", method.when), sideWidth)),
				...sideSection(theme, "In the next run", [
					stateLine(theme, state),
					...wrap(theme.fg("dim", `reading ${reading}`), sideWidth),
				]),
				...(tools.length
					? sideSection(
							theme,
							"Tools it calls",
							tools.map((name) => theme.fg("call", name)),
						)
					: []),
				...sideSection(theme, "Group", wrap(theme.fg("muted", group.description ?? group.name), sideWidth)),
				...(snapshot
					? sideSection(theme, "Source", [
							theme.fg("text", `${snapshot.repository ?? "?"} @ ${(snapshot.commit ?? "").slice(0, 7)}`),
							...(method.adaptation ? wrap(theme.fg("skill", `adapted: ${method.adaptation}`), sideWidth) : []),
						])
					: []),
				...fileSection(method.path),
				...flagsSection(theme, selection, sideWidth),
			],
		};
	}
	if (row.kind === "group") {
		const { group } = row;
		const readable = group.methods.filter(
			(method) => methodState(selection, group, method.name) === "selected",
		).length;
		return {
			title: "SKILL.md",
			meta: theme.fg("dim", group.name),
			body: file(group.path),
			side: [
				...sideSection(theme, "When to read", wrap(theme.fg("text", group.description ?? "—"), sideWidth)),
				...sideSection(theme, "In the next run", [
					theme.fg(readable ? "ok" : "error", `${readable} of ${group.methods.length} methods readable`),
				]),
				...fileSection(group.path),
				...flagsSection(theme, selection, sideWidth),
			],
		};
	}
	if (row.kind === "bundle") {
		const { bundle } = row;
		const path = bundle.path.endsWith("/") ? `${bundle.path}SKILL.md` : `${bundle.path}/SKILL.md`;
		return {
			title: "SKILL.md",
			meta: theme.fg("dim", bundle.name),
			body: file(path),
			side: [
				...sideSection(theme, "When to read", wrap(theme.fg("text", bundle.description), sideWidth)),
				...sideSection(theme, "In the next run", [
					stateLine(theme, bundleState(selection, bundle.name, bundle.selected)),
					...(bundle.readable ? [] : [theme.fg("dim", "hidden from the model (disable-model-invocation)")]),
				]),
				...sideSection(theme, "Added with", wrap(theme.fg("call", `--skill ${bundle.path}`), sideWidth)),
				...sideSection(theme, "Bundle hash", [theme.fg("dim", bundle.sha256.slice(0, 16))]),
				...flagsSection(theme, selection, sideWidth),
			],
		};
	}
	return null;
}

function typeOf(schema: JsonSchema): string {
	if (schema.enum) return `one of ${schema.enum.map((value) => JSON.stringify(value)).join(" | ")}`;
	if (schema.anyOf) return schema.anyOf.map(typeOf).join(" | ");
	const type = Array.isArray(schema.type) ? schema.type.join(" | ") : schema.type;
	if (type === "array") {
		const size =
			schema.minItems !== undefined && schema.minItems === schema.maxItems
				? `[${schema.minItems}]`
				: schema.minItems
					? `[${schema.minItems}+]`
					: "";
		return `${schema.items ? typeOf(schema.items) : "any"}${size || "[]"}`;
	}
	return type ?? "any";
}

function schemaRows(theme: Theme, schema: JsonSchema, width: number, indent = ""): string[] {
	const rows: string[] = [];
	const required = new Set(schema.required ?? []);
	for (const [name, property] of Object.entries(schema.properties ?? {})) {
		const head = `${indent}${theme.fg("text", name)}${required.has(name) ? theme.fg("skill", " *") : ""}  ${theme.fg("dim", typeOf(property))}`;
		rows.push(...wrap(head, width, `${indent}    `));
		if (property.description)
			rows.push(...wrap(theme.fg("muted", `${indent}  ${property.description}`), width, `${indent}  `));
		if (property.properties) rows.push(...schemaRows(theme, property, width, `${indent}  `));
	}
	return rows;
}

function placeholder(schema: JsonSchema): unknown {
	if (schema.enum?.length) return schema.enum[0];
	if (schema.anyOf?.length) return placeholder(schema.anyOf[0]!);
	const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
	switch (type) {
		case "number":
		case "integer":
			return 0;
		case "boolean":
			return false;
		case "string":
			return "...";
		case "array":
			return Array.from({ length: Math.min(4, schema.minItems ?? 1) }, () => placeholder(schema.items ?? {}));
		case "object":
			return exampleArguments(schema);
		default:
			return "...";
	}
}

/** A call with every required argument filled with a placeholder of the right shape. */
export function exampleArguments(schema: JsonSchema): Record<string, unknown> {
	return Object.fromEntries(
		(schema.required ?? []).map((name) => [name, placeholder(schema.properties?.[name] ?? {})]),
	);
}

function codeBlock(theme: Theme, lines: string[], width: number): string[] {
	return lines.flatMap((line) =>
		wrap(theme.fg("cell", line), width - 2, "    ").map((part) => theme.bg("surface", fit(` ${part}`, width))),
	);
}

function toolDetail(theme: Theme, workspace: Workspace, tool: ToolEntry, width: number, sideWidth: number): Detail {
	const selection = workspace.selection;
	const args = JSON.stringify(exampleArguments(tool.input_schema)).replaceAll('":', '": ').replaceAll(",", ", ");
	const call = `result = robot.call("${tool.name}", ${args})`;
	const body = [...wrap(theme.fg("text", tool.description), width), "", label(theme, "Arguments")];
	const schema = schemaRows(theme, tool.input_schema, width);
	body.push(...(schema.length ? schema : [theme.fg("dim", "none")]), theme.fg("dim", "* required"), "");
	body.push(label(theme, "Try it in a Python cell"), ...codeBlock(theme, [call, 'print(result["value"])'], width));
	if (tool.bundle) {
		body.push(
			"",
			label(theme, "Run it on the recording, no simulator"),
			...codeBlock(
				theme,
				[
					`python -m pi_embodied local --tool ${tool.bundle} \\`,
					"  --observation integrations/embodied/examples/observation.json \\",
					`  --code '${call.replaceAll("'", "\\'")}; print(result["value"])'`,
				],
				width,
			),
			...wrap(theme.fg("dim", "Fill the placeholders from observation.json, as README Quickstart A does."), width),
		);
	}
	const on = toolSelected(selection, tool);
	const excluded = selection.tools.exclude.includes(tool.name);
	const next = on
		? theme.fg("ok", "✓ registered")
		: excluded
			? theme.fg("error", "✗ excluded")
			: theme.fg("dim", tool.bundle ? "○ bundle not loaded" : "○ not included");
	return {
		title: tool.name,
		meta: theme.fg("dim", tool.source),
		body,
		side: [
			...sideSection(theme, "Source", [
				theme.fg("text", tool.source === "official" ? "official registry" : tool.source),
				...(tool.bundle ? wrap(theme.fg("call", `--tool ${tool.bundle}`), sideWidth) : []),
				theme.fg("dim", `version ${(tool.version ?? "—").slice(0, 12)}`),
			]),
			...sideSection(theme, "Requires", [
				...(tool.requires.length
					? tool.requires.map((name) => theme.fg("text", name))
					: [theme.fg("dim", "nothing")]),
				...wrap(theme.fg("dim", "It appears only when the robot declares these."), sideWidth),
			]),
			...sideSection(theme, "In the next run", [next]),
			...flagsSection(theme, selection, sideWidth),
		],
	};
}

function profileDetail(theme: Theme, workspace: Workspace, profile: Profile, width: number, sideWidth: number): Detail {
	const fact = (name: string, value: string | number | null | undefined) =>
		`${fit(theme.fg("dim", name), 20)}${value === null || value === undefined ? theme.fg("dim", "—") : theme.fg("text", String(value))}`;
	const url = profile.env.find((variable) => variable.role === "url");
	const body = [
		fact("Model", profile.model),
		fact("API", profile.api),
		fact("Auth", profile.auth),
		fact("Endpoint", profile.url ?? (url ? `from $${url.name}` : null)),
		fact("Context window", profile.context_window?.toLocaleString("en-US")),
		fact("Max input tokens", profile.max_input_tokens?.toLocaleString("en-US")),
		fact("Max output tokens", profile.max_output_tokens?.toLocaleString("en-US")),
		fact("Images per request", profile.max_images),
		fact("Thinking", profile.thinking ?? "medium (default)"),
		fact(
			"Request timeout",
			profile.request_timeout_seconds ? `${profile.request_timeout_seconds} s` : "600 s (default)",
		),
		fact("Fallback routes", profile.fallbacks),
		"",
		label(theme, "Environment"),
		...profile.env.map(
			(variable) =>
				`${variable.set ? theme.fg("ok", "✓") : theme.fg(variable.role.startsWith("fallback") ? "dim" : "error", "✗")} ${fit(theme.fg("text", variable.name), 28)}${theme.fg("dim", `${variable.role} · ${variable.set ? "set" : "not set"}`)}`,
		),
		"",
		...wrap(theme.fg("dim", "Robo-Pi reads whether each variable is set, never its value."), width),
	];
	if (profile.missing.length) {
		body.push(
			"",
			label(theme, "To use it"),
			...codeBlock(
				theme,
				profile.missing.map((name) => `export ${name}=...`),
				width,
			),
		);
	}
	const chosen = workspace.selection.profile === profile.name;
	return {
		title: profile.name,
		meta: theme.fg("dim", profile.model ?? ""),
		body,
		side: [
			...sideSection(theme, "On this machine", [
				profile.ready
					? theme.fg("ok", "✓ ready")
					: theme.fg(
							"error",
							`✗ needs ${profile.missing.length} variable${profile.missing.length === 1 ? "" : "s"}`,
						),
			]),
			...sideSection(theme, "In the next run", [
				chosen ? theme.fg("accent", `--profile ${profile.name}`) : theme.fg("dim", "not chosen"),
			]),
			...flagsSection(theme, workspace.selection, sideWidth),
		],
	};
}

function runDetail(theme: Theme, workspace: Workspace, run: RunSummary, width: number, sideWidth: number): Detail {
	const fact = (name: string, value: string | null) =>
		`${fit(theme.fg("dim", name), 12)}${theme.fg("text", value ?? "—")}`;
	const verdict =
		run.reward === null
			? theme.fg("dim", "no verifier score")
			: run.reward >= 1
				? theme.fg("ok", "verifier passed")
				: theme.fg("error", "verifier failed");
	const body = [
		verdict,
		"",
		fact("Task", run.task),
		fact("Model", run.model ?? (run.kind === "local" ? "none · recorded cell" : null)),
		fact("Kind", run.kind === "local" ? "local run on a recording" : "Harbor trial"),
		fact("Cells", String(run.cells)),
		fact("Started", run.started),
		"",
		...wrap(theme.fg("dim", "Enter opens it in Replay."), width),
	];
	if (!workspace.runs.runs.length) {
		body.push(
			"",
			...wrap(theme.fg("muted", `No runs in ${shortPath(workspace.runs.directory, 60)} yet.`), width),
			...wrap(theme.fg("dim", "Point --output there, or open another folder with --runs DIR."), width),
		);
	}
	const source = { flag: "--runs", env: "ROBO_PI_RUNS", default: "default folder" }[workspace.runs.source];
	return {
		title: run.name,
		meta: theme.fg("dim", run.bundled ? "bundled" : run.kind),
		body,
		side: [
			...sideSection(theme, "Path", wrap(theme.fg("dim", shortPath(run.path, 400)), sideWidth)),
			...sideSection(theme, "Runs folder", [
				...wrap(theme.fg("text", shortPath(workspace.runs.directory, 400)), sideWidth),
				theme.fg("dim", source),
			]),
		],
	};
}

function detailFor(
	theme: Theme,
	workspace: Workspace,
	state: LibraryState,
	width: number,
	sideWidth: number,
): Detail | null {
	const row = currentRow(workspace, state);
	if (!row) return null;
	if (row.kind === "run") return runDetail(theme, workspace, row.run, width, sideWidth);
	if (workspace.inventory.status !== "ready") return null;
	if (row.kind === "tool") return toolDetail(theme, workspace, row.tool, width, sideWidth);
	if (row.kind === "profile") return profileDetail(theme, workspace, row.profile, width, sideWidth);
	return skillDetail(theme, workspace, workspace.inventory.value, row, width, sideWidth);
}

function tabsRow(theme: Theme, workspace: Workspace, state: LibraryState, width: number): string {
	const tabs = LIBRARY_TABS.map((tab) => {
		const text = ` ${TAB_TITLES[tab]} ${tabCount(workspace, tab)} `;
		return tab === state.tab
			? theme.bg(
					"selection",
					theme.bold(theme.fg("text", ` ${TAB_TITLES[tab]} `)) +
						theme.fg("accent", `${tabCount(workspace, tab)} `),
				)
			: theme.fg("muted", text);
	}).join("  ");
	const filter = state.filtering
		? `${theme.fg("accent", "/ ")}${theme.fg("text", state.filter)}${theme.fg("accent", "▏")}`
		: state.filter
			? `${theme.fg("accent", "/ ")}${theme.fg("text", state.filter)}`
			: theme.fg("dim", `/ filter ${TAB_TITLES[state.tab].toLowerCase()}…`);
	return fit(` ${tabs}      ${filter}`, width);
}

function hints(state: LibraryState, row: LibraryRow | undefined): KeyHint[] {
	if (state.filtering) {
		return [
			{ keys: ["robo.up", "robo.down"], action: "move" },
			{ keys: "robo.expand", action: "keep filter" },
			{ keys: "robo.erase", action: "delete" },
			{ keys: "robo.back", action: "clear" },
		];
	}
	if (state.focus === "detail") {
		return [
			{ keys: ["robo.up", "robo.down"], action: "scroll" },
			{ keys: "robo.pane", action: "next tab" },
			{ keys: "robo.back", action: "back to list" },
		];
	}
	const toggle =
		row?.kind === "profile"
			? "use for next run"
			: row && row.kind !== "run" && row.kind !== "heading"
				? "include/exclude"
				: null;
	return [
		{ keys: "robo.pane", action: "next tab" },
		{ keys: ["robo.up", "robo.down"], action: "move" },
		...(toggle ? [{ keys: "robo.toggle" as const, action: toggle }] : []),
		{ keys: "robo.expand", action: row?.kind === "run" ? "replay" : "read" },
		{ keys: "robo.newRun", action: "new run" },
		{ keys: "robo.filter", action: "filter" },
		{ keys: "robo.back", action: state.filter ? "clear" : "back" },
	];
}

function status(theme: Theme, workspace: Workspace, state: LibraryState): string {
	if (state.message) return theme.fg("error", state.message);
	if (state.tab === "runs")
		return theme.fg("dim", `${workspace.runs.runs.length} in ${shortPath(workspace.runs.directory, 32)}`);
	const { inventory } = workspace;
	if (inventory.status !== "ready") return "";
	if (state.tab === "skills") {
		const counts = skillCounts(inventory.value, workspace.selection);
		return theme.fg("dim", `${counts.readable} readable · ${counts.excluded} excluded`);
	}
	if (state.tab === "tools") {
		const counts = toolCounts(inventory.value, workspace.selection);
		return theme.fg("dim", `${counts.selected} registered · ${counts.excluded} excluded`);
	}
	const ready = inventory.value.profiles.items.filter((profile) => profile.ready).length;
	return theme.fg("dim", `${ready} ready · next run: ${workspace.selection.profile ?? "no profile chosen"}`);
}

/** Library: Skills, Tools, Models and Runs, one list-detail-side layout and one key model for all four. */
export function renderLibrary(workspace: Workspace, state: LibraryState, context: ScreenContext): ScreenFrame {
	const { theme, keys, width, height } = context;
	const paneHeight = Math.max(8, height - 5);
	const left = Math.max(30, Math.min(46, Math.round(width * 0.28)));
	const right = Math.max(28, Math.min(44, Math.round(width * 0.24)));
	const middle = width - left - right - 2;
	const detail = detailFor(theme, workspace, state, middle - 4, right - 4);
	const bodyRows = detail?.body ?? [];
	const maxScroll = Math.max(0, bodyRows.length - (paneHeight - 2));
	const scroll = Math.min(state.detailScroll, maxScroll);
	const more =
		maxScroll > 0
			? theme.fg("dim", `${scroll + 1}–${Math.min(bodyRows.length, scroll + paneHeight - 2)} of ${bodyRows.length}`)
			: "";
	const panes = columns(
		[
			panel(theme, listPane(theme, workspace, state, left - 4, paneHeight - 2), {
				title: TAB_TITLES[state.tab],
				width: left,
				height: paneHeight,
				focus: state.focus === "list",
			}),
			panel(theme, bodyRows.slice(scroll), {
				title: detail?.title ?? "",
				width: middle,
				height: paneHeight,
				focus: state.focus === "detail",
				meta: detail ? `${detail.meta}${more ? theme.fg("faint", " · ") + more : ""}` : undefined,
			}),
			panel(theme, detail?.side ?? [], { title: "", width: right, height: paneHeight }),
		],
		[left, middle, right],
	);
	const lines = [
		header(
			theme,
			["library", TAB_TITLES[state.tab].toLowerCase()],
			theme.fg("dim", "selection applies to the next run"),
			width,
		),
		"",
		tabsRow(theme, workspace, state, width),
		"",
		...panes,
	];
	const body = frameRows(lines, width, height - 1);
	const summary = status(theme, workspace, state);
	const all = hints(state, currentRow(workspace, state));
	const fits = visibleWidth(keyHints(theme, keys, all)) + visibleWidth(summary) + 4 <= width;
	const shown = fits ? all : all.filter((hint) => hint.keys !== "robo.newRun");
	body.push(footer(theme, keys, shown, summary, width));
	return {
		lines: body.map((line) => fit(line, width)),
		images: [],
		scroll: { transcript: 0, evidence: 0, detail: maxScroll },
	};
}

/** What a key did in the Library: a new state (and selection), open a run, or go back a screen. */
export type LibraryResult =
	| { kind: "state"; state: LibraryState; selection?: RunSelection }
	| { kind: "replay"; path: string }
	| { kind: "newrun" }
	| { kind: "back" };

/** The text a key types, or undefined for control keys. Kitty keyboard-protocol keys are decoded first. */
export function printable(data: string): string | undefined {
	const kitty = decodeKittyPrintable(data);
	if (kitty !== undefined) return kitty;
	const control = [...data].some((char) => {
		const code = char.charCodeAt(0);
		return code < 32 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
	});
	return control ? undefined : data;
}

function move(workspace: Workspace, state: LibraryState, delta: number): LibraryState {
	const rows = libraryRows(workspace, state).filter((row) => row.id !== null);
	if (!rows.length) return state;
	const at = Math.max(
		0,
		rows.findIndex((row) => row.id === currentRow(workspace, state)?.id),
	);
	const next = rows[Math.max(0, Math.min(rows.length - 1, at + delta))]!;
	return { ...state, selected: { ...state.selected, [state.tab]: next.id }, detailScroll: 0 };
}

function toggle(workspace: Workspace, row: LibraryRow | undefined): RunSelection | undefined {
	const selection = workspace.selection;
	switch (row?.kind) {
		case "method":
			return toggleMethod(selection, row.group, row.method.name);
		case "group":
			return toggleGroup(selection, row.group);
		case "bundle":
			return toggleBundle(selection, row.bundle.name);
		case "tool":
			return toggleTool(selection, row.tool);
		case "profile":
			return toggleProfile(selection, row.profile.name);
		default:
			return undefined;
	}
}

/**
 * Library keys, k9s style: / filters, enter opens, esc goes back one level, tab moves to the next tab, space
 * includes or excludes for the next run, n opens New run with the selection. Returns undefined for keys the app
 * handles (keys, glossary).
 */
export function updateLibrary(
	workspace: Workspace,
	state: LibraryState,
	data: string,
	keys: KeybindingsManager,
	frame: ScreenFrame | undefined,
): LibraryResult | undefined {
	const next = (changed: LibraryState): LibraryResult => ({ kind: "state", state: { ...changed, message: null } });
	if (state.filtering) {
		if (keys.matches(data, "robo.expand")) return next({ ...state, filtering: false });
		if (keys.matches(data, "robo.erase"))
			return next({ ...state, filter: state.filter.slice(0, -1), detailScroll: 0 });
		const text = printable(data);
		if (text !== undefined) return next({ ...state, filter: state.filter + text, detailScroll: 0 });
		if (keys.matches(data, "robo.up")) return next(move(workspace, state, -1));
		if (keys.matches(data, "robo.down")) return next(move(workspace, state, 1));
		if (keys.matches(data, "robo.back")) return next({ ...state, filter: "", filtering: false });
		return next(state);
	}
	if (keys.matches(data, "robo.newRun")) return { kind: "newrun" };
	if (keys.matches(data, "robo.pane")) {
		const tab = LIBRARY_TABS[(LIBRARY_TABS.indexOf(state.tab) + 1) % LIBRARY_TABS.length]!;
		return next({ ...state, tab, focus: "list", detailScroll: 0 });
	}
	if (keys.matches(data, "robo.toggle")) {
		const selection = toggle(workspace, currentRow(workspace, state));
		return selection ? { kind: "state", state, selection } : undefined;
	}
	if (state.focus === "detail") {
		if (keys.matches(data, "robo.back")) return next({ ...state, focus: "list" });
		const delta = keys.matches(data, "robo.up") ? -1 : keys.matches(data, "robo.down") ? 1 : 0;
		if (!delta) return undefined;
		const limit = frame?.scroll?.detail ?? 0;
		return next({ ...state, detailScroll: Math.max(0, Math.min(limit, state.detailScroll + delta)) });
	}
	if (keys.matches(data, "robo.up")) return next(move(workspace, state, -1));
	if (keys.matches(data, "robo.down")) return next(move(workspace, state, 1));
	if (keys.matches(data, "robo.filter")) return next({ ...state, filtering: true });
	if (keys.matches(data, "robo.expand")) {
		const row = currentRow(workspace, state);
		if (row?.kind === "run") return { kind: "replay", path: row.run.path };
		return row ? next({ ...state, focus: "detail", detailScroll: 0 }) : undefined;
	}
	if (keys.matches(data, "robo.back")) return state.filter ? next({ ...state, filter: "" }) : { kind: "back" };
	return undefined;
}
