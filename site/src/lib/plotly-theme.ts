// One Plotly look for every data chart on the site: no toolbar, no zoom, site fonts and colors,
// re-rendered when the reader switches between light and dark.

export type PlotlyModule = {
	newPlot: (el: HTMLElement, data: object[], layout: object, config: object) => Promise<unknown>;
	react: (el: HTMLElement, data: object[], layout: object, config: object) => Promise<unknown>;
	animate: (el: HTMLElement, frame: object, opts: object) => Promise<unknown>;
	Plots: { resize: (el: HTMLElement) => void };
};

let plotly: Promise<PlotlyModule> | null = null;

export function loadPlotly(): Promise<PlotlyModule> {
	plotly ??= import("plotly.js-basic-dist-min").then((m) => (m.default ?? m) as PlotlyModule);
	return plotly;
}

export function palette(scope: Element = document.documentElement) {
	const css = getComputedStyle(scope);
	const v = (name: string) => css.getPropertyValue(name).trim();
	return {
		ink: v("--ink"),
		ink2: v("--ink-2"),
		ink3: v("--ink-3"),
		rule: v("--rule"),
		ruleStrong: v("--rule-strong"),
		surface: v("--surface"),
		bg: v("--bg"),
		accent: v("--accent"),
		accentInk: v("--accent-ink"),
		model: v("--model"),
		band: v("--band"),
		sans: v("--font-sans"),
		mono: v("--font-mono"),
	};
}

export type Palette = ReturnType<typeof palette>;

export function baseLayout(c: Palette) {
	return {
		paper_bgcolor: "rgba(0,0,0,0)",
		plot_bgcolor: "rgba(0,0,0,0)",
		font: { family: c.sans, size: 12, color: c.ink2 },
		showlegend: false,
		dragmode: false,
		hovermode: "closest",
		hoverlabel: {
			bgcolor: c.surface,
			bordercolor: c.ruleStrong,
			font: { family: c.sans, size: 12, color: c.ink },
			align: "left",
		},
		xaxis: {
			fixedrange: true,
			showline: false,
			zeroline: false,
			gridcolor: c.rule,
			gridwidth: 1,
			ticks: "",
			tickfont: { size: 11, color: c.ink3 },
		},
		yaxis: {
			fixedrange: true,
			showline: false,
			zeroline: false,
			showgrid: false,
			ticks: "",
			automargin: true,
			tickfont: { size: 12, color: c.ink2 },
		},
	};
}

export const baseConfig = {
	displayModeBar: false,
	responsive: true,
	scrollZoom: false,
	doubleClick: false,
	showTips: false,
	displaylogo: false,
};

export function onThemeChange(fn: () => void) {
	const obs = new MutationObserver(fn);
	obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
	return () => obs.disconnect();
}
