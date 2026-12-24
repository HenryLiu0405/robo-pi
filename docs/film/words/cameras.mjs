// cameras.mjs : copies the camera paths Blender wrote into data.json, so that words pinned to the scene stay in place
import fs from "node:fs";
const url = new URL("data.json", import.meta.url);
const data = JSON.parse(fs.readFileSync(url, "utf8"));
for (const take of ["S", "P", "Q"]) {
	const cam = new URL(`../scene/cam_${take}_0.json`, import.meta.url);
	if (fs.existsSync(cam)) data[`cam${take}`] = JSON.parse(fs.readFileSync(cam, "utf8"));
}
const { code, ...rest } = data;
const rows = Object.entries(rest).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`);
fs.writeFileSync(url, `{"code":${JSON.stringify(code, null, 1)},\n${rows.join(",\n")}}\n`);
