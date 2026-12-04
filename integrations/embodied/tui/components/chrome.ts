import type { Keybinding, KeybindingsManager, KeyId } from "@earendil-works/pi-tui";
import type { Theme } from "../theme/palette.ts";
import { fit, spread, visibleWidth } from "./text.ts";

export const PRODUCT = "Robo-Pi";
export const PRODUCT_LINE = "The minimal harness for robots";

const KEY_NAMES: Record<string, string> = {
	up: "↑",
	down: "↓",
	left: "←",
	right: "→",
	escape: "esc",
	enter: "enter",
	tab: "tab",
	space: "space",
};

/** How a key reads in a hint: the first bound key, or a pair of arrows joined. */
export function keyName(keys: readonly KeyId[]): string {
	const first = keys[0];
	if (first === undefined) return "unbound";
	return KEY_NAMES[first] ?? first;
}

export interface KeyHint {
	/** One binding, or two shown together like ← →. */
	keys: Keybinding | readonly [Keybinding, Keybinding];
	action: string;
	/** Show every key bound to a single binding, joined by "/", as in esc/ctrl+c. */
	all?: boolean;
}

export function hintKey(manager: KeybindingsManager, keys: KeyHint["keys"]): string {
	if (typeof keys === "string") return keyName(manager.getKeys(keys));
	const [a, b] = keys.map((id) => keyName(manager.getKeys(id)));
	return a!.length === 1 && b!.length === 1 ? a! + b! : `${a} ${b}`;
}

export function keyHints(theme: Theme, manager: KeybindingsManager, hints: readonly KeyHint[]): string {
	return hints
		.map((hint) => {
			const key =
				hint.all && typeof hint.keys === "string"
					? manager
							.getKeys(hint.keys)
							.map((each) => keyName([each]))
							.join("/")
					: hintKey(manager, hint.keys);
			return `${theme.bold(theme.fg("text", key))} ${theme.fg("dim", hint.action)}`;
		})
		.join(theme.fg("faint", "  ·  "));
}

/** Full-width strip: product, breadcrumbs, and context on the right. The product line shows when it fits. */
export function header(theme: Theme, crumbs: readonly string[], right: string, width: number): string {
	const logo = `${theme.fg("accent", "◆")} ${theme.bold(theme.fg("text", PRODUCT))}`;
	const path = crumbs
		.map((crumb, index) => (index === crumbs.length - 1 ? theme.fg("text", crumb) : theme.fg("muted", crumb)))
		.join(theme.fg("faint", " › "));
	const line = theme.fg("dim", ` — ${PRODUCT_LINE}`);
	const left = (product: string) => ` ${logo}${product}${theme.fg("faint", "  │  ")}${path}`;
	const roomy = visibleWidth(left(line)) + visibleWidth(right) + 3 <= width;
	return theme.bg("surface", spread(left(roomy ? line : ""), `${right} `, width));
}

/** Full-width strip with the keys that work in the focused pane, and a status on the right. */
export function footer(
	theme: Theme,
	manager: KeybindingsManager,
	hints: readonly KeyHint[],
	status: string,
	width: number,
): string {
	return theme.bg("surface", spread(` ${keyHints(theme, manager, hints)}`, `${status} `, width));
}

export function blank(width: number): string {
	return fit("", width);
}
