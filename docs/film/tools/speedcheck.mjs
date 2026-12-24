// speedcheck.mjs : how fast take B really plays the recorded run in the finished film, against the label in the corner. Run it after changing scene/timing.js or words/timeline.js.
import fs from "node:fs";
import { stepB } from "../scene/timing.js";

const TIMELINE = new Function(
	`${fs.readFileSync(new URL("../words/timeline.js", import.meta.url), "utf8")}return TIMELINE;`,
)();
const { B, P, speed } = TIMELINE;
const RECORDED = 25; // steps a second
const PLAYED = 0.8; // seconds in the player for one film second
const HALF = 0.125; // film seconds on each side of a frame
let wrong = 0;
const seen = {};
for (let f = Math.round(B * 24); f < P * 24; f++) {
	const t = f / 24;
	const real = (stepB(t - B + HALF) - stepB(t - B - HALF)) / (2 * HALF) / PLAYED / RECORDED;
	if (real < 0.5) continue; // standing still, or just setting off
	const label = speed.find(([from, to]) => t >= from && t < to)?.[2] ?? "none";
	(seen[label] ??= []).push(real);
}
for (const [label, speeds] of Object.entries(seen)) {
	speeds.sort((a, b) => a - b);
	const middle = speeds[speeds.length >> 1];
	const ok = Math.abs(middle - Number(label)) < 0.05;
	if (!ok) wrong++;
	console.log(
		`label ${label}x: plays at ${middle.toFixed(2)}x over ${speeds.length} moving frames${ok ? "" : ", WRONG LABEL"}`,
	);
}
process.exit(wrong ? 1 : 0);
