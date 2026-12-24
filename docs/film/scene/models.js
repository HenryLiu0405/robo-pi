/* Take Q, 10 s: one harness with three models, then with many tasks. The camera starts on three panels and rises over a field of task recordings.
   tasks.json says where each recording sits in the one large picture that holds them all; tools/footage.py makes those pictures. */
import { aim } from "./common.js";
import { ramp, lerp } from "./stage.js";
import { room, screen, stand, calm, MX as M } from "./room.js";
export const RISE = 4.55,
	FIELD = 5.625,
	ROW0 = 6,
	DY = 2.5,
	FW = 1.4,
	FH = 1.05;
export const camQ = calm([
	[0, [M - 0.2, -8.75, 1.36], [M - 0.12, 0, 0.9], 32, 16],
	[RISE, [M + 0.1, -8.05, 1.36], [M + 0.06, 0, 0.9], 32, 16],
	[7.0, [M, -4.6, 4.9], [M, 9.5, 0.5], 28, 16],
	[10.2, [M, -1.6, 6.5], [M, 13.4, 0.55], 27, 16],
]);
export async function models(ba, fs, samples) {
	const R = await room(ba, samples),
		A = JSON.parse(fs.read("tasks.json"));
	R.kit = { e: { default_value: 0, keyframe_insert() {} } };
	R.kp = null;
	R.mods = ["m1", "m2", "m3"].map((k, i) => {
		const s = screen(k, "frames/" + k + "/00000.jpg", { n: 240, start: 0, offset: -1 });
		s.p = stand(k, 2.4, 1.8, s, M + (i - 1) * 2.72, i === 1 ? 0 : -0.2, (1 - i) * 0.15);
		return s;
	});
	R.rows = [];
	const cells = A.cells.slice();
	A.rows.forEach((n, r) => {
		const s = screen("row" + r, "frames/tasks/00000.jpg", { n: A.n, start: A.f0, offset: -1 }, R.rows[0]?.im),
			row = cells.splice(0, n),
			ws = row.map((c) => (c.w / 480) * FW),
			gap = 0.36,
			tot = ws.reduce((a, b) => a + b, 0) + gap * (n - 1);
		let x = M - tot / 2;
		s.o = [];
		row.forEach((c, i) => {
			const y0 = 1 - ((r + 1) * 360) / A.h,
				y1 = 1 - (r * 360) / A.h,
				e = 0.5 / A.w,
				g = 0.5 / A.h;
			s.o.push(
				stand("f" + r + "_" + i, ws[i], FH, s, x + ws[i] / 2, ROW0 + r * DY, 0, [
					c.x / A.w + e,
					y0 + g,
					(c.x + c.w) / A.w - e,
					y1 - g,
				]),
			);
			x += ws[i] + gap;
		});
		R.rows.push(s);
	});
	return R;
}
export const rowOn = (r) => FIELD + r * 0.3125 - (r > 3 ? (r - 3) * 0.15625 : 0);
export function atQ(R, t) {
	const c = camQ(t),
		j = 0.004;
	aim(R, [c.loc[0] + Math.sin(t * 0.9) * j, c.loc[1], c.loc[2] + Math.sin(t * 1.3 + 1) * j], c.tgt, c.lens, 0, 0);
	R.mods.forEach((s, i) => {
		s.e.default_value = ramp(t, -0.12 + i * 0.12, 0.2 + i * 0.12);
	});
	R.rows.forEach((s, r) => {
		const u = t - rowOn(r);
		s.e.default_value = u < 0 ? 0 : 1 + 1.1 * Math.exp(-u * 7);
		s.on = u >= 0;
	});
	R.glow.default_value = lerp(0.65, 0.08, ramp(t, RISE - 0.1, RISE + 1.4));
}
