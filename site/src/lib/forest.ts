import { type Ablation, type CellKey, ablations, noiseBand } from "../data/ablations";
import { baseConfig, baseLayout, loadPlotly, onThemeChange, type Palette, palette } from "./plotly-theme";

export type Filter = "all" | "clean";

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const signed = (n: number) => (n > 0 ? `+${n}` : n === 0 ? "0" : `−${Math.abs(n)}`);
const value = (a: Ablation, f: Filter) => (f === "all" ? a.all.net : a.clean.net);

export async function mountForest(el: HTMLElement, initial: { cell: CellKey; filter: Filter }) {
	const Plotly = await loadPlotly();
	const rows = [...ablations].reverse();
	const labels = rows.map((a) => a.label);
	let state = { ...initial };

	const hover = (a: Ablation, f: Filter) =>
		f === "all"
			? `<b>${a.label}</b><br>${signed(a.all.net)} tasks (+${a.all.gains} / −${a.all.losses}), p = ${a.all.p}<br>all ${a.all.pairs} pairs<extra></extra>`
			: `<b>${a.label}</b><br>${signed(a.clean.net)} tasks (+${a.clean.gains} / −${a.clean.losses}), p = ${a.clean.p}<br>${a.clean.pairs} pairs outside the slow window<extra></extra>`;

	const build = (c: Palette) => {
		const on = (a: Ablation) => a.cell === state.cell;
		const color = (a: Ablation) => (on(a) ? c.accent : c.ink3);
		const xs = rows.map((a) => value(a, state.filter));
		const ghost = rows.map((a) => value(a, state.filter === "all" ? "clean" : "all"));
		const segX: (number | null)[] = [];
		const segY: (string | null)[] = [];
		rows.forEach((a, i) => {
			segX.push(xs[i], ghost[i], null);
			segY.push(a.label, a.label, null);
		});
		const data = [
			{
				type: "scatter",
				mode: "lines",
				x: segX,
				y: segY,
				line: { color: c.ruleStrong, width: 1.5 },
				hoverinfo: "skip",
			},
			{
				type: "scatter",
				mode: "markers",
				x: ghost,
				y: labels,
				marker: { size: 7, color: "rgba(0,0,0,0)", line: { color: c.ruleStrong, width: 1.25 } },
				hoverinfo: "skip",
			},
			{
				type: "scatter",
				mode: "markers+text",
				x: xs,
				y: labels,
				text: rows.map((a, i) => (on(a) ? signed(xs[i]) : "")),
				textposition: "top center",
				textfont: { family: c.sans, size: 12, color: c.accentInk },
				cliponaxis: false,
				marker: {
					size: rows.map((a) => (on(a) ? 13 : 10)),
					color: rows.map((a) => (state.filter === "all" ? color(a) : c.bg)),
					line: { color: rows.map(color), width: rows.map((a) => (state.filter === "all" ? 0 : on(a) ? 2.5 : 2)) },
				},
				hovertemplate: rows.map((a) => hover(a, state.filter)),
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
				title: { text: "Net tasks gained or lost vs. full harness", font: { size: 11, color: c.ink3 }, standoff: 10 },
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
