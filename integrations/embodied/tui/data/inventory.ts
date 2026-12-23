import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { runPiEmbodied } from "./doctor.ts";

/** The JSON that 'python -m pi_embodied inventory --json' prints (integrations/embodied/pi_embodied/inventory.py). */
export interface JsonSchema {
	type?: string | string[];
	description?: string;
	properties?: Record<string, JsonSchema>;
	required?: string[];
	items?: JsonSchema;
	enum?: unknown[];
	anyOf?: JsonSchema[];
	minItems?: number;
	maxItems?: number;
	minimum?: number;
	maximum?: number;
	minLength?: number;
	additionalProperties?: boolean | JsonSchema;
}

export interface SkillMethod {
	name: string;
	number: string;
	title: string;
	/** The index line in the group's SKILL.md: the situation in which to read this method. */
	when: string;
	/** Repository-relative inside the checkout, absolute elsewhere. */
	path: string;
	sha256: string;
	/** Selected by the flags the inventory ran with (by default: every packaged method). */
	selected: boolean;
	/** How Robo-Pi changed the method from its source, from SNAPSHOT.json. */
	adaptation: string | null;
}

export interface SkillGroup {
	name: string;
	description: string | null;
	path: string;
	methods: SkillMethod[];
}

export interface SkillBundle {
	name: string;
	description: string;
	path: string;
	sha256: string;
	readable: boolean;
	selected: boolean;
}

export interface SkillSnapshot {
	path: string;
	repository: string | null;
	commit: string | null;
	source_path: string | null;
	methods: number | null;
	adaptations: Record<string, string>;
}

export interface ToolEntry {
	name: string;
	description: string;
	input_schema: JsonSchema;
	/** Capabilities the robot must declare before the Tool appears in a trial. */
	requires: string[];
	version: string | null;
	/** "official", or "external:BUNDLE" for a tools.py bundle. */
	source: string;
	bundle: string | null;
	/** Listed from examples/ but not passed with --tool. */
	example: boolean;
	selected: boolean;
}

export interface ProfileVariable {
	name: string;
	role: string;
	set: boolean;
}

export interface Profile {
	name: string;
	model: string | null;
	api: string | null;
	auth: string | null;
	/** A literal public endpoint. Endpoints read from environment variables are never included. */
	url: string | null;
	context_window: number | null;
	max_input_tokens: number | null;
	max_output_tokens: number | null;
	max_images: number | null;
	thinking: string | null;
	request_timeout_seconds: number | null;
	fallbacks: number;
	env: ProfileVariable[];
	ready: boolean;
	missing: string[];
}

export interface Inventory {
	version: 1;
	skills: {
		library: string;
		snapshot: SkillSnapshot | null;
		selection: { general_skills: string; skill_reading: string; include: string[]; exclude: string[] };
		groups: SkillGroup[];
		bundles: SkillBundle[];
		error: string | null;
	};
	tools: {
		official_version: string;
		selection: { official_tools: string; include: string[]; exclude: string[]; bundles: string[] };
		items: ToolEntry[];
		errors: { bundle: string; error: string }[];
	};
	profiles: { path: string; items: Profile[] };
}

export function parseInventory(text: string): Inventory {
	const value = JSON.parse(text) as Inventory;
	if (value.version !== 1 || !Array.isArray(value.skills?.groups)) throw new Error("Unsupported inventory");
	return value;
}

export function loadInventory(path: string): Inventory {
	return parseInventory(readFileSync(path, "utf8"));
}

/** Run the Python inventory. Extra arguments are inventory flags such as --skill DIR or --tool DIR. */
export async function runInventory(
	embodiedDirectory: string,
	args: readonly string[] = [],
	env?: NodeJS.ProcessEnv,
): Promise<Inventory> {
	return parseInventory(await runPiEmbodied(["inventory", "--json", ...args], embodiedDirectory, env));
}

export function methodCount(inventory: Inventory): number {
	return inventory.skills.groups.reduce((sum, group) => sum + group.methods.length, 0);
}

const texts = new Map<string, string | null>();

/** A Skill file's text, read once. Inventory paths are relative to the repository root unless absolute. */
export function skillText(repositoryRoot: string, path: string): string | null {
	const full = isAbsolute(path) ? path : resolve(repositoryRoot, path);
	if (!texts.has(full)) {
		let text: string | null;
		try {
			text = readFileSync(full, "utf8");
		} catch {
			text = null;
		}
		texts.set(full, text);
	}
	return texts.get(full) ?? null;
}
