// Figure 10's arithmetic and geometry, shared by the build-time drawing and the browser.
// Thresholds live on a log axis from 0.1 to 10 cm, addressed by u in [0, 1].

export interface Task {
	name: string;
	medium: number[];
	xhigh: number[];
}

export const STEPS = 80;
export const CURVES = { w: 420, h: 250, left: 40 };
export const TASKS = { w: 420, h: 250, left: 34, top: 40, range: 125 };

export const thresholdMm = (u: number) => 10 ** (2 * u);
export const cm = (u: number) => {
	const v = thresholdMm(u) / 10;
	return String(parseFloat(v.toFixed(v < 1 ? 2 : 1)));
};

export const over = (errors: number[], mm: number) => errors.reduce((n, e) => n + (e > mm ? 1 : 0), 0);
export const share = (errors: number[], mm: number) => (100 * over(errors, mm)) / errors.length;
export const change = (task: Task, mm: number) => share(task.xhigh, mm) - share(task.medium, mm);

export const signed = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1);

export const x = (u: number) => CURVES.left + u * (CURVES.w - CURVES.left);
export const y = (pct: number) => CURVES.h * (1 - pct / 100);
export const curve = (errors: number[]) =>
	Array.from({ length: 121 }, (_, i) => `${i ? "L" : "M"}${x(i / 120).toFixed(1)} ${y(share(errors, thresholdMm(i / 120))).toFixed(1)}`).join("");

export const taskStep = (count: number) => (TASKS.w - TASKS.left) / count;
export const taskX = (i: number, count: number) => TASKS.left + taskStep(count) * (i + 0.5);
export const taskY = (pts: number) => (TASKS.h * (TASKS.top - pts)) / TASKS.range;
export const taskColor = (pts: number) => (pts < 0 ? "var(--hue-model)" : pts > 0 ? "var(--ink-3)" : "var(--rule-strong)");
