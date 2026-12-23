// A subprocess cannot change its parent's PATH. Configure future shells, and let
// install.sh print the command that also makes this terminal ready immediately.
import { appendFileSync, existsSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , action, base] = process.argv;
const home = process.env.HOME;
const marker = join(base, "profiles");
const line = '\ncase ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac # Robo-Pi CLI\n';
const profiles = [".bash_profile", ".bash_login", ".profile"];
const allowed = [...profiles, ".bashrc", ".zshrc"];

function targets() {
	if (process.env.ROBO_PI_NO_MODIFY_PATH === "1") return [];
	switch (process.env.SHELL?.split("/").pop()) {
		case "zsh":
			return process.env.ZDOTDIR && process.env.ZDOTDIR !== home ? [] : [".zshrc"];
		case "bash":
			// Never create a new login file that would hide an existing one.
			return [".bashrc", profiles.find((name) => existsSync(join(home, name))) ?? ".profile"];
		default:
			return [];
	}
}

function update(name, created) {
	if (!allowed.includes(name)) throw new Error("Unexpected shell profile name");
	const file = join(home, name);
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error(`Skipping linked or non-regular file ${file}`);
	const current = stat ? readFileSync(file) : Buffer.alloc(0);
	if (action === "add") {
		if (current.includes(line)) return;
		appendFileSync(file, line);
		appendFileSync(marker, `${name} ${stat ? "existing" : "created"}\n`);
		console.log(`Added ~/.local/bin to ${file}`);
	} else if (current.includes(line)) {
		const start = current.indexOf(line);
		const rest = Buffer.concat([current.subarray(0, start), current.subarray(start + line.length)]);
		if (!rest.length && created) unlinkSync(file);
		else writeFileSync(file, rest);
	}
}

const records = action === "add" ? targets() : readFileSync(marker, "utf8").trim().split("\n");
if (!records.length) process.exitCode = 1;
for (const record of records) {
	const [name, state] = record.split(" ");
	try {
		update(name, state === "created");
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
