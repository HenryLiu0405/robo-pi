// One small tooltip for every chart on the site. Plotly charts send their hover points here
// instead of drawing Plotly's own label, so SVG and Plotly figures share one look.

type HoverPoint = { customdata?: unknown };
type HoverEvent = { points: HoverPoint[]; event: MouseEvent };
type PlotlyElement = HTMLElement & { on(name: string, fn: (e: HoverEvent) => void): void };

let tip: HTMLDivElement | null = null;

export function showTip(html: string, x: number, y: number) {
	if (!tip) {
		tip = document.createElement("div");
		tip.className = "chart-tip";
		tip.setAttribute("role", "tooltip");
		document.body.append(tip);
	}
	tip.innerHTML = html;
	tip.dataset.open = "";
	const { width, height } = tip.getBoundingClientRect();
	const left = Math.min(Math.max(8, x - width / 2), innerWidth - width - 8);
	const top = y - height - 14 < 8 ? y + 18 : y - height - 14;
	tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

export function hideTip() {
	if (tip) delete tip.dataset.open;
}

export function bindPlotlyTip(el: HTMLElement) {
	const plot = el as PlotlyElement;
	plot.on("plotly_hover", (e) => {
		const html = e.points.find((p) => typeof p.customdata === "string")?.customdata;
		if (typeof html === "string") showTip(html, e.event.clientX, e.event.clientY);
	});
	plot.on("plotly_unhover", hideTip);
}

export function bindTips(root: HTMLElement) {
	for (const el of root.querySelectorAll<HTMLElement>("[data-tip]")) {
		const at = () => {
			const r = el.getBoundingClientRect();
			showTip(el.dataset.tip!, r.left + r.width / 2, r.top);
		};
		el.addEventListener("pointerenter", at);
		el.addEventListener("focus", at);
		el.addEventListener("pointerleave", hideTip);
		el.addEventListener("blur", hideTip);
	}
}
