/* Hover layer shared by the SVG charts: one tooltip per chart root, filled from data-* attributes
   with textContent only. Marks carry data-tip="line one|line two|…"; the first line is the value. */
function init(root: HTMLElement) {
	if (root.dataset.hchart === "on") return;
	root.dataset.hchart = "on";
	const tip = document.createElement("div");
	tip.className = "hc-tip";
	tip.setAttribute("role", "status");
	tip.hidden = true;
	root.appendChild(tip);
	let cur: Element | null = null;
	function show(el: Element, x: number, y: number) {
		const txt = el.getAttribute("data-tip") || "";
		if (el !== cur) {
			tip.replaceChildren();
			txt.split("|").forEach((line, i) => {
				const d = document.createElement("div");
				d.className = i === 0 ? "hc-v" : "hc-l";
				d.textContent = line;
				tip.appendChild(d);
			});
			cur?.classList.remove("is-hot");
			el.classList.add("is-hot");
			cur = el;
		}
		tip.hidden = false;
		const r = root.getBoundingClientRect();
		const w = tip.offsetWidth, h = tip.offsetHeight;
		let left = x - r.left + 14, top = y - r.top - h - 10;
		if (left + w > r.width - 4) left = x - r.left - w - 14;
		if (top < 0) top = y - r.top + 16;
		tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
	}
	function hide() {
		tip.hidden = true;
		cur?.classList.remove("is-hot");
		cur = null;
	}
	root.addEventListener("pointermove", (e) => {
		const el = (e.target as Element).closest("[data-tip]");
		if (el && root.contains(el)) show(el, e.clientX, e.clientY);
		else hide();
	});
	root.addEventListener("pointerleave", hide);
	root.querySelectorAll<HTMLElement>("[data-tip]").forEach((el) => {
		if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
		el.addEventListener("focus", () => { const b = el.getBoundingClientRect(); show(el, b.left + b.width / 2, b.top); });
		el.addEventListener("blur", hide);
	});
	/* crosshair for step/line plots: the plot area carries data-xs (JSON x positions) and data-tips (JSON) */
	root.querySelectorAll<SVGRectElement>("[data-xs]").forEach((area) => {
		const xs: number[] = JSON.parse(area.getAttribute("data-xs") || "[]");
		const tips: string[] = JSON.parse(area.getAttribute("data-tips") || "[]");
		const svg = area.ownerSVGElement!;
		const hair = svg.querySelector<SVGLineElement>(".hc-hair");
		area.addEventListener("pointermove", (e) => {
			const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
			const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
			let k = 0; for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - p.x) < Math.abs(xs[k] - p.x)) k = i;
			if (hair) { hair.setAttribute("x1", String(xs[k])); hair.setAttribute("x2", String(xs[k])); hair.style.opacity = "1"; }
			area.setAttribute("data-tip", tips[k]);
			cur = null; show(area, e.clientX, e.clientY);
		});
		area.addEventListener("pointerleave", () => { if (hair) hair.style.opacity = "0"; hide(); });
	});
}
function start() { document.querySelectorAll<HTMLElement>(".hchart").forEach(init); }
start();
document.addEventListener("astro:page-load", start);
