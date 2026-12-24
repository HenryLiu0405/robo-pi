/* The second take, 23.125 s of film time, one unbroken shot: the model types a program, the robot runs it, and then the other five programs run faster until the tower stands.
   Every arm position is read from the recording; timing.js decides when each step is shown.
   The last block lands on a beat, at 19.375. */
import { pose, TOP } from "./common.js";
import { TAKES, START, track, drawPaths, light, view, ramp, lin, lerp } from "./stage.js";
import { calm } from "./room.js";
import { FAST, stepB } from "./timing.js";
const Y = -0.115,
	one = (keys) => {
		const f = calm(keys.map(([t, v]) => [t, [v, 0, 0], [0, 0, 0], 1, 1]));
		return (t) => f(t).loc[0];
	};
/* camera and light were laid out for a longer take; `laid` is the moment of that take shown at r, smooth all the way; the program is typed a third faster than it was laid out */
const LAID = [
		[0, 0, 1.25],
		[4.375, 5.8, 1.3445],
		[8.125, 11.825],
		[FAST, 13.75],
		[19.375, 23.75],
		[23.125, 27.5],
	],
	SL = LAID.slice(1).map((b, i) => (b[1] - LAID[i][1]) / (b[0] - LAID[i][0])),
	MT = LAID.map((k, i) => k[2] ?? (i === LAID.length - 1 ? SL[i - 1] : 2 / (1 / SL[i - 1] + 1 / SL[i])));
export const laid = (r) => {
	if (r <= LAID[0][0]) return r;
	let i = 0;
	while (i < LAID.length - 2 && r > LAID[i + 1][0]) i++;
	const [a, p] = LAID[i],
		[b, q] = LAID[i + 1],
		h = b - a,
		u = Math.min(1, (r - a) / h),
		v = 1 - u;
	return p * (1 + 2 * u) * v * v + h * MT[i] * u * v * v + q * u * u * (3 - 2 * u) - h * MT[i + 1] * u * u * v;
};
export const TYPED = (i) => i * 0.46875;
const orb = (az, el, d, y, z) => {
	const a = (az * Math.PI) / 180,
		e = (el * Math.PI) / 180;
	return [d * Math.cos(e) * Math.cos(a), y + d * Math.cos(e) * Math.sin(a), TOP + z + d * Math.sin(e)];
};
const T = (y, z) => [0, y, TOP + z];
const camB = track([
	[0, [-0.24, 0.47, TOP + 0.135], [-0.19, -0.1, TOP + 0.108], 42, 2.6],
	[1.7, [-0.16, 0.87, TOP + 0.152], [-0.1, -0.12, TOP + 0.075], 41, 3],
	[3.5, [-0.04, 1.21, TOP + 0.19], [0, -0.13, TOP + 0.083], 40, 4],
	[5.7, [-0.01, 1.25, TOP + 0.205], [0, -0.14, TOP + 0.092], 40, 4],
	[8.4, [0.1, 1.1, TOP + 0.17], [0, -0.12, TOP + 0.075], 41, 3.6],
	[10.9, [0.25, 0.95, TOP + 0.13], [0, Y, TOP + 0.058], 43, 3.2],
	[13.6, orb(73, 5, 1.13, Y, 0.06), T(Y, 0.06), 42, 3.2],
	[16.6, orb(83, 9, 1.24, Y, 0.07), T(Y, 0.072), 42, 3.6],
	[19.4, orb(101, 9, 1.26, Y, 0.085), T(Y, 0.086), 45, 3.8],
	[21.9, orb(101, 5.4, 1.36, Y, 0.1), T(Y, 0.1), 50, 4],
	[24.0, orb(92.5, 2.2, 1.6, Y, 0.098), T(-0.12, 0.097), 56, 5],
	[25.6, orb(90.2, 0.95, 1.74, -0.135, 0.09), T(-0.135, 0.09), 57, 6],
	[27.5, orb(90, 0.76, 1.8, -0.14, 0.088), T(-0.14, 0.088), 56.5, 6],
]);
const sunZ = one([
		[5.5, -1.62],
		[13.75, -1.1],
		[19.5, -0.52],
		[23.4, 0.02],
		[26.2, 0.34],
		[27.5, 0.37],
	]),
	halo = one([
		[7, 0.06],
		[13.75, 0.2],
		[20, 0.52],
		[25, 0.85],
		[27.5, 0.88],
	]);
TAKES.B = {
	t0: 0,
	t1: 23.125,
	progs: [0, 1, 2, 3, 4, 5],
	at(R, r, P) {
		const step = stepB(r),
			o = laid(r);
		pose(R, step);
		P.forEach((q, k) =>
			drawPaths(
				q,
				step,
				(i) =>
					k === 0 ? lin(r, TYPED(i), TYPED(i) + 0.4) : lin(step, START[k] - 34 + i * 3, START[k] - 22 + i * 3),
				5.5 * (k === 5 ? 1 - ramp(o, 22.9, 23.7) : 1),
			),
		);
		const up = ramp(o, 4.8, 6.0),
			first = ramp(o, 0, 1.9) * 0.16,
			go = ramp(o, 13.4, 16),
			d = ramp(o, 22.6, 26.0);
		light(R, {
			key: lerp(first * 6 + 30 * up, 40, d),
			rim: lerp(first * 30 + 34 * up, 40, d),
			fill: lerp(first + 2.3 * up, 5, d),
			pool: lerp(9 * up + 2 * go, 16, d),
			halo: halo(o),
			sun: lerp(1.7 * ramp(o, 5.6, 11.4), 2.0, d),
			sunZ: sunZ(o),
			sunR: lerp(1.5, 1.15, ramp(o, 22.4, 26.2)),
			warm: lerp(0.5 * up, 1, d),
		});
		view(R, camB(o), r + 1.25);
		R.gold.default_value = 0;
	},
};
