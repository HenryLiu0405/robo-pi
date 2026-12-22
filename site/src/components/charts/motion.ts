// Figure 10's arithmetic and geometry, shared by the build-time drawing and the browser.
// Thresholds live on a log axis from 0.1 to 10 cm, addressed by u in [0, 1].

export interface Task {
	name: string;
	medium: number[];
	xhigh: number[];
}

export const STEPS = 80;
// Coordinates are those of the image this figure replaced; each panel is a window onto them.
export const CURVES = { from: 0, width: 700, left: 117, right: 657, base: 387, unit: 3.25 };
export const TASKS = { from: 735, width: 675, left: 837, right: 1392, zero: 161, unit: 2.827 };

export const thresholdMm = (u: number) => 10 ** (2 * u);
export const cm = (u: number) => {
	const v = thresholdMm(u) / 10;
	return String(parseFloat(v.toFixed(v < 1 ? 2 : 1)));
};

export const over = (errors: number[], mm: number) => errors.reduce((n, e) => n + (e > mm ? 1 : 0), 0);
export const share = (errors: number[], mm: number) => (100 * over(errors, mm)) / errors.length;
export const change = (task: Task, mm: number) => share(task.xhigh, mm) - share(task.medium, mm);

export const signed = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1);

export const x = (u: number) => CURVES.left + u * (CURVES.right - CURVES.left);
export const y = (pct: number) => CURVES.base - pct * CURVES.unit;
export const curve = (errors: number[]) =>
	Array.from({ length: 241 }, (_, i) => {
		const py = y(share(errors, thresholdMm(i / 240))).toFixed(1);
		return i ? `H${x(i / 240).toFixed(1)}V${py}` : `M${x(0)} ${py}`;
	}).join("");

/** Where each series' value sits beside its dot, flipped near an edge so it stays inside the plot. */
export const valueLabel = (series: number, u: number) => {
	const left = series ? u >= 0.2 : u > 0.8;
	return { dx: left ? -14 : 14, dy: series ? 34 : -17, anchor: left ? "end" : "start" };
};

export const taskStep = (count: number) => (TASKS.right - TASKS.left) / count;
export const taskX = (i: number, count: number) => TASKS.left + taskStep(count) * (i + 0.5);
export const taskY = (pts: number) => TASKS.zero - pts * TASKS.unit;
