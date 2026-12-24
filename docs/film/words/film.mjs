// usage: node film.mjs <opts json> <from s> <to s> <workers> <jpeg quality> : frames in order on stdout as a JPEG or PNG stream for ffmpeg
import { chromium } from "playwright-core";
import fs from "node:fs";
const [optJson, from, to, workers = "4", q = "0"] = process.argv.slice(2),
	o = JSON.parse(optJson);
const data = JSON.parse(fs.readFileSync("data.json", "utf8"));
const f0 = Math.round(+from * 24),
	n = Math.round(+to * 24) - f0;
const done = new Map();
let next = 0,
	put = 0,
	bad = 0,
	wake = [];
const flush = async () => {
	while (done.has(put)) {
		const x = done.get(put);
		done.delete(put);
		put++;
		if (!process.stdout.write(x)) await new Promise((r) => process.stdout.once("drain", r));
		wake.splice(0).forEach((r) => r());
	}
};
let chain = Promise.resolve();
await Promise.all(
	Array.from({ length: +workers }, async () => {
		const b = await chromium.launch({
			args: [
				"--use-mock-keychain",
				"--password-store=basic",
				"--allow-file-access-from-files",
				"--force-color-profile=srgb",
			],
		});
		const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: o.scale ?? 1 });
		p.on("pageerror", (e) => {
			bad++;
			console.error("ERR", e.message);
		});
		await p.goto("file://" + process.cwd() + "/page.html");
		await p.evaluate(
			async ([d, o]) => {
				await document.fonts.load('700 40px "RP Nunito"');
				await document.fonts.load('450 40px "RP Mono"');
				window.F = Film(document.getElementById("f"), d, o);
			},
			[data, o],
		);
		for (;;) {
			const i = next++;
			if (i >= n) break;
			while (i - put > +workers * 3) await new Promise((r) => wake.push(r));
			await p.evaluate(
				async (t) => {
					F.seek(t);
					await F.settled();
				},
				(f0 + i) / 24,
			);
			done.set(i, await p.screenshot(+q ? { type: "jpeg", quality: +q } : { type: "png" }));
			chain = chain.then(flush);
			await chain;
		}
		const m = await p.evaluate(() => [...new Set(F.missing)]);
		if (m.length) {
			bad++;
			console.error("MISSING", m.slice(0, 5), m.length);
		}
		await b.close();
	}),
);
await chain;
console.error("frames", put, "of", n, "bad", bad);
if (bad || put !== n) process.exit(1);
