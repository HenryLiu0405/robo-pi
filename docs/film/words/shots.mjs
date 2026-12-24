// usage: node shots.mjs <opts json> <out dir> <film frame>... : finished single pictures, words included, from one browser with four pages
import { chromium } from "playwright-core";
import fs from "node:fs";
const [optJson, out, ...F] = process.argv.slice(2),
	o = JSON.parse(optJson),
	data = JSON.parse(fs.readFileSync("data.json", "utf8"));
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({
	args: [
		"--use-mock-keychain",
		"--password-store=basic",
		"--allow-file-access-from-files",
		"--force-color-profile=srgb",
	],
});
let next = 0;
await Promise.all(
	Array.from({ length: 4 }, async () => {
		const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: o.scale ?? 1 });
		p.on("pageerror", (e) => console.error("ERR", e.message));
		await p.goto("file://" + process.cwd() + "/page.html");
		await p.evaluate(
			async ([d, o]) => {
				await document.fonts.load('700 40px "RP Nunito"');
				await document.fonts.load('450 40px "RP Mono"');
				window.F = Film(document.getElementById("f"), d, o);
			},
			[data, o],
		);
		while (next < F.length) {
			const f = F[next++];
			await p.evaluate(async (t) => {
				F.seek(t);
				await F.settled();
			}, +f / 24);
			await p.screenshot({ path: `${out}/${String(f).padStart(4, "0")}.png` });
		}
		const m = await p.evaluate(() => F.missing);
		if (m.length) console.error("MISSING", m.slice(0, 5));
	}),
);
await b.close();
