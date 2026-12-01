import { readFile } from "node:fs/promises";
import { request } from "node:http";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { imageResultText, isImageRef, projectImageHistory, type ReplImageRef } from "./image-history.ts";

interface Reply {
	value: unknown;
	modelText?: string;
	methodTexts?: string[];
	images: ({ path: string; mimeType: string } & Partial<ReplImageRef>)[];
	isError: boolean;
}

// A synchronous cell can wait for an entire public episode before returning its first byte.
function executeCell(url: string, headers: Record<string, string>, args: unknown, signal?: AbortSignal): Promise<Reply> {
	return new Promise((resolve, reject) => {
		const body = JSON.stringify(args);
		const req = request(new URL("python", url), {
			method: "POST",
			headers: { ...headers, "Content-Length": Buffer.byteLength(body) },
			signal,
		}, (response) => {
			let result = "";
			response.setEncoding("utf8");
			response.on("data", (chunk: string) => { result += chunk; });
			response.on("error", reject);
			response.on("end", () => {
				try {
					if (response.statusCode !== 200) throw new Error(`Python service HTTP ${response.statusCode}: ${result}`);
					resolve(JSON.parse(result) as Reply);
				} catch (error) {
					reject(error);
				}
			});
		});
		req.on("error", reject);
		req.end(body);
	});
}

export default function embodied(pi: ExtensionAPI) {
	const token = process.env.PI_EMBODIED_TOOLS_TOKEN;
	const replUrl = process.env.PI_EMBODIED_REPL_URL;
	if (!replUrl || !token) throw new Error("Start the Pi Embodied REPL before loading this extension.");
	const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

	pi.on("context", (event, ctx) => {
		const limit = ctx.model?.inputLimits?.images?.maxPerRequest;
		if (limit !== undefined) return { messages: projectImageHistory(event.messages, limit) };
	});
	pi.on("session_start", () => {
		const index: Record<string, string> = JSON.parse(process.env.PI_EMBODIED_METHOD_INDEX ?? "{}");
		const ready = (process.env.PI_EMBODIED_READY_TOOLS ?? "").split(", ").filter(Boolean);
		const methods = Object.entries(index).map(([name, condition]) => `${condition} → ${name}`);
		const methodHint = process.env.PI_EMBODIED_SKILL_READING === "on_demand"
			? "\nUse read_method(name) to load a skill when it fits the task.\n"
			: "\nBefore the first movement, choose a matching method with read_method(name) and end the cell. " +
				"You can observe, inspect the spec and compute in that cell. Act after the next model request receives the complete method.\n";
		pi.registerTool({
			label: "Python",
			executionMode: "sequential",
			name: "python",
			description:
				"Run Python in this trial's persistent workspace. " +
				(ready.length ? "Prefer the preloaded robot: call and combine known robot methods directly; " +
					"use robot.brief() to discover capabilities and robot.help(name) for arguments. " : "") +
				(ready.includes("robot_spec") ? "Use robot.capabilities()['spec'] for the full protocol. " : "") +
				"Write Python for capabilities you still need. " +
				"When the next action depends on the outcome, use measured feedback to choose it in the same Python cell. " +
				"If you need to inspect an image yourself, show the relevant view and end the cell. Batch independent actions. " +
				"Use show(image_or_ref) to display a saved view and pathlib.Path to read saved outputs or edit gen.py." +
				(ready.length ? " A native r from the task example provides the same tools through r.tools." : "") +
				(ready.includes("pixel_to_world") ? " Reuse its bound Result, for example " +
					"r.tools.pixel_to_world(observation=obs, camera=cam, pixels=[uv])." : "") +
				(ready.length ? " Use the existing geometry, grounding, kinematics and action methods before implementing " +
					"an equivalent calculation." : "") +
				(process.env.PI_EMBODIED_READY_TOOLS ? `\nTools ready in this trial: ${process.env.PI_EMBODIED_READY_TOOLS}.` : "") +
				(methods.length ? methodHint + methods.join("\n") : ""),
			parameters: Type.Object({ code: Type.String({ description: "Python source to run in the shared kernel." }) }),
			async execute(id, args, signal) {
				const { value, modelText, images, isError, methodTexts } = await executeCell(
					replUrl, { ...headers, "X-Pi-Tool-Call": id }, args, signal,
				);
				const pictures = await Promise.all(images.map(async ({ path, mimeType }) => ({
					type: "image" as const, mimeType, data: (await readFile(path, { signal })).toString("base64"),
				})));
				const base = modelText ?? JSON.stringify(value);
				const text = images.every(isImageRef) ? imageResultText(base, images, images.length) : base;
				return {
					content: [{ type: "text", text }, ...(methodTexts ?? []).map(body => ({ type: "text" as const, text: body })), ...pictures],
					details: { value, images, ...(images.length > 0 && { modelText: base }) }, isError,
				};
			},
		});
		pi.setActiveTools(["python"]);
	});
}
