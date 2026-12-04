import { fileURLToPath } from "node:url";

export const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
export const SNAPSHOTS = fileURLToPath(new URL("./snapshots/", import.meta.url));

/** Terminal text without escape sequences: SGR colors, OSC sequences and Kitty graphics. */
export function visible(line: string): string {
	return line
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
		.replace(/\x1b_[^\x1b]*\x1b\\/g, "")
		.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}
