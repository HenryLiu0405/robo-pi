import type { Inventory, SkillGroup, ToolEntry } from "./inventory.ts";

/**
 * What the next run will use, kept as the stage flags of 'python -m pi_embodied prepare' and 'batch'. The Library
 * edits it and a later New run screen reads it; selectionFlags turns it into those flags. Defaults come from the
 * inventory (every packaged method and official Tool), so an empty selection means "the defaults".
 *
 * - skills.include / skills.exclude: --include-skill / --exclude-skill, each a group or a method name.
 * - tools.include / tools.exclude: --include-tool / --exclude-tool, official Tool names (exclude also takes
 *   bundle Tool names).
 * - tools.bundles: --tool DIR, Tool bundle directories to load.
 * - profile: --profile NAME from models.json, or null when none is chosen yet.
 */
export interface RunSelection {
	skills: { include: string[]; exclude: string[] };
	tools: { include: string[]; exclude: string[]; bundles: string[] };
	profile: string | null;
}

export function emptySelection(): RunSelection {
	return { skills: { include: [], exclude: [] }, tools: { include: [], exclude: [], bundles: [] }, profile: null };
}

function without(list: readonly string[], value: string): string[] {
	return list.filter((item) => item !== value);
}

function withValue(list: readonly string[], value: string): string[] {
	return list.includes(value) ? [...list] : [...list, value];
}

/** Why a Skill is or is not in the next run. */
export type SkillState = "selected" | "excluded" | "group excluded" | "not selected";

export function methodState(selection: RunSelection, group: SkillGroup, name: string): SkillState {
	const { include, exclude } = selection.skills;
	if (exclude.includes(group.name)) return "group excluded";
	if (exclude.includes(name)) return "excluded";
	const method = group.methods.find((each) => each.name === name);
	return method?.selected || include.includes(name) || include.includes(group.name) ? "selected" : "not selected";
}

export function bundleState(selection: RunSelection, name: string, selected: boolean): SkillState {
	if (selection.skills.exclude.includes(name)) return "excluded";
	return selected ? "selected" : "not selected";
}

/** Include or exclude one method for the next run. */
export function toggleMethod(selection: RunSelection, group: SkillGroup, name: string): RunSelection {
	const skills = selection.skills;
	let next = skills;
	if (skills.exclude.includes(name)) next = { ...skills, exclude: without(skills.exclude, name) };
	else if (skills.include.includes(name)) next = { ...skills, include: without(skills.include, name) };
	else if (methodState(selection, group, name) === "selected")
		next = { ...skills, exclude: [...skills.exclude, name] };
	else if (skills.exclude.includes(group.name)) {
		next = { ...skills, exclude: without(skills.exclude, group.name), include: withValue(skills.include, name) };
	} else next = { ...skills, include: [...skills.include, name] };
	return { ...selection, skills: next };
}

/** Exclude a whole group when any of its methods would be read, otherwise bring the group back. */
export function toggleGroup(selection: RunSelection, group: SkillGroup): RunSelection {
	const names = new Set(group.methods.map((method) => method.name));
	const skills = selection.skills;
	const clean = (list: readonly string[]) => list.filter((item) => !names.has(item) && item !== group.name);
	const anySelected = group.methods.some((method) => methodState(selection, group, method.name) === "selected");
	if (anySelected)
		return {
			...selection,
			skills: { include: clean(skills.include), exclude: [...clean(skills.exclude), group.name] },
		};
	const restored = { ...selection, skills: { include: clean(skills.include), exclude: clean(skills.exclude) } };
	const back = group.methods.some((method) => methodState(restored, group, method.name) === "selected");
	return back
		? restored
		: { ...restored, skills: { ...restored.skills, include: [...restored.skills.include, group.name] } };
}

export function toggleBundle(selection: RunSelection, name: string): RunSelection {
	const { exclude } = selection.skills;
	return {
		...selection,
		skills: { ...selection.skills, exclude: exclude.includes(name) ? without(exclude, name) : [...exclude, name] },
	};
}

export function toolSelected(selection: RunSelection, tool: ToolEntry): boolean {
	const { include, exclude, bundles } = selection.tools;
	if (exclude.includes(tool.name)) return false;
	if (tool.bundle) return tool.selected || bundles.includes(tool.bundle);
	return tool.selected || include.includes(tool.name);
}

/** Official Tools toggle by name. A bundle Tool loads with its bundle, so it toggles the bundle directory. */
export function toggleTool(selection: RunSelection, tool: ToolEntry): RunSelection {
	const tools = selection.tools;
	const on = toolSelected(selection, tool);
	if (tool.bundle) {
		if (tools.exclude.includes(tool.name))
			return { ...selection, tools: { ...tools, exclude: without(tools.exclude, tool.name) } };
		if (on && tools.bundles.includes(tool.bundle))
			return { ...selection, tools: { ...tools, bundles: without(tools.bundles, tool.bundle) } };
		if (on) return { ...selection, tools: { ...tools, exclude: [...tools.exclude, tool.name] } };
		return { ...selection, tools: { ...tools, bundles: [...tools.bundles, tool.bundle] } };
	}
	if (tools.exclude.includes(tool.name))
		return { ...selection, tools: { ...tools, exclude: without(tools.exclude, tool.name) } };
	if (tools.include.includes(tool.name))
		return { ...selection, tools: { ...tools, include: without(tools.include, tool.name) } };
	return on
		? { ...selection, tools: { ...tools, exclude: [...tools.exclude, tool.name] } }
		: { ...selection, tools: { ...tools, include: [...tools.include, tool.name] } };
}

export function toggleProfile(selection: RunSelection, name: string): RunSelection {
	return { ...selection, profile: selection.profile === name ? null : name };
}

/** The stage flags this selection adds to 'python -m pi_embodied prepare'. */
export function selectionFlags(selection: RunSelection): string[] {
	return [
		...(selection.profile ? [`--profile ${selection.profile}`] : []),
		...selection.skills.include.map((name) => `--include-skill ${name}`),
		...selection.skills.exclude.map((name) => `--exclude-skill ${name}`),
		...selection.tools.bundles.map((path) => `--tool ${path}`),
		...selection.tools.include.map((name) => `--include-tool ${name}`),
		...selection.tools.exclude.map((name) => `--exclude-tool ${name}`),
	];
}

/** Methods and bundles the next run can read, and how many the selection removed. */
export function skillCounts(inventory: Inventory, selection: RunSelection): { readable: number; excluded: number } {
	let readable = 0;
	let excluded = 0;
	for (const group of inventory.skills.groups) {
		for (const method of group.methods) {
			const state = methodState(selection, group, method.name);
			if (state === "selected") readable++;
			else if (state !== "not selected") excluded++;
		}
	}
	for (const bundle of inventory.skills.bundles) {
		const state = bundleState(selection, bundle.name, bundle.selected);
		if (state === "selected" && bundle.readable) readable++;
		else if (state === "excluded") excluded++;
	}
	return { readable, excluded };
}

export function toolCounts(inventory: Inventory, selection: RunSelection): { selected: number; excluded: number } {
	const selected = inventory.tools.items.filter((tool) => toolSelected(selection, tool)).length;
	return { selected, excluded: selection.tools.exclude.length };
}
