// Hover, tap and keyboard behaviour shared by the three data figures. A mark is any [data-mark]
// element; pointing at it shows its numbers and fades every [data-k] that has a different key.
import { hideTip, showTip } from "../../lib/tip";

export interface Mark {
	el: HTMLElement | SVGElement;
	html: () => string;
	anchor?: () => { x: number; y: number };
	on?: () => void;
	off?: () => void;
}

let current: Mark | null = null;
let listening = false;

function place(mark: Mark) {
	const box = mark.el.getBoundingClientRect();
	const { x, y } = mark.anchor?.() ?? { x: box.left + box.width / 2, y: box.top };
	showTip(mark.html(), x, y);
}

export function dismiss() {
	const mark = current;
	current = null;
	hideTip();
	if (!mark) return;
	const root = mark.el.closest<HTMLElement>(".hc")!;
	root.classList.remove("is-hot");
	for (const el of root.querySelectorAll(".hot")) el.classList.remove("hot");
	mark.off?.();
}

/** Shows a mark's tooltip and, if the mark has a key, fades the other keys in its figure. */
export function activate(mark: Mark) {
	listen();
	if (current && current.el !== mark.el) dismiss();
	current = mark;
	const root = mark.el.closest<HTMLElement>(".hc")!;
	const key = mark.el.dataset.k;
	root.classList.toggle("is-hot", key !== undefined);
	for (const el of root.querySelectorAll<HTMLElement>("[data-k]")) el.classList.toggle("hot", el.dataset.k === key);
	mark.on?.();
	place(mark);
}

function listen() {
	if (listening) return;
	listening = true;
	// The tooltip is fixed to the viewport, so scrolling would strand it. Focusing a mark can itself
	// scroll the page, so a focused mark keeps its tooltip and moves it.
	addEventListener(
		"scroll",
		() => {
			if (current && current.el === document.activeElement) place(current);
			else dismiss();
		},
		{ passive: true },
	);
	document.addEventListener("pointerdown", (e) => {
		if (current && !(e.target as Element).closest("[data-mark], [data-scrub]")) dismiss();
	});
	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape") dismiss();
	});
}

/** One tab stop per group of marks; arrow keys move within it. */
export function bindMarks(marks: Mark[]) {
	marks.forEach((mark, i) => {
		const { el } = mark;
		el.setAttribute("tabindex", i ? "-1" : "0");
		el.addEventListener("pointerenter", (e) => (e as PointerEvent).pointerType === "mouse" && activate(mark));
		el.addEventListener("pointerleave", (e) => (e as PointerEvent).pointerType === "mouse" && dismiss());
		el.addEventListener("focus", () => activate(mark));
		el.addEventListener("blur", dismiss);
		el.addEventListener("click", () => activate(mark));
		el.addEventListener("keydown", (e) => {
			const key = (e as KeyboardEvent).key;
			if (!key.startsWith("Arrow")) return;
			e.preventDefault();
			const step = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
			const next = marks[(i + step + marks.length) % marks.length].el;
			el.setAttribute("tabindex", "-1");
			next.setAttribute("tabindex", "0");
			next.focus();
		});
	});
}

/** Marks whose tooltip was rendered at build time. */
export function bindStaticMarks(root: ParentNode) {
	bindMarks([...root.querySelectorAll<HTMLElement>("[data-mark]")].map((el) => ({ el, html: () => el.dataset.tip! })));
}
