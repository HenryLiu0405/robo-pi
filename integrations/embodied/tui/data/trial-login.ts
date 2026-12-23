// Private host-side entry point for Harbor. Only a pipe carries the short-lived
// authorization to the parent. Never print credentials to an interactive terminal.
import { readFileSync } from "node:fs";
import { trialLogin } from "./model-setup.ts";

try {
	if (process.stdin.isTTY || process.stdout.isTTY) throw new Error();
	const { name, key, model } = JSON.parse(readFileSync(0, "utf8"));
	if (typeof name !== "string" || typeof key !== "string" || typeof model !== "string" || process.env[key] !== name)
		throw new Error();
	const token = await trialLogin(name, key, model);
	process.stdout.write(JSON.stringify(token));
} catch {
	process.exitCode = 1;
}
