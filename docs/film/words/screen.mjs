// usage: node screen.mjs <out dir> <frames> : the computer's screen, one picture for each film frame
import { chromium } from "playwright-core";
const [out, n] = process.argv.slice(2),
	b = await chromium.launch({
		args: [
			"--use-mock-keychain",
			"--password-store=basic",
			"--allow-file-access-from-files",
			"--force-color-profile=srgb",
		],
	});
const p = await b.newPage({ viewport: { width: 2000, height: 1200 } });
await p.goto("file://" + process.cwd() + "/screen.html");
await p.evaluate(() => document.fonts.load('500 104px "RP Mono"'));
for (let f = 0; f < +n; f++) {
	await p.evaluate((t) => seek(t), f / 24);
	await p.screenshot({ path: `${out}/${String(f).padStart(5, "0")}.png` });
}
await b.close();
console.log("screens", n);
