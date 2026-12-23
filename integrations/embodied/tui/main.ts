import {
	getCapabilities,
	getTerminalColorMode,
	ProcessTerminal,
	type TerminalColors,
	TuiAltScreen,
} from "@earendil-works/pi-tui";
import { placeImages, RoboApp, renderApp } from "./app.ts";
import { isGraphics } from "./components/camera.ts";
import { loginCommand } from "./data/login.ts";
import { createKeybindings } from "./keybindings.ts";
import { type LaunchOptions, openScreen, parseArgs, resolveImageMode } from "./launch.ts";
import { appearanceFromColorFgBg, detectAppearance } from "./theme/detect.ts";
import { type Appearance, createTheme } from "./theme/palette.ts";

/** Waiting longer than this for the terminal's OSC 11 reply would delay the first frame. */
const COLOR_QUERY_MS = 150;

/** npm run moves to the repository root; INIT_CWD keeps paths relative to where the user typed the command. */
function startDirectory(): string {
	return process.env.INIT_CWD ?? process.cwd();
}

async function printFrame(options: LaunchOptions): Promise<void> {
	const capabilities = getCapabilities();
	const images = resolveImageMode(options.images, capabilities);
	const appearance: Appearance =
		options.theme === "auto" ? (appearanceFromColorFgBg(process.env) ?? "dark") : options.theme;
	const opened = await openScreen(options, capabilities, images, startDirectory());
	let model = opened.model;
	for (const apply of await Promise.all(opened.loaders ?? [])) model = apply(model);
	const frame = renderApp(model, {
		theme: createTheme(appearance, "truecolor"),
		keys: createKeybindings(),
		width: options.width,
		height: options.height,
		images,
	});
	const lines = isGraphics(images) ? placeImages(frame, images) : frame.lines;
	opened.feed?.dispose();
	process.stdout.write(`${lines.map((line) => `${line}\x1b[0m`).join("\n")}\n`);
}

async function interactive(options: LaunchOptions): Promise<void> {
	const capabilities = getCapabilities();
	const images = resolveImageMode(options.images, capabilities);
	const terminal = new ProcessTerminal();
	const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false });
	let app: RoboApp | undefined;
	const exit = (code: number) => {
		app?.dispose();
		tui.stop({ preserveScreen: true });
		process.exit(code);
	};
	process.on("SIGTERM", () => exit(143));
	tui.start();
	try {
		let appearance: Appearance;
		if (options.theme === "auto") {
			const colors: TerminalColors = await tui.queryTerminalColors({ timeoutMs: COLOR_QUERY_MS });
			appearance = detectAppearance(colors, process.env);
		} else {
			appearance = options.theme;
		}
		const { model, recheck, loaders, feed, refresh } = await openScreen(
			options,
			capabilities,
			images,
			startDirectory(),
		);
		app = new RoboApp({
			model,
			theme: createTheme(appearance, getTerminalColorMode(capabilities)),
			keys: createKeybindings(),
			images,
			rows: () => terminal.rows,
			requestRender: () => tui.requestRender(images === "iterm2"),
			exit: () => exit(0),
			recheck,
			refresh,
			loaders,
			tui,
			feed,
		});
		tui.setLayoutRoot(app);
		tui.setFocus(app);
		tui.requestRender(true);
	} catch (error) {
		tui.stop({ preserveScreen: true });
		throw error;
	}
}

async function main(): Promise<void> {
	if (process.argv[2] === "login") return loginCommand(process.argv.slice(3));
	let options: LaunchOptions;
	try {
		options = parseArgs(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(2);
	}
	if (options.print || !process.stdout.isTTY) {
		await printFrame(options);
		return;
	}
	await interactive(options);
}

main().catch((error: unknown) => {
	process.stderr.write(`robo-pi: ${error instanceof Error ? error.message : String(error)}\n`);
	process.exit(1);
});
