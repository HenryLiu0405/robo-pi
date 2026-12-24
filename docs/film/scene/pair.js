/* The two runs of one tower task, side by side. 11.25 s. The finished run fills the picture; the camera backs away; next to it the other run's tower is shown standing, then fallen, as that model's own camera pictures. */
import bpy from "bpy";
import { aim } from "./common.js";
import { ramp, lerp } from "./stage.js";
import { room, screen, stand, calm } from "./room.js";
export const FALL = 3.125;
export async function pair(ba, samples) {
	const R = await room(ba, samples),
		UV = [0.17, 0.26, 0.83, 0.92];
	R.scr = [
		["pi-standing.png", -1.78, 0.06],
		["pi-fallen.png", -1.78, 0.06],
		["robo-pi-finished.png", 1.78, -0.06],
	].map(([n, x, yaw]) => {
		const s = screen("d" + n, "frames/pair/" + n);
		s.p = stand("d" + n, 3.2, 2.4, s, x, 0, yaw, UV);
		s.on = true;
		return s;
	});
	return R;
}
const camP = calm([
	[0, [1.93, -3.72, 1.3], [1.8, 0, 1.24], 35, 16],
	[0.7, [1.92, -3.82, 1.3], [1.79, 0, 1.24], 35, 16],
	[2.35, [0, -8.05, 1.25], [0, 0, 1.02], 35, 16],
	[6.5, [0, -7.78, 1.25], [0, 0, 1.03], 35, 16],
	[11.5, [0, -7.45, 1.25], [0, 0, 1.04], 35, 16],
]);
export function atP(R, t) {
	const c = camP(t),
		j = 0.004,
		q = t - FALL,
		k = q >= 0 ? 0.05 * Math.exp(-q * 7) : 0;
	aim(
		R,
		[
			c.loc[0] + Math.sin(t * 0.9) * j + k * Math.sin(q * 61),
			c.loc[1],
			c.loc[2] + Math.sin(t * 1.3 + 1) * j + k * Math.cos(q * 53),
		],
		c.tgt,
		c.lens,
		0,
		0,
	);
	const dim = ramp(t, 5.3, 5.9),
		stood = t < FALL - 1e-6;
	R.scr[0].e.default_value = 0.92 * ramp(t, 1.52, 1.95);
	R.scr[0].on = t > 1.5 && stood;
	R.scr[1].e.default_value = (0.62 + 0.75 * Math.exp(-Math.max(0, q) * 6)) * lerp(1, 0.11, dim);
	R.scr[1].on = !stood;
	R.scr[2].e.default_value = lerp(1, 0.07, dim);
	R.scr[2].on = true;
	R.glow.default_value = 0.65;
}
/* every value the take moves, keyed on every frame */
export function bakePair(R, at, f0, f1) {
	const cams = [];
	for (let f = f0; f <= f1; f++) {
		at(R, f / 24);
		const fr = { frame: f };
		R.cam.keyframe_insert("location", fr);
		R.cam.keyframe_insert("rotation_quaternion", fr);
		R.cam.data.keyframe_insert("lens", fr);
		R.glow.keyframe_insert("default_value", fr);
		for (const s of R.scr) {
			s.e.keyframe_insert("default_value", fr);
			if (f === f0 || s.was !== s.on) {
				for (const o of [s.p.body, s.p.face]) {
					o.hide_render = !s.on;
					o.keyframe_insert("hide_render", fr);
				}
				s.was = s.on;
			}
		}
		const q = R.cam.rotation_quaternion,
			l = R.cam.location;
		cams.push([l.x, l.y, l.z, q.w, q.x, q.y, q.z, R.cam.data.lens].map((v) => Math.round(v * 1e6) / 1e6));
	}
	bpy.context.scene.frame_start = f0;
	bpy.context.scene.frame_end = f1;
	return cams;
}
