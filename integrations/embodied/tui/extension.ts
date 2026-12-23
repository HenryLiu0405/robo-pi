import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getCapabilities, getTerminalColorMode } from "@earendil-works/pi-tui";
import { RoboApp } from "./app.ts";
import { createKeybindings } from "./keybindings.ts";
import { type Command, openScreen, resolveImageMode, USAGE } from "./launch.ts";
import { detectAppearance, resolveThemeChoice } from "./theme/detect.ts";
import { createTheme } from "./theme/palette.ts";

/**
 * Pi extension: /robo replay DIR and /robo doctor open the same screens as the robo-pi launcher, full screen over
 * Pi's own UI. Camera frames use half-block thumbnails here, since images inside Pi's overlays are not placed.
 */
export default function (pi: ExtensionAPI) {
	pi.registerCommand("robo", {
		description:
			"Robo-Pi: /robo for home, /robo skills|tools|models|runs, /robo run, /robo replay DIR, /robo watch DIR, /robo doctor",
		handler: async (args, ctx) => {
			const [given, target] = args.trim().split(/\s+/).filter(Boolean);
			const commands: readonly string[] = [
				"home",
				"replay",
				"watch",
				"doctor",
				"run",
				"skills",
				"tools",
				"models",
				"environments",
				"runs",
			];
			const command = (given ?? "home") as Command;
			if (!commands.includes(command) || ((command === "replay" || command === "watch") && !target)) {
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
						refresh: screen.refresh,
						loaders: screen.loaders,
						tui,
						feed: screen.feed,
					});
				},
				{ overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left" } },
			);
		},
	});
}
