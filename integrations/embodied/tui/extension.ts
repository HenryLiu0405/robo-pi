import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getCapabilities, getTerminalColorMode } from "@earendil-works/pi-tui";
import { RoboApp } from "./app.ts";
import { createKeybindings } from "./keybindings.ts";
import { openScreen, resolveImageMode, USAGE } from "./launch.ts";
import { detectAppearance, resolveThemeChoice } from "./theme/detect.ts";
import { createTheme } from "./theme/palette.ts";

/**
 * Pi extension: /robo replay DIR and /robo doctor open the same screens as the robo-pi launcher, full screen over
 * Pi's own UI. Camera frames use half-block thumbnails here, since images inside Pi's overlays are not placed.
 */
export default function (pi: ExtensionAPI) {
	pi.registerCommand("robo", {
		description:
			"Robo-Pi: /robo replay DIR to replay a trial, /robo watch DIR to watch one run, /robo doctor to check this machine",
		handler: async (args, ctx) => {
			const [command, target] = args.trim().split(/\s+/).filter(Boolean);
			if (
				(command !== "replay" && command !== "doctor" && command !== "watch") ||
				(command !== "doctor" && !target)
			) {
				ctx.ui.notify(USAGE, "info");
				return;
			}
			const capabilities = getCapabilities();
			const images = resolveImageMode("auto", capabilities) === "text" ? "text" : "halfblock";
			const screen = await openScreen(
				{ command, target, dev: false, step: undefined, play: false, print: false },
				capabilities,
				images,
				ctx.cwd,
			);
			await ctx.ui.custom<void>(
				async (tui, _theme, _keybindings, done) => {
					const choice = resolveThemeChoice(undefined);
					const appearance =
						choice === "auto" ? detectAppearance(await tui.queryTerminalColors({ timeoutMs: 150 })) : choice;
					return new RoboApp({
						model: screen.model,
						theme: createTheme(appearance, getTerminalColorMode(capabilities)),
						keys: createKeybindings(),
						images,
						rows: () => tui.terminal.rows,
						requestRender: () => tui.requestRender(),
						exit: () => done(undefined),
						recheck: screen.recheck,
						feed: screen.feed,
					});
				},
				{ overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left" } },
			);
		},
	});
}
