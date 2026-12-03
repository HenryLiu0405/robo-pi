import { type Ablation, type CellKey, ablations, noiseBand } from "../data/ablations";
import { delta } from "./phrase";
import { baseConfig, baseLayout, DOT, loadPlotly, onThemeChange, type Palette, palette, shift } from "./plotly-theme";
import { bindPlotlyTip } from "./tip";

export type Filter = "all" | "clean";

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const value = (a: Ablation, f: Filter) => (f === "all" ? a.all.net : a.clean.net);

export async function mountForest(el: HTMLElement, initial: { cell: CellKey; filter: Filter }) {
	const Plotly = await loadPlotly();
	const rows = [...ablations].reverse();
	const labels = rows.map((a) => a.label);
	let state = { ...initial };

	const hover = (a: Ablation, f: Filter) =>
		f === "all"
			? `<b>${a.label}</b><br>solves ${delta(a.all.net, a.all.pairs)}<br>${a.all.gains} gained, ${a.all.losses} lost, p = ${a.all.p}`
			: `<b>${a.label}</b><br>solves ${delta(a.clean.net, a.clean.pairs)} outside the slow window<br>${a.clean.gains} gained, ${a.clean.losses} lost, p = ${a.clean.p}`;

	const build = (c: Palette) => {
		const on = (a: Ablation) => a.cell === state.cell;
		const stat = (a: Ablation) => (state.filter === "all" ? a.all : a.clean);
		const sig = (a: Ablation) => stat(a).p < 0.05;
		const xs = rows.map((a) => value(a, state.filter));
		const ghost = rows.map((a) => value(a, state.filter === "all" ? "clean" : "all"));
		const segX: (number | null)[] = [];
		const segY: (string | null)[] = [];
		rows.forEach((a, i) => {
			segX.push(xs[i], ghost[i], null);
			segY.push(a.label, a.label, null);
		});
		const hue = (a: Ablation, i: number) => (sig(a) ? shift(c, xs[i]) : c.ink3);
		const data = [
			{ type: "scatter", mode: "lines", x: segX, y: segY, line: { color: c.ruleStrong, width: 1.5 }, hoverinfo: "skip" },
			{ type: "scatter", mode: "markers", x: ghost, y: labels, marker: { size: DOT, color: "rgba(0,0,0,0)", line: { color: c.ruleStrong, width: 1.5 } }, hoverinfo: "skip" },
			{
				type: "scatter",
				mode: "markers+text",
				x: xs,
				y: labels,
				text: rows.map((a, i) => (on(a) ? (xs[i] < 0 ? `${Math.abs(xs[i])} fewer` : xs[i] > 0 ? `${xs[i]} more` : "same") : "")),
				textposition: "top center",
				textfont: { family: c.sans, size: 12, color: c.ink2 },
				cliponaxis: false,
				marker: {
					size: DOT,
					opacity: rows.map((a) => (on(a) ? 1 : 0.35)),
					color: rows.map((a, i) => (sig(a) ? hue(a, i) : c.bg)),
					line: { color: rows.map(hue), width: rows.map((a) => (sig(a) ? 0 : 1.75)) },
				},
				customdata: rows.map((a) => hover(a, state.filter)),
				hoverinfo: "none",
			},
		];
		const base = baseLayout(c);
		const layout = {
			...base,
			height: 420,
			margin: { l: 8, r: 14, t: 26, b: 44 },
			xaxis: {
				...base.xaxis,
				range: [-31, 15],
				tickvals: [-30, -20, -10, 0, 10],
				ticktext: ["−30", "−20", "−10", "0", "+10"],
				title: { text: "Change in tasks solved, against the full harness", font: { size: 11, color: c.ink3 }, standoff: 10 },
			},
			yaxis: {
				...base.yaxis,
				categoryorder: "array",
				categoryarray: labels,
				tickfont: {
					size: 12,
					color: c.ink2,
				},
			},
			shapes: [
				{ type: "rect", xref: "x", yref: "paper", x0: noiseBand.lo, x1: noiseBand.hi, y0: 0, y1: 1, fillcolor: c.band, line: { width: 0 }, layer: "below" },
				{ type: "line", xref: "x", yref: "paper", x0: 0, x1: 0, y0: 0, y1: 1, line: { color: c.ruleStrong, width: 1 }, layer: "below" },
			],
			annotations: [
				{
					xref: "x",
					yref: "paper",
					x: (noiseBand.lo + noiseBand.hi) / 2,
					y: 1,
					yanchor: "bottom",
					text: "rerun noise",
					showarrow: false,
					font: { size: 10.5, color: c.ink3 },
				},
			],
			transition: { duration: reduced() ? 0 : 650, easing: "cubic-in-out" },
		};
		return { data, layout };
	};

	const first = build(palette(el));
	await Plotly.newPlot(el, first.data, first.layout, baseConfig);
	bindPlotlyTip(el);

	const render = () => {
		const next = build(palette(el));
		return Plotly.react(el, next.data, next.layout, baseConfig);
	};

	onThemeChange(render);

	return {
		set(next: Partial<typeof state>) {
			state = { ...state, ...next };
			return render();
		},
	};
}
