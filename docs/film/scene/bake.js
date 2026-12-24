// Sets one take up in Blender: bakes it as keys, prepares the masks and the bloom, and writes where the camera was in every frame.
// params: take, f0, f1, samples, steps (of motion blur), dir (for the masks)
import bpy from "bpy";
import { mask } from "./mask.js";
import { atQ, models } from "./models.js";
import { atE, atS, bakeLogo, openLogo } from "./logo.js";
import { atL, openOpening } from "./opening.js";
import { atP, bakePair, pair } from "./pair.js";
import { bakeRoom } from "./room.js";
import { bake, open } from "./stage.js";
import "./tower.js";

const { take, f0, f1, samples = 32, steps = 2, dir } = params;
const recordings = take === "P" || take === "Q";
let cams = [];
if (take === "L") cams = bakeLogo(await openOpening(ba, fs), atL, f0, f1);
if (take === "S") cams = bakeLogo(await openLogo(ba, fs, {}), atS, f0, f1);
if (take === "B") cams = bake(await open(ba, fs, "night", "B"), f0, f1);
if (take === "P") cams = bakePair(await pair(ba, samples), atP, f0, f1);
if (take === "Q") cams = bakeRoom(await models(ba, fs, samples), f0, f1, atQ);
if (take === "E") cams = bakeLogo(await openLogo(ba, fs, { end: true }), atE, f0, f1);

const s = bpy.context.scene;
s.render.use_motion_blur = true;
s.render.motion_blur_shutter = 0.45;
s.eevee.motion_blur_steps = steps;
s.eevee.taa_render_samples = samples;
s.eevee.shadow_pool_size = "1024";
// 3% more on every side, or a light line shows along the borders
s.eevee.use_overscan = true;
s.eevee.overscan_size = 3;
// a recording must not blend two of its pictures
if (recordings) s.render.motion_blur_position = "START";
const bloom = recordings
	? { threshold: 0.9, strength: 0.12, size: 0.5 }
	: { threshold: 1, strength: 0.35, size: 0.5 };
mask(dir, bloom, "SEL".includes(take) ? ["acc", "ink"] : ["acc"]);
fs.write(`cam_${take}_${f0}.json`, JSON.stringify({ f0, cams }));
return { take, f0, f1, objects: bpy.data.objects.length };
