/* The lead-in, 0 to 10.9 s of the film: from coding harness to robot-use harness.
   One block stays in the picture all the time. First a computer works on it; then the computer sinks into the table, two robot arms rise and set a board down, and the block has rolled over to its other name. From 9.95 s on this is the take in logo.js, whose frames follow. */
import bpy from "bpy";
import { openLogo, atS, camS, text } from "./logo.js";
import { ROOT, mat, box, area, m4, TOP } from "./common.js";
import { light, view, track, ramp, lerp, clamp, panel } from "./stage.js";
const D = bpy.data,
	PI = Math.PI,
	Y = -0.115,
	FY = 0.2,
	SL = [0.46, 0.085, 0.07],
	TL = 0.272,
	TD = 0.052;
const io = (x) => {
		x = clamp(x);
		return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
	},
	out = (x) => 1 - Math.pow(1 - clamp(x), 4),
	inn = (x) => Math.pow(clamp(x), 3);
export const FIRST = 0.625,
	TURN = [5.0, 6.25],
	BOARD = 8.125,
	JOIN = 9.95;
const MW = 0.5,
	MH = 0.3,
	MY = -0.13,
	MZ = 0.226;
const camL = track([
	[0, [0.2, 1.26, 0.19], [0.02, 0.0, 0.08], 45, 9],
	[1.9, [0.08, 1.4, 0.24], [0, 0.0, 0.1], 45, 11],
	[4.8, [0, 1.45, 0.255], [0, 0.0, 0.102], 45, 11],
	[6.6, [0, 1.55, 0.34], [0, 0.0, 0.082], 43, 11],
	[8.7, [0, 1.62, 0.33], [0, 0.0, 0.094], 42.5, 10],
	[10.5, [0, 1.9, 0.19], [0, -0.11, 0.145], 42, 8],
]);
export async function openOpening(ba, fs) {
	const R = await openLogo(ba, fs, { lead: true });
	R.lead = JSON.parse(fs.read("opening.json"));
	R.quat = new Map();
	const dark = mat("blocktext", { color: [0.004, 0.0022, 0.0006], rough: 0.6 }),
		W = SL[1] / 2;
	// one name on the front face and one on the back, upside down, so that half a turn about the long axis brings it up
	R.names = ["Coding harness", "Robot-use harness"].map((s, i) => {
		const o = text(s, 0.0475, dark, 0.0006);
		o.parent = R.ours.o;
		o.rotation_euler = i ? [PI / 2, PI, 0] : [PI / 2, 0, PI];
		o.location = [0, i ? -W : W, 0];
		return o;
	});
	const p = panel("screen", MW, MH, ROOT + "frames/screen/00000.png", { n: 150, start: 0, offset: -1 });
	R.mon = p;
	const metal = mat("monitor", { color: [0.027, 0.024, 0.02], rough: 0.32, metal: 0.6, coat: 0.3 });
	p.body.data.materials.clear();
	p.body.data.materials.append(metal);
	const neck = box("neck", 0.055, 0.018, MZ - MH / 2 + 0.02, metal, 0.003),
		foot = box("foot", 0.2, 0.13, 0.008, metal, 0.003);
	neck.parent = p.body;
	foot.parent = p.body;
	neck.location = [0, -0.014, -(MZ + MH / 2) / 2 + 0.01];
	foot.location = [0, -0.02, -MZ + 0.004];
	R.monAll = [p.body, p.face, neck, foot];
	for (const o of [p.body, neck, foot]) D.collections.get("edges").objects.link(o);
	R.spill = area("spill", [0, MY + 0.02, TOP + MZ], [0, 1, TOP - 0.25], MW, MH, 0, [1, 0.8, 0.52]);
	R.spill.data.specular_factor = 0;
	R.blocks = ["block0", "block1", "block6"].map((k) => [k, R.obj[k]]);
	R.links = R.arms.map((A) => R.M.links.map((n) => [n, A[n]]));
	return R;
}
const put = (R, o, a, dz, dx) => {
	const T = m4(a).decompose(),
		q = T[1],
		w = R.quat.get(o),
		s = w && w[0] * q.w + w[1] * q.x + w[2] * q.y + w[3] * q.z < 0 ? -1 : 1,
		v = [q.w * s, q.x * s, q.y * s, q.z * s];
	R.quat.set(o, v);
	o.location = [T[0].x + (dx ?? 0), T[0].y, T[0].z + dz];
	o.rotation_quaternion = v;
};
export function atL(R, t) {
	atS(R, t);
	const f = Math.round(t * 24),
		fr = { frame: f },
		F = R.lead[Math.min(R.lead.length - 1, f)],
		H = SL[2],
		o = R.ours.o;
	// the block: lands on the first beat, rolls over on the bar at 5 s, slides to the middle of the table, and goes on as the logo's take has it
	const d = t - FIRST,
		fall = clamp((d + 0.335) / 0.335),
		hit = d > 0 ? Math.exp(-d * 15) * Math.abs(Math.sin(d * 34)) * 0.0045 : 0,
		u = clamp((t - TURN[0]) / (TURN[1] - TURN[0])),
		e = t - TURN[1],
		hop =
			0.088 * Math.pow(Math.sin(PI * u), 1.1) +
			(e > 0 ? Math.exp(-e * 14) * Math.abs(Math.sin(e * 30)) * 0.0045 : 0);
	const s = io((t - 8.95) / (JOIN - 8.95)),
		rest = TOP + H / 2 + 0.0004,
		z = o.location.z - rest,
		roll = -PI * io(u);
	if (t < 10.0) {
		o.location = [0, lerp(FY, Y, s), rest + z * ramp(t, 9.0, 9.8) + (1 - fall * fall) * 0.56 + hit + hop];
		o.rotation_euler = [roll, 0, 0];
	} else o.rotation_euler = [o.rotation_euler.x - PI, 0, 0];
	o.hide_render = d < -0.335;
	const spin = -(o.rotation_euler.x + PI) / (2 * PI),
		tl = R.ours.key.value;
	R.names.forEach((n, i) => {
		const k = lerp(1, TL / SL[0], tl);
		n.scale = [k, k, 1];
		n.location = [0, (i ? -1 : 1) * (lerp(SL[1], TD, tl) / 2 + 0.0002), 0];
		n.hide_render = o.hide_render || (i ? u <= 0 || spin > 0.42 : u >= 1);
	});
	if (t < 9.6)
		R.glow.default_value = lerp(
			1.22 * ramp(t, 0.32, 0.7) + (d > 0 ? 0.5 * Math.exp(-d * 5) : 0) + (e > 0 ? 0.45 * Math.exp(-e * 5) : 0),
			R.glow.default_value,
			ramp(t, 8.4, 9.4),
		);
	// the computer: up out of the table, on, and down again
	const up = out((t - 0.72) / 0.95) * (1 - inn((t - 5.0) / 0.95)),
		on = ramp(t, 1.18, 1.42) * (1 - ramp(t, 5.05, 5.7)),
		mz = lerp(-MZ - MH / 2 - 0.02, 0, up);
	R.mon.body.location = [0, MY, TOP + MZ + mz];
	R.mon.e.default_value = 1.5 * on * (1 + 0.5 * Math.exp(-Math.max(0, t - 1.42) * 7));
	R.spill.data.energy = 5 * on;
	R.spill.location = [0, MY + 0.02, TOP + MZ + mz];
	for (const q of R.monAll) q.hide_render = up <= 0.002;
	// the arms and the three blocks come up where the computer went down; the arms are at rest again before the logo's take needs them there
	const rise = out((t - 5.15) / 1.35),
		dz = -0.62 * (1 - rise),
		X = 3.1 * io((t - 9.95) / 1.3),
		gone = t < 5.15 || X > 2.2;
	R.links.forEach((A, i) => {
		for (const [n, b] of A) {
			put(R, b, F.arms[i][n], dz, X);
			b.hide_render = gone;
			for (const c of Array.from(b.children)) c.hide_render = gone;
		}
	});
	const sink = io((t - 8.75) / 0.8),
		lift = out((t - 5.95) / 0.6);
	for (const [k, b] of R.blocks) {
		put(R, b, F.obj[k], -0.075 * (1 - lift + sink), 0);
		b.hide_render = t < 5.95 || sink >= 1;
	}
	// light: a dark room lit by the screen and the block, then the sunrise behind the arms
	const a = ramp(t, 0.5, 1.8),
		r = ramp(t, 5.0, 8.6),
		g = ramp(t, 5.0, 7.0);
	if (t < 9.5)
		light(R, {
			key: lerp(16 * a, 110, r),
			rim: lerp(75 * a, 170, g),
			fill: lerp(4 * a, 16, r),
			pool: lerp(12 * a, 26, r),
			halo: lerp(0.1, 0.8, r),
			sun: lerp(1.2, 1.9, r),
			sunZ: lerp(-1.35, 0.35, ramp(t, 4.9, 8.9)),
			sunR: 1.3,
			warm: ramp(t, 4.9, 8.4),
		});
	const c = camL(t),
		S = camS(t),
		w = ramp(t, 8.4, JOIN),
		mix = (p, q) => p.map((v, i) => lerp(v, q[i], w));
	let kick = 0;
	if (t < JOIN) {
		for (const [b, k] of [
			[FIRST, 0.003],
			[TURN[1], 0.003],
			[BOARD, 0.0012],
		])
			if (t > b) kick += Math.exp(-(t - b) * 11) * Math.sin((t - b) * 60) * k;
		const L = mix(c.loc, S.loc),
			G = mix(c.tgt, S.tgt);
		view(
			R,
			{
				loc: [L[0], L[1], TOP + L[2] + kick],
				tgt: [G[0], G[1], TOP + G[2] + kick * 0.6],
				lens: lerp(c.lens, S.lens, w),
				f: lerp(c.f, S.f, w),
			},
			t * 0.8,
		);
	}
	for (const A of R.links)
		for (const [, b] of A) {
			b.keyframe_insert("location", fr);
			b.keyframe_insert("rotation_quaternion", fr);
		}
	for (const [, b] of R.blocks) {
		b.keyframe_insert("location", fr);
		b.keyframe_insert("rotation_quaternion", fr);
		b.keyframe_insert("hide_render", fr);
	}
	R.mon.body.keyframe_insert("location", fr);
	R.mon.e.keyframe_insert("default_value", fr);
	R.spill.data.keyframe_insert("energy", fr);
	R.spill.keyframe_insert("location", fr);
	for (const q of [...R.monAll, ...R.names]) q.keyframe_insert("hide_render", fr);
	for (const n of R.names) {
		n.keyframe_insert("scale", fr);
		n.keyframe_insert("location", fr);
	}
}
