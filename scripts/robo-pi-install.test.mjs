// Exercise the shipped launcher and installer without a network, privileges or changes to a real home.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const repo = resolve(import.meta.dirname, "..");
const installer = readFileSync(join(repo, "install.sh"));
const first = "1234567890abcdef1234567890abcdef12345678";
const second = "fedcba9876543210fedcba9876543210fedcba98";

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "robo-pi-install-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const home = join(root, "test home");
	const commands = join(root, "commands");
	const base = join(home, ".local/share/robo-pi");
	const bin = join(home, ".local/bin/robo-pi");
	const profile = join(home, ".zshrc");
	mkdirSync(home);
	mkdirSync(commands);
	const stub = (name, text) => writeFileSync(join(commands, name), `#!/bin/sh\nset -eu\n${text}\n`, { mode: 0o755 });
	symlinkSync(process.execPath, join(commands, "node"));
	// Put the actual working tree's launcher and UI in a new path, including uncommitted changes.
	stub("git", `case "$1" in
		ls-remote) printf '%s\\trefs/heads/main\\n' "$REV" ;;
		-C) echo "$REV" ;;
		clone)
			for dest do :; done
			mkdir -p "$dest/integrations/embodied" "$dest/scripts"
			cp -R "$REPO/bin" "$REPO/install.sh" "$REPO/package.json" "$dest/"
			cp "$REPO/scripts/setup-robo-pi.sh" "$REPO/scripts/robo-pi-path.mjs" "$dest/scripts/"
			cp -R "$REPO/integrations/embodied/tui" "$dest/integrations/embodied/"
			cp "$REPO/integrations/embodied/models.json" "$dest/integrations/embodied/"
			ln -s "$REPO/node_modules" "$dest/node_modules"
			ln -s "$REPO/packages" "$dest/packages"
			if [ -f "$HOME/bad-replay" ]; then rm "$dest/integrations/embodied/tui/main.ts"; fi
			;;
		*) exit 1 ;;
	esac`);
	stub("npm", `if [ "$1" = --version ]; then echo 11; exit 0; fi
		[ "$1" = ci ] && [ "$2" = --ignore-scripts ] || exit 2
		[ ! -f "$HOME/bad-install" ]`);
	stub("curl", 'echo "Unexpected download" >&2; exit 1');
	const env = { HOME: home, PATH: `${commands}:/usr/bin:/bin`, SHELL: "/bin/zsh", REPO: repo, REV: first };
	function run(program, args = [], input, ok = true) {
		const result = spawnSync(program, args, { cwd: root, env, input, encoding: "utf8" });
		assert.ifError(result.error);
		assert.equal(result.status === 0, ok, result.stdout + result.stderr);
		return result.stdout + result.stderr;
	}
	const install = (ok = true) => run("sh", [], installer, ok);
	const cli = (...args) => run(bin, args);
	return { root, home, bin, base, profile, env, stub, run, install, cli };
}

test("install, replay from elsewhere, update and uninstall preserve runs and shell edits", (t) => {
	const { base, home, bin, profile, env, install, cli, run } = fixture(t);
	writeFileSync(profile, "# original profile");
	mkdirSync(join(home, ".robo-pi/runs"), { recursive: true });
	const saved = join(home, ".robo-pi/runs/result.json");
	writeFileSync(saved, "{}");
	install();
	assert.match(cli("--version"), /1234567890ab/);
	assert.match(run("sh", ["-c", '. "$HOME/.zshrc"; robo-pi --version']), /1234567890ab/);
	assert.match(cli("replay", "demo", "--print", "--step", "49", "--width", "160"), /cell 28 of 66/);
	assert.match(cli("models", "--print"), /New profile/);
	assert.match(cli("environments", "--print"), /Prepare environment/);
	assert.match(cli("update"), /Already up to date/);
	const old = readlinkSync(join(base, "current"));
	env.REV = second;
	cli("update");
	assert.match(cli("--version"), /fedcba987654/);
	assert.equal(existsSync(join(base, old)), false);
	assert.equal(readFileSync(profile, "utf8").match(/Robo-Pi CLI/g)?.length, 1);
	appendFileSync(profile, "\n# my later edits\n");
	cli("uninstall");
	assert.equal(readFileSync(profile, "utf8"), "# original profile\n# my later edits\n");
	assert.equal(readFileSync(saved, "utf8"), "{}");
	assert.equal(readdirSync(join(home, ".local/bin")).includes("robo-pi"), false);
	assert.equal(existsSync(bin), false);
	assert.equal(existsSync(base), false);
});

test("a broken dependency install or replay leaves the previous version usable", (t) => {
	const { home, profile, base, env, bin, install, run, cli } = fixture(t);
	env.ROBO_PI_NO_MODIFY_PATH = "1";
	install();
	assert.equal(existsSync(profile), false);
	const active = readlinkSync(join(base, "current"));
	env.REV = second;
	for (const name of ["bad-install", "bad-replay"]) {
		const flag = join(home, name);
		writeFileSync(flag, "");
		run(bin, ["update"], undefined, false);
		rmSync(flag);
		assert.equal(readlinkSync(join(base, "current")), active);
		assert.deepEqual(readdirSync(base).filter((f) => f.startsWith("release.")), [active]);
		assert.match(cli("--version"), /1234567890ab/);
		assert.match(cli("replay", "demo", "--print"), /retrieve-meat/);
	}
});

test("unmanaged files and source checkouts are never replaced or uninstalled", (t) => {
	const { home, bin, base, install, run } = fixture(t);
	mkdirSync(join(home, ".local/bin"), { recursive: true });
	writeFileSync(bin, "another program");
	assert.match(install(false), /unrelated command/);
	assert.equal(readFileSync(bin, "utf8"), "another program");
	rmSync(bin);
	mkdirSync(base, { recursive: true });
	assert.match(install(false), /unmanaged directory/);
	assert.match(run(join(repo, "bin/robo-pi"), ["uninstall"], undefined, false), /source checkout/);
});

test("a failed first activation leaves no broken launcher or profile edit", (t) => {
	const { base, home, env, profile, stub, install } = fixture(t);
	env.NODE = process.execPath;
	rmSync(join(env.PATH.split(":")[0], "node"));
	stub("node", 'case "$*" in *renameSync*) exit 1 ;; esac; exec "$NODE" "$@"');
	install(false);
	assert.deepEqual(readdirSync(join(home, ".local/bin")), []);
	assert.equal(existsSync(profile), false);
	assert.deepEqual(readdirSync(base), [".managed"]);
});

for (const [system, arch, platform] of [
	["Darwin", "arm64", "darwin-arm64"],
	["Darwin", "x86_64", "darwin-x64"],
	["Linux", "aarch64", "linux-arm64"],
	["Linux", "x86_64", "linux-x64"],
]) {
	test(`${platform} selects its own private Node archive and rejects a bad digest`, (t) => {
		const { home, base, bin, stub, install } = fixture(t);
		stub("npm", "exit 1");
		stub("uname", `if [ "$1" = -s ]; then echo ${system}; else echo ${arch}; fi`);
		stub("curl", 'echo "$@" > "$HOME/request"; printf wrong > node.tar.gz');
		stub("tar", 'echo "tar ran" >&2; exit 1');
		assert.match(install(false), /checksum mismatch/);
		assert.ok(readFileSync(join(home, "request"), "utf8").includes(`-${platform}.tar.gz`));
		assert.equal(existsSync(bin), false);
		assert.deepEqual(readdirSync(base), [".managed"]);
	});
}
