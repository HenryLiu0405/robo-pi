import { createInterface } from "node:readline";
import { openBrowser } from "../../../../packages/coding-agent/src/utils/open-browser.ts";
import { connectLogin } from "./model-setup.ts";
import { existingPiLogin, findPiLogin, signIn } from "./pi-auth.ts";

export interface LoginUI {
	showUrl(url: string): void;
	onPaste(accept: ((text: string) => void) | undefined): void;
}

/** Pi handles PKCE, state checks and the callback. The redirect never enters the TUI model. */
export async function browserLogin(signal: AbortSignal, ui: LoginUI) {
	try {
		return await signIn({
			signal,
			notify(event) {
				if (event.type !== "auth_url") return;
				ui.showUrl(event.url);
				openBrowser(event.url);
			},
			prompt(prompt) {
				if (prompt.type !== "manual_code") return Promise.reject(new Error("Expected the browser callback."));
				const stop = prompt.signal ?? signal;
				return new Promise<string>((accept, reject) => {
					stop.throwIfAborted();
					ui.onPaste(accept);
					stop.addEventListener("abort", () => reject(new Error("Login cancelled.")), { once: true });
				});
			},
		});
	} finally {
		ui.onPaste(undefined);
	}
}

const HELP = [
	"robo-pi login [--use-pi] [--model ID]",
	"  Use your Pi ChatGPT subscription. If needed, sign in with your browser.",
	"  --use-pi   Reuse Pi's existing ChatGPT login without another browser sign-in.",
	"  --model    Set the model ID for this profile. You can also change it in Models.",
].join("\n");

async function terminalLogin() {
	if (!process.stdin.isTTY || !process.stdout.isTTY)
		throw new Error("Open an interactive terminal for browser sign-in or run robo-pi login --use-pi.");
	const controller = new AbortController();
	// No output stream or history. A pasted redirect can contain a one-time authorization code.
	const input = createInterface({ input: process.stdin, terminal: true, historySize: 0 });
	let paste: ((line: string) => void) | undefined;
	input.on("SIGINT", () => controller.abort());
	input.on("close", () => controller.abort());
	input.on("line", (line) => {
		if (line.trim()) paste?.(line.trim());
	});
	try {
		return await browserLogin(controller.signal, {
			showUrl(url) {
				console.log(
					"Complete sign-in in your browser. If necessary, paste the final redirect URL here and press Enter.",
				);
				console.log(url);
			},
			onPaste(accept) {
				paste = accept;
			},
		});
	} finally {
		input.close();
	}
}

export async function loginCommand(args: readonly string[]): Promise<void> {
	let reuse = false;
	let model: string | undefined;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg === "--help" || arg === "-h") return console.log(HELP);
		if (arg === "--use-pi") reuse = true;
		else if (arg === "--model" && args[i + 1] && !args[i + 1]!.startsWith("-")) model = args[++i];
		else throw new Error(HELP);
	}
	const existing = reuse ? existingPiLogin() : findPiLogin();
	const account = existing ?? (await terminalLogin());
	const selected = connectLogin(account, model);
	console.log(
		`${existing ? "Using Pi's ChatGPT login" : "Signed in with ChatGPT"}. Selected ${selected.name} (${selected.model}).`,
	);
	console.log("Run robo-pi models to change the model or robo-pi run to choose an EFE task.");
}
