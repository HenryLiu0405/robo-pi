import assert from "node:assert/strict";
import test from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { imageResultText, projectImageHistory } from "../image-history.ts";

function images(label: string, count: number): ImageContent[] {
	return Array.from({ length: count }, (_, index) => ({
		type: "image",
		mimeType: "image/png",
		data: `${label}-${index}`,
	}));
}

function cell(id: string, pictures: ImageContent[], text = `observation resource:${id}`): ToolResultMessage {
	return {
		role: "toolResult",
		toolName: "python",
		toolCallId: id,
		content: [{ type: "text", text }, ...pictures],
		details: { cell: id },
		isError: false,
		timestamp: 100,
	};
}

function user(label: string, count: number): UserMessage {
	return { role: "user", content: [{ type: "text", text: label }, ...images(label, count)], timestamp: 50 };
}

test("rolls over whole Python cells and preserves text, IDs, details, and replay input", () => {
	const first = Array.from({ length: 17 }, (_, i) => cell(`early-${i}`, images(`early-${i}`, 1)));
	const second = cell("second", images("second", 4));
	const third = cell("third", images("third", 3));
	const history = [...first, second, third];
	for (const message of history) {
		Object.freeze(message.content);
		Object.freeze(message);
	}
	Object.freeze(history);

	const cleared = first.map((message) => ({ ...message, content: [message.content[0]] }));
	assert.strictEqual(projectImageHistory(first, 20), first);
	assert.deepEqual(projectImageHistory([...first, second], 20), [...cleared, second]);
	const projection = projectImageHistory(history, 20);
	assert.deepEqual(projection, [...cleared, second, third]);
	assert.strictEqual(projection[17], second);
	assert.strictEqual(projection[18], third);
	assert.ok(first.every((message) => message.content.length === 2));
	assert.deepEqual(projectImageHistory(history, 20), projection);
	assert.strictEqual(projectImageHistory(projection, 20), projection);
});

test("rollover clears the whole previous batch even when part of it could fit", () => {
	const cells = [6, 6, 6, 3].map((count, index) => cell(`cell-${index}`, images(`cell-${index}`, count)));
	assert.deepEqual(projectImageHistory(cells, 20), [
		...cells.slice(0, -1).map((message) => ({ ...message, content: [message.content[0]] })),
		cells[3],
	]);
});

test("does not rewrite messages when every image already fits", () => {
	const history = [cell("one", images("one", 17)), cell("two", images("two", 25))];
	assert.strictEqual(projectImageHistory(history, 50), history);
	assert.strictEqual(projectImageHistory(history, 42), history);
	assert.strictEqual(projectImageHistory(history, Number.NaN), history);
});

test("reserves attachments from every user message and leaves other tools unmodified", () => {
	const one = user("plan", 2);
	const two = user("followup", 3);
	const other = { ...cell("original", images("other", 2)), toolName: "read" };
	const earlier = cell("older", images("older", 5));
	const newest = cell("newest", images("newest", 9));
	const history: AgentMessage[] = [one, earlier, two, other, newest];
	const projection = projectImageHistory(history, 20);
	assert.deepEqual(projection, [one, { ...earlier, content: [earlier.content[0]] }, two, other, newest]);
	for (const index of [0, 2, 3, 4]) assert.strictEqual(projection[index], history[index]);
	// The relay can protect the provider when reserved attachments alone exceed its limit.
	assert.deepEqual(projectImageHistory(history, 3), [
		one,
		{ ...earlier, content: [earlier.content[0]] },
		two,
		other,
		{ ...newest, content: [newest.content[0]] },
	]);
});

test("retains newest images from an oversized current cell after reserving user attachments", () => {
	const attachment = user("attachment", 2);
	const earlier = cell("pre", images("pre", 4));
	const oversized = cell("over", images("over", 21));
	const projection = projectImageHistory([attachment, earlier, oversized], 20);
	assert.deepEqual(projection, [
		attachment,
		{ ...earlier, content: [earlier.content[0]] },
		{ ...oversized, content: [oversized.content[0], ...oversized.content.slice(-18)] },
	]);
	assert.strictEqual(projection[0], attachment);
});

test("numbers only delivered images and keeps action references when an entire batch becomes history", () => {
	const attachments = user("attachment", 2);
	const refs = Array.from({ length: 20 }, (_, i) => ({ resource_id: `resource:r${i + 1}` }));
	const base = "stdout: Image 9 is my own label\nAction feedback observation:o3 resource:r3";
	const original = {
		...cell("action", images("observed", 20), imageResultText(base, refs, 20)),
		details: { modelText: base, images: refs },
	};
	const messages = [attachments, original];
	const projected = projectImageHistory(messages, 20);
	const result = projected[1];
	assert.ok(result.role === "toolResult" && result.content[0]?.type === "text");
	const text = result.content[0].text;
	assert.ok(text.startsWith(base));
	assert.match(text, /^Saved image resource:r1\nSaved image resource:r2\nImage 1 resource:r3$/m);
	assert.match(text, /^Image 18 resource:r20$/m);
	assert.doesNotMatch(text, /^Image (19|20) /m);
	assert.deepEqual(result.content.slice(1), original.content.slice(3));
	assert.deepEqual(projectImageHistory(messages, 20), projected);
	const retired = projectImageHistory([...messages, cell("later", images("new", 1))], 20)[1];
	assert.ok(retired.role === "toolResult" && retired.content[0]?.type === "text");
	assert.deepEqual(retired.content, [{ type: "text", text: [base, refs.map((r) => `Saved image ${r.resource_id}`).join("\n")].join("\n\n") }]);
	assert.equal(original.content.length, 21);
});

test("later attachments do not resurrect cleared images and last-cell images can still fit", () => {
	const cells = [8, 8, 3, 3].map((count, index) => cell(`cell-${index}`, images(`cell-${index}`, count)));
	const first = projectImageHistory(cells, 20);
	const followup = user("later", 18);
	const projected = projectImageHistory([...cells, followup], 20);
	assert.deepEqual(projected.slice(0, 3), first.slice(0, 3));
	assert.deepEqual(projected[3], { ...cells[3], content: [cells[3].content[0], ...cells[3].content.slice(-2)] });
	assert.strictEqual(projected[4], followup);
});

test("qualifies archived numbering when resuming a result with no separate base text", () => {
	const savedText = "stdout: Image 1 is a label\nAction feedback obs image=3\nImage 3 resource:r3";
	const original = {
		...cell("old", images("archived", 20), savedText),
		details: { value: {}, images: Array.from({ length: 20 }, (_, i) => ({ resource_id: `resource:r${i + 1}` })) },
	};
	const first = projectImageHistory([user("attached", 2), original], 20);
	const second = projectImageHistory(first, 19);
	for (const [result, count] of [[first[1], 18], [second[1], 17]] as const) {
		assert.ok(result.role === "toolResult" && result.content[0]?.type === "text");
		assert.ok(result.content[0].text.includes(`starting at original image ${21 - count}`));
		assert.ok(result.content[0].text.endsWith(savedText));
		assert.equal(result.content[0].text.split("Currently attached:").length, 2);
	}
	assert.equal(original.content[0].type === "text" && original.content[0].text, savedText);
});

test("keeps message order and a replayed image reference without reviving an old cell", () => {
	const [ego] = images("humanclaw-ego", 1);
	const original = cell(
		"action",
		[ego, ...images("other-camera", 3)],
		"Moved forward, pelvis rise +0.16 m, actions_left 9. ego ref resource:ego-1",
	);
	const replayed = cell("recall", [ego], "Saved view resource:ego-1");
	const text: UserMessage = { role: "user", content: "Compare with the earlier view.", timestamp: 101 };
	const newer = cell("position", images("new", 3));
	const projection = projectImageHistory([original, text, replayed, newer], 4);
	assert.deepEqual(projection, [{ ...original, content: [original.content[0]] }, text, replayed, newer]);
	assert.strictEqual(replayed.content[1], ego);
	assert.strictEqual(projection[2], replayed);
});

test("treats repeated tool call IDs as the same batch and retains unknown image shapes", () => {
	const one = cell("same", images("old-a", 2));
	const repeated = cell("same", images("old-b", 2));
	const latest = cell("new", images("new", 2));
	const reserved = {
		...cell("unknown", images("known", 1)),
		content: [...cell("unknown", images("known", 1)).content, { type: "image_url", url: "about:blank" }],
	} as unknown as AgentMessage;
	const projection = projectImageHistory([one, repeated, reserved, latest], 6);
	assert.deepEqual(projection, [
		{ ...one, content: [one.content[0]] },
		{ ...repeated, content: [repeated.content[0]] },
		reserved,
		latest,
	]);
});
