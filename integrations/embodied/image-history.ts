import type { AgentMessage } from "@earendil-works/pi-agent-core";

export interface ReplImageRef {
	resource_id: string;
	observation_id?: string | null;
	camera?: string | null;
}

/** The retained attachments are always an ordered suffix of this result's original images. */
export function imageResultText(base: string, images: ReplImageRef[], retained: number): string {
	const omitted = images.length - retained;
	const labels = images.map((image, index) => {
		const label = index < omitted ? "Saved image" : `Image ${index - omitted + 1}`;
		const parts = [label, image.resource_id];
		if (image.observation_id) parts.push(`observation_id=${image.observation_id}`);
		if (image.camera) parts.push(`camera=${image.camera}`);
		return parts.join(" ");
	});
	return [base, labels.join("\n")].filter(Boolean).join("\n\n");
}

export function isImageRef<T>(value: T): value is T & ReplImageRef {
	return typeof value === "object" && value !== null && "resource_id" in value && typeof value.resource_id === "string";
}

function isImageLike(part: unknown): boolean {
	if (typeof part !== "object" || part === null || !("type" in part)) return false;
	return part.type === "image" || part.type === "input_image" || part.type === "image_url";
}

interface CellImages {
	count: number;
	results: { index: number; count: number }[];
	reserved: boolean;
}

/** Start a fresh image batch when a Python cell would overflow the current one. */
export function projectImageHistory(messages: AgentMessage[], limit: number): AgentMessage[] {
	if (!Number.isSafeInteger(limit) || limit < 0) return messages;

	const cells = new Map<string, CellImages>();
	const events: (CellImages | number)[] = [];
	let total = 0;
	for (const [index, message] of messages.entries()) {
		if (!("content" in message) || !Array.isArray(message.content)) continue;
		const count = message.content.filter(isImageLike).length;
		if (!count) continue;
		total += count;
		if (message.role !== "toolResult" || message.toolName !== "python" || !message.toolCallId) {
			events.push(count);
			continue;
		}
		let cell = cells.get(message.toolCallId);
		if (!cell) {
			cell = { count: 0, results: [], reserved: false };
			cells.set(message.toolCallId, cell);
			events.push(cell);
		}
		cell.count += count;
		cell.results.push({ index, count });
		cell.reserved ||= message.content.some((part) => isImageLike(part) && part.type !== "image");
	}
	if (total <= limit) return messages;

	const active = new Map<CellImages, number>();
	let budget = limit;
	let used = 0;
	for (const event of events) {
		if (typeof event === "number" || event.reserved) {
			budget = Math.max(0, budget - (typeof event === "number" ? event : event.count));
			// New attachments can shrink the active batch, but never restore a cleared one.
			for (const [cell, kept] of active) {
				if (used <= budget) break;
				active.delete(cell);
				used -= kept;
				if (!active.size && budget) {
					active.set(cell, budget);
					used = budget;
					break;
				}
			}
			continue;
		}
		if (used + event.count > budget) {
			active.clear();
			used = 0;
		}
		const kept = Math.min(event.count, budget);
		if (kept) active.set(event, kept);
		used += kept;
	}

	const omitted = new Map<number, number>();
	for (const cell of cells.values()) {
		if (cell.reserved) continue;
		let left = cell.count - (active.get(cell) ?? 0);
		for (const { index, count } of cell.results) {
			if (!left) break;
			const drop = Math.min(left, count);
			omitted.set(index, drop);
			left -= drop;
		}
	}
	if (!omitted.size) return messages;
	return messages.map((message, index) => {
		let drop = omitted.get(index) ?? 0;
		if (message.role !== "toolResult" || !drop) return message;
		const content = message.content.filter((part) => {
			if (part?.type !== "image" || !drop) return true;
			drop--;
			return false;
		});
		const details = message.details;
		if (details && typeof details === "object" && "images" in details && Array.isArray(details.images)
			&& details.images.every(isImageRef) && content[0]?.type === "text") {
			const retained = content.filter((part) => part.type === "image").length;
			if (typeof details.modelText === "string") {
				content[0] = { ...content[0], text: imageResultText(details.modelText, details.images, retained) };
			} else if ("value" in details) {
				// Older sessions stored a single text block with original image numbers mixed into cell output.
				const totalImages = details.images.length;
				const attached = retained
					? `Currently attached: final ${retained} of ${totalImages} original images, starting at original image ${totalImages - retained + 1}.`
					: "No images from this cell are currently attached.";
				const recorded = typeof details.recordedText === "string" ? details.recordedText : content[0].text;
				content[0] = { ...content[0], text: `${attached}\n\nRecorded cell output (original numbering)\n${recorded}` };
				return { ...message, content, details: { ...details, recordedText: recorded } };
			}
		}
		return { ...message, content };
	});
}
