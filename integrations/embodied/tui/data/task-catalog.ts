import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface EfeTask {
	id: string;
	benchmark: string;
}

function directories(path: string): string[] {
	try {
		return readdirSync(path, { withFileTypes: true })
			.filter((item) => item.isDirectory() && !/[\p{Cc}\p{Cf}]/u.test(item.name))
			.map((item) => item.name)
			.sort();
	} catch {
		return [];
	}
}

function file(path: string): boolean {
	try {
		return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
	} catch {
		return false;
	}
}

/** Snapshot only the two EFE directory levels when opening the picker. Python validates task metadata at staging. */
export function scanEfeTasks(root: string): EfeTask[] {
	const tasks = join(root, "tasks");
	const entries = new Map<string, EfeTask | null>();
	for (const benchmark of directories(tasks)) {
		const suite = join(tasks, benchmark);
		for (const id of directories(suite)) {
			if (!/^[^-\s]\S*-(standard|realtime)$/.test(id)) continue;
			const dir = join(suite, id);
			if (!file(join(dir, "task.toml"))) continue;
			// Staging resolves --task across every suite. Even an incomplete second copy makes an ID ambiguous.
			const complete =
				!entries.has(id) &&
				["DIGEST", "instruction.md", "environment/Dockerfile", "environment/docker-compose.yaml"].every((name) =>
					file(join(dir, name)),
				);
			entries.set(id, complete ? { benchmark, id } : null);
		}
	}
	return [...entries.values()].filter((task) => task !== null);
}

export function searchTasks(tasks: readonly EfeTask[], benchmark: string, query: string): EfeTask[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	return tasks.filter((task) => {
		if (benchmark && task.benchmark !== benchmark) return false;
		const text = `${task.benchmark} ${task.id}`.toLowerCase();
		return words.every((word) =>
			word === "standard" || word === "realtime" ? task.id.endsWith(`-${word}`) : text.includes(word),
		);
	});
}
