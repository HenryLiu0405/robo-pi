/* Takes S and E: the block turns into the logo and the name comes up, and the closing card.
   The film shows take S from frame 264 (11 s) on. Before that it plays a longer opening, a stack of slabs, that this film does not show; opening.js still takes the camera, the light and the block of its last seconds from here.
   Lengths in metres, times in film seconds; the camera looks along -y, so the viewer's right is world -x. */
import bpy from "bpy";
import { ROOT, build, pose, mat, box, TOP } from "./common.js";
import { stage, light, view, track, ramp, lerp, clamp } from "./stage.js";
import { masked } from "./mask.js";
const D = bpy.data,
	C = bpy.context,
	Y = -0.115,
	PI = Math.PI;
export const JOBS = ["Planning", "Perception", "Geometry", "Control code"];
export const lin3 = (hex) =>
	[1, 3, 5].map((i) => {
		const c = parseInt(hex.slice(i, i + 2), 16) / 255;
		return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
	});
const io = (x) => {
		x = clamp(x);
		return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
	},
	out = (x) => 1 - Math.pow(1 - clamp(x), 4);
const SL = [0.46, 0.085, 0.07],
	TL = 0.272,
	TD = 0.052,
	TX = 0.434;
let font = null;
export function text(body, size, m, depth, align) {
	font = font ?? D.fonts.load(ROOT + "assets/nunito-800.ttf");
	const c = D.curves.new("t", "FONT");
	c.body = body;
	c.font = font;
	c.size = size;
	c.align_x = align ?? "CENTER";
	c.align_y = "CENTER";
	c.extrude = depth;
	c.bevel_depth = Math.min(0.0006, depth / 3);
	c.bevel_resolution = 2;
	c.resolution_u = 24;
	c.space_character = 0.985;
	c.materials.append(m);
	const o = D.objects.new("t", c);
	C.scene.collection.objects.link(o);
	o.rotation_euler = [PI / 2, 0, PI];
	return o;
}
/* a rounded box as rings of points: outline in x and z with corner radius r, rounded front and back edges e. Both shapes share one topology, so a shape key between them is always a clean rounded box. */
function rings([L, W, H, r, e], K = 20, B = 6) {
	const V = [],
		line = (ins) => {
			const a = L / 2 - r,
				b = H / 2 - r,
				q = r - ins;
			for (const [sx, sz, p0] of [
				[1, 1, 0],
				[-1, 1, 1],
				[-1, -1, 2],
				[1, -1, 3],
			])
				for (let i = 0; i <= K; i++) {
					const u = ((p0 + i / K) * PI) / 2;
					V.push([sx * a + Math.cos(u) * q, null, sz * b + Math.sin(u) * q]);
				}
		};
	const ys = [];
	for (let j = 0; j <= B; j++) {
		const u = ((j / B) * PI) / 2;
		ys.push([W / 2 - e + Math.cos(u) * e, e - Math.sin(u) * e]);
	}
	const all = [...ys, ...ys.map(([y, i]) => [-y, i]).reverse()];
	for (const [y, ins] of all) {
		const n = V.length;
		line(ins);
		for (let k = n; k < V.length; k++) V[k][1] = y;
	}
	return { V, n: (K + 1) * 4, rows: all.length };
}
function block(m) {
	const a = rings([SL[0], SL[1], SL[2], 0.0045, 0.004]),
		b = rings([TL, TD, TL, TL / 4, 0.006]),
		F = [],
		n = a.n,
		me = D.meshes.new("ours");
	for (let j = 0; j < a.rows - 1; j++)
		for (let i = 0; i < n; i++) {
			const k = (i + 1) % n;
			F.push([j * n + i, (j + 1) * n + i, (j + 1) * n + k, j * n + k]);
		}
	F.push(Array.from({ length: n }, (_, i) => i));
	F.push(Array.from({ length: n }, (_, i) => (a.rows - 1) * n + n - 1 - i));
	me.from_pydata(a.V, [], F);
	me.update();
	me.shade_smooth();
	me.materials.append(m);
	const o = D.objects.new("ours", me);
	C.scene.collection.objects.link(o);
	o.shape_key_add({ name: "Basis" });
	const k = o.shape_key_add({ name: "tile" });
	b.V.forEach((v, i) => {
		k.data[i].co = v;
	});
	const w = o.modifiers.new("wn", "WEIGHTED_NORMAL");
	w.keep_sharp = false;
	w.weight = 100;
	return { o, key: k };
}
/* the logo's strokes on the tile's front face, drawn by a round tip; parented to the tile. x is mirrored because the tile is seen from +y */
function ink(R, tile) {
	const B = R.brand,
		t = B.tile,
		k = TL / (2 * t.half),
		P = ([x, y]) => [
			-((x - t.from[0]) * t.scale + t.at[0] - t.mid[0]) * k,
			-((y - t.from[1]) * t.scale + t.at[1] - t.mid[1]) * k,
		],
		kk = k * t.scale;
	const root = D.objects.new("fore", null);
	C.scene.collection.objects.link(root);
	root.parent = tile;
	const J = P(B.logo.joint.at);
	root.location = [J[0], TD / 2, J[1]];
	const strokes = B.logo.strokes.map((s) => {
		let p = s.d;
		if (s.c) {
			p = [];
			const [a, b, c, d] = s.c;
			for (let i = 0; i <= 48; i++) {
				const u = i / 48,
					v = 1 - u;
				p.push(
					[0, 1].map((j) => v * v * v * a[j] + 3 * v * v * u * b[j] + 3 * v * u * u * c[j] + u * u * u * d[j]),
				);
			}
		}
		p = p.map(P);
		const off = s.fore ? J : [0, 0],
			par = s.fore ? root : tile,
			y0 = s.fore ? 0 : TD / 2,
			r = (s.w / 2) * kk,
			flat = 0.0016 / r;
		const c = D.curves.new("ink", "CURVE");
		c.dimensions = "3D";
		c.bevel_depth = r;
		c.bevel_resolution = 12;
		const sp = c.splines.new("POLY");
		sp.points.add(p.length - 1);
		p.forEach((q, i) => {
			sp.points[i].co = [q[0] - off[0], 0, q[1] - off[1], 1];
		});
		c.bevel_factor_mapping_end = "SPLINE";
		c.materials.append(R.inkM);
		const o = D.objects.new("ink", c);
		C.scene.collection.objects.link(o);
		o.parent = par;
		o.location = [0, y0, 0];
		o.scale = [1, flat, 1];
		const dot = () => {
			bpy.ops.mesh.primitive_uv_sphere_add({ radius: r, segments: 48, ring_count: 24 });
			const b = C.active_object;
			bpy.ops.object.shade_smooth();
			b.data.materials.append(R.inkM);
			b.parent = par;
			b.scale = [1, flat, 1];
			return b;
		};
		const len = [0];
		for (let i = 1; i < p.length; i++)
			len.push(len[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
		return {
			o,
			c,
			a: dot(),
			b: dot(),
			len,
			y0,
			pt: (u) => {
				const d = u * len[len.length - 1];
				let i = 0;
				while (i < p.length - 2 && d > len[i + 1]) i++;
				const w = clamp((d - len[i]) / (len[i + 1] - len[i]));
				return [lerp(p[i][0], p[i + 1][0], w) - off[0], y0, lerp(p[i][1], p[i + 1][1], w) - off[1]];
			},
		};
	});
	const disc = (r, m, d) => {
			bpy.ops.mesh.primitive_cylinder_add({ vertices: 96, radius: r, depth: d });
			const o = C.active_object;
			o.rotation_euler = [PI / 2, 0, 0];
			o.data.materials.append(m);
			o.parent = tile;
			o.location = [J[0], TD / 2, J[1]];
			const b = o.modifiers.new("b", "BEVEL");
			b.width = 0.0004;
			b.segments = 2;
			o.data.shade_smooth();
			return o;
		},
		j = B.logo.joint;
	return {
		strokes,
		root,
		ring: disc((j.r + j.w / 2) * kk, R.inkM, 0.0034),
		hole: disc((j.r - j.w / 2) * kk, R.accent, 0.004),
	};
}
/* "Robo-Pi" as nine solid pieces standing on the table, left to right; the dot of the i comes last */
function name(R, x, size) {
	const w = text("Robo-Pi", size, R.white, 0.014, "LEFT");
	w.data.align_y = "BOTTOM_BASELINE";
	w.data.bevel_depth = 0.0016;
	w.data.bevel_resolution = 4;
	w.location = [x, Y, TOP];
	C.view_layer.update();
	for (const o of Array.from(C.selected_objects)) o.select_set(false);
	w.select_set(true);
	C.view_layer.objects.active = w;
	bpy.ops.object.convert({ target: "MESH" });
	bpy.ops.object.mode_set({ mode: "EDIT" });
	bpy.ops.mesh.select_all({ action: "SELECT" });
	bpy.ops.mesh.remove_doubles({ threshold: 0.00001 });
	bpy.ops.mesh.separate({ type: "LOOSE" });
	bpy.ops.object.mode_set({ mode: "OBJECT" });
	bpy.ops.object.transform_apply({ location: true, rotation: true, scale: true });
	const parts = Array.from(C.selected_objects).map((o) => {
		let a = 1e9,
			b = -1e9,
			lo = 1e9;
		for (const v of Array.from(o.data.vertices)) {
			const c = v.co;
			a = Math.min(a, c.x);
			b = Math.max(b, c.x);
			lo = Math.min(lo, c.z);
		}
		return { o, mid: (a + b) / 2, lo: lo - TOP, a, b };
	});
	parts.sort((p, q) => q.mid - p.mid);
	const dot = parts.findIndex((p) => p.lo > size * 0.45);
	if (dot >= 0) parts.push(...parts.splice(dot, 1).map((p) => ({ ...p, dot: true })));
	for (const p of parts) {
		C.view_layer.objects.active = p.o;
		bpy.ops.object.shade_smooth_by_angle({ angle: 0.6 });
	}
	return parts;
}
export async function openLogo(ba, fs, P) {
	const R = await build(ba, fs, "night");
	font = null;
	R.brand = JSON.parse(fs.read("brand.json"));
	const B = R.brand;
	// the slab glows in the harness's own colour and the tile in the logo's cream; both are brought to one brightness, so that the turn from one to the other changes the hue and not the light on the table
	const glow = (hex, s) => {
		const y = lin3(hex),
			q = y.map((v) => v - Math.min(...y) * s),
			k = 0.612 / (0.2126 * q[0] + 0.7152 * q[1] + 0.0722 * q[2]);
		return q.map((v) => v * k);
	};
	R.own = glow(B.accent, 0.92);
	R.cream = glow(B.cream, 0.35);
	R.accent = masked(
		mat("accent", {
			color: R.own.map((v) => Math.min(0.86, v * 0.86)),
			rough: 0.36,
			coat: 0.5,
			coatRough: 0.12,
			emit: R.own,
			power: 1,
		}),
	);
	const I = R.accent.node_tree.nodes.get("Principled BSDF").inputs;
	R.glow = I.get("Emission Strength");
	R.hue = [I.get("Base Color"), I.get("Emission Color")];
	R.white = mat("wordwhite", { color: lin3(B.white), rough: 0.42, coat: 0.2, emit: lin3(B.white), power: 2.6 });
	R.lit = R.white.node_tree.nodes.get("Principled BSDF").inputs.get("Emission Strength");
	R.inkM = masked(
		mat("ink", { color: lin3(B.ink), rough: 0.32, coat: 0.3, coatRough: 0.15, emit: lin3(B.ink), power: 1 }),
		"ink",
	);
	R.slate = mat("slate", { color: [0.06, 0.061, 0.07], rough: 0.38, coat: 0.45, coatRough: 0.22 });
	R.label = mat("label", { color: [0.86, 0.82, 0.74], rough: 0.5, emit: [0.95, 0.88, 0.76], power: 0.7 });
	R.lab = R.label.node_tree.nodes.get("Principled BSDF").inputs.get("Emission Strength");
	stage(R); // everything made above this line shares the table's light rules; slabs and letters come after and are lit by their own glow, the sky and the pool
	R.ours = block(R.accent);
	R.ink = ink(R, R.ours.o);
	R.name = name(R, P.wx ?? 0.222, P.ws ?? 0.27);
	R.S =
		P.end || P.lead
			? []
			: JOBS.map((n, i) => {
					const b = box("slab" + i, SL[0], SL[1], SL[2], R.slate, 0.004),
						t = text(n, 0.056, R.label, 0.0008);
					t.parent = b;
					t.location = [0, SL[1] / 2 + 0.0004, 0];
					b.rotation_mode = "XYZ";
					return b;
				});
	// only the two lights from behind may touch slabs and letters: they draw the edges, and the faces stay dark enough to read
	{
		const col = D.collections.new("edges");
		C.scene.collection.children.link(col);
		for (const o of [
			...Array.from(D.collections.get("noTable").objects),
			R.ours.o,
			...R.S,
			...R.name.map((p) => p.o),
		])
			col.objects.link(o);
		for (const l of [R.rim, R.rim2]) l.light_linking.receiver_collection = col;
	}
	R.H = [R.key, R.rim, R.rim2, R.fill, R.pool];
	for (const k in R.obj) R.obj[k].hide_render = true;
	pose(R, 898);
	R.home = R.arms.flatMap((a) => Object.values(a)).map((o) => [o, [o.location.x, o.location.y, o.location.z]]);
	if (P.end)
		for (const [o] of R.home) {
			o.hide_render = true;
			for (const c of Array.from(o.children)) c.hide_render = true;
		}
	return R;
}
/* ---- the opening ---- */
export const LAND = [2.5, 1.875, 1.25, 0.625],
	LIFT = [5.0, 5.625, 6.25, 6.875],
	HIT = 11.25;
const LAY = [
	[0.045, 0.13, 0.03],
	[-0.04, -0.085, 0],
	[0.028, 0.05, 0],
	[-0.008, -0.018, 0],
];
export const camS = track([
	[0, [0.42, 0.98, 0.17], [0.02, Y, 0.045], 50, 3.2],
	[1.4, [0.25, 1.22, 0.16], [0.01, Y, 0.065], 49, 4],
	[3.2, [0.04, 1.82, 0.165], [0, Y, 0.115], 46.5, 7],
	[5.0, [0, 1.92, 0.175], [0, Y, 0.125], 45.5, 8],
	[8.3, [0, 1.92, 0.225], [0, Y, 0.188], 42, 8],
	[9.6, [0, 1.92, 0.2], [0, Y, 0.15], 42, 8],
	[11.25, [0, 1.9, 0.125], [0, Y, 0.074], 42, 8],
	[17.5, [0, 1.8, 0.118], [0, Y, 0.072], 42, 8],
]);
function strokesAt(R, t, wave) {
	const T = [
			[0, 0.22],
			[0.16, 0.42],
			[0.2, 0.36],
			[0.34, 0.48],
			[0.46, 0.54],
			[0.52, 0.62],
			[0.52, 0.62],
		],
		I = R.ink;
	I.strokes.forEach((s, i) => {
		const u = io((t - T[i][0]) / (T[i][1] - T[i][0])),
			on = t > T[i][0];
		s.c.bevel_factor_end = Math.max(0.0005, u);
		s.b.location = s.pt(u);
		s.a.location = s.pt(0);
		for (const o of [s.o, s.a, s.b]) o.hide_render = !on;
	});
	const j = out((t - 0.3) / 0.3),
		z = Math.max(0.001, j);
	for (const o of [I.ring, I.hole]) {
		o.scale = [z, z, 1];
		o.hide_render = t < 0.3;
	}
	const v = t - wave;
	I.root.rotation_euler = [
		0,
		v < 0 || v > 1.9
			? 0
			: -0.46 *
				ramp(v, 0, 0.28) *
				Math.exp(-Math.max(0, v - 0.28) * 1.9) *
				Math.cos((Math.max(0, v - 0.28) * 2 * PI) / 0.625) *
				(1 - ramp(v, 1.45, 1.9)),
		0,
	];
}
/* the letters rise out of the mirror table one after another; the dot falls and lands on the beat after */
function nameAt(R, t, dotAt) {
	R.name.forEach((p, i) => {
		const o = p.o;
		if (p.dot) {
			const u = clamp((t - dotAt + 0.3) / 0.3),
				b = t > dotAt ? Math.exp(-(t - dotAt) * 11) * Math.abs(Math.sin((t - dotAt) * 15)) * 0.03 : 0;
			o.location = [0, 0, (1 - u * u) * 0.44 + b];
			o.hide_render = t < dotAt - 0.3;
		} else {
			const a = i * 0.042,
				v = t - a,
				u = clamp(v / 0.42),
				s = v <= 0 ? 0 : 1 - Math.exp(-v * 9.5) * Math.cos(v * 11.5);
			o.location = [0, 0, -0.215 * (1 - s)];
			o.hide_render = v <= 0 || u <= 0;
		}
	});
}
const tint = (R, u) => {
	const c = R.own.map((v, i) => lerp(v, R.cream[i], u));
	R.hue[0].default_value = [...c.map((v) => Math.min(0.86, v * 0.86)), 1];
	R.hue[1].default_value = [...c, 1];
};
export function atS(R, t) {
	tint(R, ramp(t, ...R.brand.turn));
	const H = SL[2];
	// slabs: each falls for a third of a second and lands on a beat, then leaves on a beat from the top down
	R.S.forEach((b, i) => {
		const rest = H * 1.5 + H * (3 - i) * 1.0 + 0.0012 * (4 - i),
			fall = 0.335,
			d = t - LAND[i],
			u = clamp((d + fall) / fall),
			hit = d > 0 ? Math.exp(-d * 15) * Math.abs(Math.sin(d * 34)) * 0.0045 : 0;
		const v = Math.max(0, t - LIFT[i]),
			up = 0.0238 * v * v + 0.62 * Math.pow(Math.max(0, t - 8.75), 2.6),
			k = ramp(v, 0, 8.3 - LIFT[i]) * (1 + 0.16 * Math.max(0, t - 8.3)),
			[x, ry, dy] = LAY[i],
			sway = Math.sin(t * 1.3 + i * 1.7) * 0.01 * ramp(v, 0.6, 2);
		b.location = [x * k, Y + dy * k, TOP + rest + (1 - u * u) * 0.56 + hit + up];
		b.rotation_euler = [0.05 * Math.sin(v * 0.9 + i) * k, ry * k + sway, 0];
		b.hide_render = d < -fall || b.location.z > TOP + 1.35;
	});
	// the slab that stays: buried, uncovered, then up, over once, and down as the logo
	const load = LAND.reduce((s, a) => s + ramp(t, a, a + 0.12), 0) / 4,
		free = ramp(t, 6.875, 8.4),
		go = io((t - 10.0) / 1.25),
		spin = io((t - 10.02) / 1.2),
		tl = ramp(t, 10.15, 11.1),
		d = t - HIT;
	const bob = 0.012 * ramp(t, 8.2, 9.4) * (0.6 + 0.4 * Math.sin((t - 8.2) * 2.2)) * (1 - ramp(t, 9.9, 10.2)),
		o = R.ours.o,
		side = (t - 10.0) / 1.25;
	R.ours.key.value = tl;
	const h = lerp(H, TL, tl);
	o.location = [
		TX * go,
		Y + 0.1 * Math.sin(PI * clamp(side)),
		TOP +
			h / 2 +
			0.0004 +
			bob +
			0.155 * Math.pow(Math.sin(PI * clamp(side)), 1.1) +
			(d > 0 ? Math.exp(-d * 12) * Math.abs(Math.sin(d * 24)) * 0.01 : 0),
	];
	o.rotation_euler = [-2 * PI * spin, 0, 0.0];
	const wake = ramp(t, 0, 0.55);
	R.glow.default_value =
		(wake * lerp(1, 0.34, load) + 0.82 * free * lerp(1, 0.96, load)) * 1.0 + (d > 0 ? 0.55 * Math.exp(-d * 5) : 0);
	strokesAt(R, d + 0.02, 14.375 - HIT);
	nameAt(R, d + 0.13, 0.625 + 0.13);
	R.lit.default_value = 2.6 * ramp(d, -0.1, 0.6) + (d > 0 ? 1.4 * Math.exp(-d * 4.5) : 0);
	R.lab.default_value = 0.7 * ramp(t, 0.4, 1.2);
	// a quick pan: only the arms can show it, so they leave the picture instead of the camera
	const X = 3.1 * io((t - 9.95) / 1.3);
	for (const [b, p] of R.home) {
		b.location = [p[0] + X, p[1], p[2]];
		const gone = X > 2.2 || t < 0.05;
		b.hide_render = gone;
		for (const c of Array.from(b.children)) c.hide_render = gone;
	}
	// light: dark at first, a sunrise behind the arms, dusk behind the name
	const r = ramp(t, 0.5, 4.4),
		n = ramp(t, 9.9, 11.5),
		thud = d > 0 ? Math.exp(-d * 5) : 0;
	light(R, {
		key: lerp(lerp(8, 110, r), 80, n),
		rim: lerp(lerp(6, 170, ramp(t, 1.0, 4.2)), 110, n),
		fill: lerp(lerp(1, 16, r), 14, n),
		pool: lerp(lerp(5, 26, r), 26, n) + 30 * thud,
		halo: lerp(lerp(0.1, 0.8, ramp(t, 0.8, 5)), 1.5, n),
		sun: lerp(lerp(1.2, 1.9, r), 0.9, n) * (1 + 0.25 * thud),
		sunZ: lerp(lerp(-1.35, 0.35, ramp(t, 0.6, 5.4)), -3.2, n),
		sunR: lerp(1.3, 1.6, n),
		warm: lerp(ramp(t, 0.8, 4.4), 0.7, n),
	});
	const c = camS(t);
	let kick = 0;
	for (const a of [...LAND, HIT])
		if (t > a) kick += Math.exp(-(t - a) * 11) * Math.sin((t - a) * 60) * (a === HIT ? 0.0042 : 0.0026);
	view(
		R,
		{
			loc: [c.loc[0], c.loc[1], TOP + c.loc[2] + kick],
			tgt: [c.tgt[0], c.tgt[1], TOP + c.tgt[2] + kick * 0.6],
			lens: c.lens,
			f: c.f,
		},
		t * 0.8,
	);
}
/* ---- the closing card, 6.25 s: from the gripper in the mark out to the whole name ---- */
const camE = track([
	[0, [0.4, 0.62, 0.17], [0.405, Y, 0.12], 50, 2.2],
	[0.7, [0.385, 0.68, 0.168], [0.4, Y, 0.12], 49, 2.4],
	[2.1, [0.03, 1.8, 0.122], [0.01, Y, 0.076], 42.5, 7],
	[3.2, [0, 1.9, 0.118], [0, Y, 0.072], 42, 8],
	[6.5, [0, 1.84, 0.116], [0, Y, 0.072], 42, 8],
]);
export function atE(R, t) {
	tint(R, 1);
	R.ours.key.value = 1;
	R.ours.o.location = [TX, Y, TOP + TL / 2 + 0.0004];
	R.glow.default_value = 1.12;
	strokesAt(R, 9, 9 - t + 0.25);
	nameAt(R, t - 0.72, 0.53);
	R.lit.default_value = 2.6;
	const r = ramp(t, 0, 2.6);
	light(R, {
		key: lerp(30, 80, r),
		rim: lerp(60, 110, r),
		fill: 14,
		pool: 26,
		halo: lerp(0.7, 1.6, r),
		sun: 0.95,
		sunZ: lerp(-3.6, -2.7, ramp(t, 0, 6.2)),
		sunR: 1.6,
		warm: 0.7,
	});
	const c = camE(t);
	view(
		R,
		{ loc: [c.loc[0], c.loc[1], TOP + c.loc[2]], tgt: [c.tgt[0], c.tgt[1], TOP + c.tgt[2]], lens: c.lens, f: c.f },
		t * 0.8,
	);
}
/* every value the takes move, keyed on every frame so that motion blur sees real motion */
export function bakeLogo(R, at, f0, f1) {
	const cams = [],
		sc = C.scene,
		I = R.ink,
		inks = I.strokes.flatMap((s) => [s.o, s.a, s.b]);
	const seen = new Map(),
		hide = (o, fr) => {
			const v = o.hide_render;
			if (seen.get(o) !== v || fr.frame === f0) {
				o.keyframe_insert("hide_render", fr);
				seen.set(o, v);
			}
		};
	for (let f = f0; f <= f1; f++) {
		at(R, f / 24);
		const fr = { frame: f };
		for (const o of [...R.S, R.ours.o]) {
			o.keyframe_insert("location", fr);
			o.keyframe_insert("rotation_euler", fr);
			hide(o, fr);
			for (const c of Array.from(o.children))
				if (R.S.includes(o)) {
					c.hide_render = o.hide_render;
					hide(c, fr);
				}
		}
		R.ours.key.keyframe_insert("value", fr);
		for (const s of I.strokes) {
			s.c.keyframe_insert("bevel_factor_end", fr);
			s.b.keyframe_insert("location", fr);
			s.a.keyframe_insert("location", fr);
		}
		for (const o of [...inks, I.ring, I.hole]) hide(o, fr);
		for (const o of [I.ring, I.hole]) o.keyframe_insert("scale", fr);
		I.root.keyframe_insert("rotation_euler", fr);
		for (const p of R.name) {
			p.o.keyframe_insert("location", fr);
			hide(p.o, fr);
		}
		for (const [o] of R.home) {
			if (R.S.length) o.keyframe_insert("location", fr);
			hide(o, fr);
			for (const c of Array.from(o.children)) hide(c, fr);
		}
		R.cam.keyframe_insert("location", fr);
		R.cam.keyframe_insert("rotation_quaternion", fr);
		for (const k of ["lens", "dof.focus_distance", "dof.aperture_fstop"]) R.cam.data.keyframe_insert(k, fr);
		for (const l of R.H) l.data.keyframe_insert("energy", fr);
		for (const s of [
			...R.hue,
			R.glow,
			R.lit,
			R.lab,
			R.sunE,
			R.bg.inputs.get("Color"),
			R.haloDir,
			...R.halo.map((h) => h[1]),
		])
			s.keyframe_insert("default_value", fr);
		R.sun.keyframe_insert("location", fr);
		R.sun.keyframe_insert("scale", fr);
		const q = R.cam.rotation_quaternion,
			l = R.cam.location;
		cams.push([l.x, l.y, l.z, q.w, q.x, q.y, q.z, R.cam.data.lens].map((v) => Math.round(v * 1e6) / 1e6));
	}
	sc.frame_start = f0;
	sc.frame_end = f1;
	return cams;
}
