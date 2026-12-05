import { type Ablation, type CellKey, ablations, noiseBand } from "../data/ablations";
import { delta } from "./phrase";
import { baseConfig, baseLayout, connectors, DOT, loadPlotly, onThemeChange, type Palette, palette, shift } from "./plotly-theme";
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
			? `<b>${a.label}</b><br>solves ${delta(a.all.net, a.all.pairs)} counting all attempts<br>${a.all.gains} gained, ${a.all.losses} lost, p = ${a.all.p}`
			: `<b>${a.label}</b><br>solves ${delta(a.clean.net, a.clean.pairs)} on valid attempts<br>${a.clean.gains} gained, ${a.clean.losses} lost, p = ${a.clean.p}`;

	const RANGE: [number, number] = [-31, 15];

	const build = (c: Palette) => {
		const on = (a: Ablation) => a.cell === state.cell;
		const xs = rows.map((a) => value(a, state.filter));
		const ghost = rows.map((a) => value(a, state.filter === "all" ? "clean" : "all"));
		const beyond = (x: number) => x < noiseBand.lo || x > noiseBand.hi;
		const seg = connectors(el, RANGE, rows.map((a, i) => ({ a: ghost[i], b: xs[i], y: a.label })));
		const data = [
			{ type: "scatter", mode: "lines", x: seg.x, y: seg.y, line: { color: c.rule, width: 1.5 }, hoverinfo: "skip" },
			{ type: "scatter", mode: "markers", x: ghost, y: labels, marker: { size: DOT, color: "rgba(0,0,0,0)", line: { color: c.ruleStrong, width: 1.25 } }, hoverinfo: "skip" },
			{
				type: "scatter",
				mode: "markers+text",
				x: xs,
				y: labels,
				text: rows.map((a, i) => (on(a) ? (xs[i] < 0 ? Math.abs(xs[i]) + " fewer" : xs[i] > 0 ? xs[i] + " more" : "same") : "")),
				textposition: "top center",
				textfont: { family: c.sans, size: 12, color: c.ink2 },
				cliponaxis: false,
				marker: {
					size: DOT,
					color: xs.map((x) => (beyond(x) ? shift(c, x) : c.bg)),
					line: { color: xs.map((x) => (beyond(x) ? shift(c, x) : c.ink3)), width: xs.map((x) => (beyond(x) ? 0 : 1.75)) },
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
				range: RANGE,
				tickvals: [-30, -20, -10, 0, 10],
				ticktext: ["−30", "−20", "−10", "0", "+10"],
				title: { text: "Change in tasks solved, against the full harness", font: { size: 11, color: c.ink3 }, standoff: 10 },
			},
			yaxis: {
				...base.yaxis,
				categoryorder: "array",
				categoryarray: labels,
				tickvals: labels,
				ticktext: rows.map((a) => (on(a) ? "<b>" + a.label + "</b>" : a.label)),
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

	await render();
	onThemeChange(render);
	let frame = 0;
	addEventListener("resize", () => {
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(() => void render());
	});

	return {
		set(next: Partial<typeof state>) {
			state = { ...state, ...next };
			return render();
		},
	};
}
