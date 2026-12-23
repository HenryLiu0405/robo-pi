import { hyperlink, type KeybindingsManager } from "@earendil-works/pi-tui";
import { footer, header, type KeyHint } from "../components/chrome.ts";
import { label, panel, selectRow } from "../components/panel.ts";
import { columns, fit, frameRows, wrap } from "../components/text.ts";
import { type EnvironmentConfig, environmentDefaults } from "../data/environment-setup.ts";
import { listModels, type ModelDraft, newModel } from "../data/model-setup.ts";
import type { Workspace } from "../data/workspace.ts";
import { printable } from "./library.ts";
import type { ScreenContext, ScreenFrame } from "./replay.ts";

export type SetupPage = "models" | "environments";
type Input =
	| "name"
	| "model"
	| "url"
	| "key"
	| "contextWindow"
	| "maxOutputTokens"
	| "maxImages"
	| "efeRoot"
	| "agentImage";
type Action = "save" | "test" | "prepare" | "next" | "run" | "login" | "reuse";
type Choice = "profile" | "auth" | "thinking" | "engine" | "advanced";
type Row = { id: Input | Action | Choice; title: string; value?: string; hint?: string; choice?: boolean };

export interface SetupState {
	page: SetupPage;
	models: ModelDraft[];
	index: number;
	draft: ModelDraft;
	config: EnvironmentConfig;
	selected: Row["id"];
	edit?: { field: Input; value: string };
	advanced: boolean;
	busy?: "test" | "prepare" | "login";
	loginUrl?: string;
	message?: string;
	error?: boolean;
	log: string[];
}

export function initialSetup(workspace: Workspace, page: SetupPage): SetupState {
	let models: ModelDraft[] = [];
	let message: string | undefined;
	if (page === "models") {
		try {
			models = listModels();
		} catch (error) {
			message = error instanceof Error ? error.message : "Cannot read model settings";
		}
	}
	const index = models.findIndex((model) => model.name === workspace.selection.profile);
	return {
		page,
		models,
		index,
		draft: models[index] ?? newModel(),
		config: environmentDefaults(),
		selected: page === "models" ? "profile" : "prepare",
		advanced: false,
		log: [],
		message,
		error: !!message,
	};
}

const providers = { bearer: "OpenAI Responses", azure: "Azure Responses", google: "Gemini" };

function fields(state: SetupState): Row[] {
	const { draft, config } = state;
	if (state.page === "environments")
		return [
			{ id: "engine", title: "Container", value: config.engine, choice: true },
			{ id: "efeRoot", title: "EFE checkout", value: config.efeRoot, hint: "Download automatically" },
			{ id: "agentImage", title: "Image manifest", value: config.agentImage, hint: "Build automatically" },
			{
				id: "prepare",
				title: state.busy ? "Preparing…" : state.error ? "Retry preparation" : "Prepare environment",
			},
			{ id: "next", title: "Models" },
			{ id: "run", title: "Choose an EFE task" },
		];
	const rows: Row[] = [
		{ id: "profile", title: "Profile", value: state.models[state.index]?.name ?? "+ New profile", choice: true },
		draft.login
			? {
					id: "auth",
					title: "ChatGPT login",
					value: `Pi · ${draft.saved ? "Connected" : "Sign in again"}`,
				}
			: { id: "auth", title: "Provider", value: providers[draft.auth], choice: true },
		{ id: "name", title: "Profile name", value: draft.name, hint: "e.g. lab" },
		{ id: "model", title: "Model ID", value: draft.model, hint: "Model or deployment ID" },
	];
	if (!draft.login)
		rows.push(
			{ id: "url", title: "Base URL", value: draft.url, hint: "https://…" },
			{
				id: "key",
				title: "API key",
				value: draft.key ? "••••••••" : draft.saved ? "Configured" : "",
				hint: "Enter a key",
			},
		);
	rows.push({
		id: "advanced",
		title: state.advanced ? "▾ Advanced" : "▸ Advanced",
		value: state.advanced ? "" : "Limits & reasoning",
		choice: true,
	});
	if (state.advanced)
		rows.push(
			{ id: "contextWindow", title: "Context window", value: draft.contextWindow },
			{ id: "maxOutputTokens", title: "Max output", value: draft.maxOutputTokens },
			{ id: "maxImages", title: "Max images", value: draft.maxImages },
			{ id: "thinking", title: "Reasoning", value: draft.thinking, choice: true },
		);
	rows.push(
		{ id: "test", title: "Test connection" },
		{ id: "save", title: "Save and use" },
		{ id: "login", title: "Sign in with ChatGPT" },
		{ id: "reuse", title: "Use existing Pi login" },
		{ id: "next", title: "Environments" },
		{ id: "run", title: "Choose an EFE task" },
	);
	return rows;
}

function instructions(state: SetupState, workspace: Workspace): string[] {
	if (state.page === "models") {
		const { login } = state.draft;
		const tips: Partial<Record<Row["id"], string>> = {
			profile: "Use ← → for saved profiles and built-in templates. Select + New profile to add a deployment.",
			auth: login
				? "Your subscription uses a fixed OpenAI endpoint. Select + New profile for a custom endpoint."
				: "Choose the API your deployment serves. Changing provider clears the endpoint and typed key.",
			login: "Sign in with ChatGPT using Pi. This updates the OpenAI login shared with Pi.",
			reuse: "Connect the ChatGPT subscription you already use in Pi. Pi keeps the saved credentials.",
			name: "Use a short name to identify this deployment in New run.",
			model: login
				? "Enter a model ID available to your subscription."
				: "Enter the exact model or deployment ID your provider expects.",
			url:
				state.draft.auth === "google"
					? "Use the Gemini API base URL, including the version."
					: "Include the API version path if required. Leave off /responses.",
			key: "Paste the key here. Leave it blank to keep a configured key for this endpoint.",
			save: "Save this profile as the default for future runs. This does not send a model request.",
			test: "Enter sends one small test request to this deployment. Provider charges may apply.",
			next: "Save your changes before continuing to Environments.",
			run: "Use the saved model and environment. Review the task before starting it.",
		};
		return [
			tips[state.selected] ?? "Use limits and reasoning settings supported by your model.",
			login || state.selected === "login" || state.selected === "reuse"
				? "Choose a model your ChatGPT account can use. Subscription usage limits apply."
				: "Typed keys are stored locally in a separate, owner-only file under ~/.robo-pi. They are not encrypted.",
			"Only Test connection and live trials contact the model.",
		];
	}
	const status = workspace.doctor;
	const checks = status.status === "ready" ? status.value.groups.flatMap((g) => g.checks) : [];
	const focus =
		state.selected === "efeRoot"
			? "Enter a path to an existing EFE checkout or leave blank for the pinned tasks."
			: state.selected === "agentImage"
				? "Use an existing agent-image.json or leave blank to build the agent image."
				: "Prepare Python 3.12, Harbor, EFE tasks and an agent image. Start Docker or Podman first. The initial download and build can take several minutes.";
	return [
		focus,
		...checks
			.filter((c) => ["python", "harbor", "efe_root", "container", "agent_image"].includes(c.id))
			.map((c) => `${(c.status === "ok" ? "✓ " : c.status === "fail" ? "✗ " : "· ") + c.label}   ${c.detail}`),
	];
}

export function renderSetup(workspace: Workspace, state: SetupState, context: ScreenContext): ScreenFrame {
	const { theme, width, height, keys } = context;
	if (state.busy === "login") {
		const url = state.loginUrl;
		const rows = [header(theme, ["Models", "ChatGPT"], "Signing in", width), ""];
		if (url) {
			rows.push(
				theme.fg("accent", hyperlink("Open ChatGPT sign-in", url)),
				...wrap(
					"Complete sign-in in your browser. If the page cannot connect, paste the final redirect URL here.",
					width,
				),
				"",
			);
			// Keep the full address free of borders and indentation for manual copying.
			const address = wrap(url, width);
			if (rows.length + address.length < height) rows.push(...address);
			else rows.push(...wrap("Enlarge the terminal to see the full address.", width));
		} else rows.push("Waiting for ChatGPT…");
		const lines = frameRows(rows, width, height - 1);
		lines.push(footer(theme, keys, [{ keys: "robo.interrupt", action: "cancel" }], "", width));
		return { lines, images: [] };
	}
	const title = state.page === "models" ? "Models" : "Environments";
	const wide = width >= 92;
	const left = wide ? Math.min(72, Math.floor(width * 0.54)) : width;
	const right = wide ? width - left - 1 : width;
	const rows = fields(state);
	const focus = rows.findIndex((r) => r.id === state.selected);
	const infoWidth = Math.max(10, right - 4);
	const status = state.message
		? wrap(theme.fg(state.error ? "error" : "ok", state.message), Math.max(10, width - 4)).slice(0, 3)
		: [];
	const remaining = Math.max(4, height - 4 - status.length);
	const size = wide ? remaining : Math.max(3, Math.min(rows.length + 2, remaining - 4));
	const start = Math.max(0, focus - size + 3);
	const body = rows.slice(start).map((row) => {
		const edit = state.edit?.field === row.id ? state.edit : undefined;
		const caption = fit(theme.fg("text", row.title), Math.min(18, Math.floor(left * 0.4)));
		const text = edit ? (row.id === "key" ? (edit.value ? "••••••••" : "") : edit.value) : row.value;
		const entry = edit
			? theme.fg("accent", `${text?.slice(-Math.max(8, left - 26))}▏`)
			: text
				? theme.fg("text", text)
				: theme.fg("dim", row.hint ?? "");
		const line =
			row.value === undefined
				? theme.fg("accent", `→ ${row.title}`)
				: caption + (row.choice ? theme.fg("dim", "‹ ") + entry + theme.fg("dim", " ›") : `  ${entry}`);
		return selectRow(theme, line, left - 4, state.selected === row.id);
	});
	const main = panel(theme, body, { width: left, height: size, title, focus: true });
	const helpHeight = wide ? remaining : Math.max(3, remaining - size);
	const lines = instructions(state, workspace).flatMap((t) => [...wrap(theme.fg("muted", t), infoWidth), ""]);
	if (state.log.length) {
		const output = state.log.flatMap((t) => wrap(theme.fg("dim", t), infoWidth));
		lines.push(label(theme, "Setup log"), ...output);
	}
	const detail = panel(theme, state.log.length ? lines.slice(-(helpHeight - 2)) : lines, {
		width: right,
		height: helpHeight,
		title: state.busy ? "Working" : "Details",
	});
	const hints: KeyHint[] = state.busy
		? [{ keys: "robo.interrupt", action: "cancel" }]
		: state.edit
			? [
					{ keys: "robo.run", action: "keep" },
					{ keys: "robo.clear", action: "clear" },
					{ keys: "robo.done", action: "cancel" },
				]
			: [
					{ keys: ["robo.up", "robo.down"], action: "move" },
					{ keys: "robo.run", action: "select" },
					{ keys: ["robo.previous", "robo.next"], action: "change" },
					{ keys: "robo.back", action: "back" },
				];
	const screen = frameRows(
		[
			header(
				theme,
				["setup", title],
				theme.fg(
					"dim",
					workspace.selection.profile ? `Active · ${workspace.selection.profile}` : "First live task",
				),
				width,
			),
			"",
			...(wide ? columns([main, detail], [left, right]) : [...main, ...detail]),
			...status.map((line) => `  ${line}`),
		],
		width,
		height - 1,
	);
	screen.push(footer(theme, keys, hints, "", width));
	return { lines: screen, images: [] };
}

export type SetupAction = Action | "cancel" | "back";
type Change = { state: SetupState; action?: SetupAction };

function cycle<T>(values: readonly T[], current: T, delta: number): T {
	return values[(values.indexOf(current) + delta + values.length) % values.length]!;
}

export function updateSetup(state: SetupState, data: string, keys: KeybindingsManager): Change | undefined {
	const change = (patch: Partial<SetupState>): Change => ({
		state: { ...state, message: undefined, error: false, ...patch },
	});
	const { edit, draft, config } = state;
	if (state.busy) return { state, action: keys.matches(data, "robo.interrupt") ? "cancel" : undefined };
	if (edit) {
		if (keys.matches(data, "robo.done")) return change({ edit: undefined });
		if (keys.matches(data, "robo.clear")) return change({ edit: { ...edit, value: "" } });
		if (keys.matches(data, "robo.erase"))
			return change({ edit: { ...edit, value: [...edit.value].slice(0, -1).join("") } });
		if (keys.matches(data, "robo.run")) {
			const field = edit.field;
			const value = edit.value.trim();
			if (field === "efeRoot" || field === "agentImage")
				return change({ edit: undefined, config: { ...config, [field]: value }, log: [] });
			const next = { ...draft, [field]: value };
			if (!draft.login && (field === "url" || field === "name") && value !== draft[field]) {
				next.saved = false;
				next.key = "";
			}
			return change({ edit: undefined, draft: next });
		}
		const paste = data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~") ? data.slice(6, -6).trim() : data;
		const text = printable(paste);
		return text ? change({ edit: { ...edit, value: edit.value + text } }) : { state };
	}
	if (keys.matches(data, "robo.back")) return { state, action: "back" };
	const rows = fields(state);
	const index = rows.findIndex((row) => row.id === state.selected);
	const move = keys.matches(data, "robo.down") ? 1 : keys.matches(data, "robo.up") ? -1 : 0;
	if (move) return change({ selected: rows[Math.max(0, Math.min(rows.length - 1, index + move))]!.id });
	const arrow = keys.matches(data, "robo.previous") ? -1 : keys.matches(data, "robo.next") ? 1 : 0;
	const enter = keys.matches(data, "robo.run");
	if (!enter && !arrow && !keys.matches(data, "robo.edit") && !keys.matches(data, "robo.toggle")) return undefined;
	if (arrow && !rows[index]?.choice) return { state };
	const delta = arrow || 1;
	const id = state.selected;
	switch (id) {
		case "profile": {
			const i = cycle([-1, ...state.models.map((_, i) => i)], state.index, delta);
			return change({ index: i, draft: state.models[i] ?? newModel() });
		}
		case "auth": {
			if (draft.login) return { state };
			const auth = cycle(["bearer", "azure", "google"] as const, draft.auth, delta);
			return change({
				draft: { ...draft, auth, url: newModel(auth).url, key: "", saved: false, thinking: "medium" },
			});
		}
		case "thinking":
			return change({
				draft: {
					...draft,
					thinking: cycle(
						draft.auth === "google" ? ["low", "medium", "high"] : ["low", "medium", "high", "xhigh"],
						draft.thinking,
						delta,
					),
				},
			});
		case "engine":
			return change({ config: { ...config, engine: config.engine === "docker" ? "podman" : "docker" }, log: [] });
		case "advanced":
			return change({ advanced: !state.advanced });
		case "test":
		case "login":
		case "reuse":
		case "save":
		case "prepare":
		case "run":
		case "next":
			if (!enter) return { state };
			if (id === "save" && state.models.some((m, i) => m.name === draft.name && i !== state.index))
				return change({ message: "That profile exists. Select it in Profile to edit it.", error: true });
			return { state, action: id };
		default:
			return change({
				edit: {
					field: id,
					value: id === "efeRoot" || id === "agentImage" ? config[id] : id === "key" ? "" : draft[id],
				},
			});
	}
}
