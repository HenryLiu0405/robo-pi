const OPEN = "data-open";

function place(host: HTMLElement) {
	const card = host.querySelector<HTMLElement>(":scope > .hc-card");
	if (!card) return;
	card.style.setProperty("--shift", "0px");
	const r = card.getBoundingClientRect();
	const pad = 12;
	let shift = 0;
	if (r.left < pad) shift = pad - r.left;
	else if (r.right > window.innerWidth - pad) shift = window.innerWidth - pad - r.right;
	card.style.setProperty("--shift", `${shift}px`);
}

function open(host: HTMLElement) {
	for (const other of document.querySelectorAll<HTMLElement>(`.hc[${OPEN}]`)) {
		if (other !== host) other.removeAttribute(OPEN);
	}
	host.setAttribute(OPEN, "");
	place(host);
}

function close(host: HTMLElement) {
	host.removeAttribute(OPEN);
}

for (const host of document.querySelectorAll<HTMLElement>(".hc")) {
	let timer = 0;
	host.addEventListener("pointerenter", (e) => {
		if (e.pointerType !== "mouse") return;
		window.clearTimeout(timer);
		timer = window.setTimeout(() => open(host), 120);
	});
	host.addEventListener("pointerleave", (e) => {
		if (e.pointerType !== "mouse") return;
		window.clearTimeout(timer);
		timer = window.setTimeout(() => close(host), 160);
	});
	host.addEventListener("focus", () => open(host));
	host.addEventListener("blur", (e) => {
		if (!host.contains(e.relatedTarget as Node | null)) close(host);
	});
	host.addEventListener("click", (e) => {
		if ((e.target as HTMLElement).closest(".hc-card a")) return;
		if (host.hasAttribute(OPEN) && document.activeElement !== host) close(host);
		else open(host);
	});
}

document.addEventListener("keydown", (e) => {
	if (e.key !== "Escape") return;
	for (const host of document.querySelectorAll<HTMLElement>(`.hc[${OPEN}]`)) close(host);
});

document.addEventListener("pointerdown", (e) => {
	for (const host of document.querySelectorAll<HTMLElement>(`.hc[${OPEN}]`)) {
		if (!host.contains(e.target as Node)) close(host);
	}
});
