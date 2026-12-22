// Tooltip markup shared by the build (data-tip attributes) and the browser (figure 10's live values).

export interface TipRow {
	color: string;
	name: string;
	value: string;
	detail?: string;
	on?: boolean;
}

export interface Tip {
	title: string;
	rows: TipRow[];
	foot?: string;
}

export function tipHtml({ title, rows, foot }: Tip) {
	const lines = rows.map(
		(r) =>
			`<span class="hc-tr${r.on ? " on" : ""}"><i style="--c:${r.color}"></i><span>${r.name}</span><span>${r.value}</span><span>${r.detail ?? ""}</span></span>`,
	);
	return `<div class="hc-tip"><b>${title}</b>${lines.join("")}${foot ? `<span class="hc-foot">${foot}</span>` : ""}</div>`;
}

export function tipText({ title, rows, foot }: Tip) {
	const lines = rows.map((r) => [r.name, r.value, r.detail].filter(Boolean).join(" "));
	return `${title}. ${lines.join("; ")}${foot ? `. ${foot}` : ""}`;
}
