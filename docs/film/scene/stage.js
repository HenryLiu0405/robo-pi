import bpy from "bpy";
import { build, aim, mat, area, box, TOP } from "./common.js";
import { masked } from "./mask.js";
import { Vector } from "mathutils";
const D = bpy.data,
	C = bpy.context;
export const FPS = 24;
export const SEG = [
	[30, 18, 12, 18, 22, 20, 12, 18],
	[24, 18, 12, 20, 20, 18, 12, 16],
	[24, 18, 12, 20, 22, 18, 12, 16],
	[24, 18, 12, 20, 22, 16, 12, 16],
	[24, 18, 12, 20, 24, 14, 12, 12, 20],
	[14, 18, 12, 20, 24, 12, 10, 12, 14, 24],
];
export const START = [0, 150, 290, 432, 572, 728, 888];
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)),
	S = (x) => {
		x = clamp(x);
		return x * x * (3 - 2 * x);
	};
export const lerp = (a, b, u) => a + (b - a) * u,
	ramp = (t, a, b) => S((t - a) / (b - a));
export const lin = (t, a, b) => clamp((t - a) / (b - a));
/* camera keys: [time, position, target, lens, fstop]; a cubic through them keeps one unbroken move */
export function track(keys) {
	const f = (k) => [...k[1], ...k[2], Math.log(k[3]), Math.log(k[4])];
	return (t) => {
		let i = 0;
		while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
		const a = keys[Math.max(0, i - 1)],
			b = keys[i],
			c = keys[i + 1],
			d = keys[Math.min(keys.length - 1, i + 2)];
		const u = clamp((t - b[0]) / (c[0] - b[0])),
			h = c[0] - b[0],
			P = [a, b, c, d].map(f);
		const o = P[1].map((_, j) => {
			const m1 = i === 0 ? 0 : ((P[2][j] - P[0][j]) / (c[0] - a[0])) * h,
				m2 = i >= keys.length - 2 ? 0 : ((P[3][j] - P[1][j]) / (d[0] - b[0])) * h;
			const u2 = u * u,
				u3 = u2 * u;
			return (
				(2 * u3 - 3 * u2 + 1) * P[1][j] + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * P[2][j] + (u3 - u2) * m2
			);
		});
		return { loc: o.slice(0, 3), tgt: o.slice(3, 6), lens: Math.exp(o[6]), f: Math.exp(o[7]) };
	};
}
export function stage(R) {
	const sc = C.scene;
	// the sun: a wide soft disc far behind the arms that climbs as the tower grows
	bpy.ops.mesh.primitive_circle_add({ vertices: 128, radius: 1, fill_type: "NGON" });
	const sun = C.active_object;
	sun.name = "sun";
	sun.rotation_euler = [Math.PI / 2, 0, 0];
	sun.location = [0, -7, TOP - 1];
	sun.scale = [1.5, 1.5, 1.5];
	const m = D.materials.new("sun");
	m.use_nodes = true;
	const nt = m.node_tree;
	for (const n of Array.from(nt.nodes)) nt.nodes.remove(n);
	const tc = nt.nodes.new("ShaderNodeTexCoord"),
		len = nt.nodes.new("ShaderNodeVectorMath"),
		cr = nt.nodes.new("ShaderNodeValToRGB"),
		em = nt.nodes.new("ShaderNodeEmission"),
		tr = nt.nodes.new("ShaderNodeBsdfTransparent"),
		mx = nt.nodes.new("ShaderNodeMixShader"),
		al = nt.nodes.new("ShaderNodeValToRGB"),
		o = nt.nodes.new("ShaderNodeOutputMaterial");
	len.operation = "LENGTH";
	nt.links.new(tc.outputs.get("Object"), len.inputs[0]);
	const sep = nt.nodes.new("ShaderNodeSeparateXYZ"),
		mr = nt.nodes.new("ShaderNodeMapRange");
	nt.links.new(tc.outputs.get("Object"), sep.inputs[0]);
	nt.links.new(sep.outputs[1], mr.inputs[0]);
	mr.inputs[1].default_value = -1;
	mr.inputs[2].default_value = 1;
	nt.links.new(mr.outputs[0], cr.inputs[0]);
	nt.links.new(len.outputs.get("Value"), al.inputs[0]);
	cr.color_ramp.elements[0].color = [0.86, 0.13, 0.012, 1];
	cr.color_ramp.elements[0].position = 0.12;
	cr.color_ramp.elements[1].color = [1, 0.52, 0.09, 1];
	cr.color_ramp.elements[1].position = 0.92;
	al.color_ramp.elements[0].color = [1, 1, 1, 1];
	al.color_ramp.elements[0].position = 0.94;
	al.color_ramp.elements[1].color = [0, 0, 0, 1];
	al.color_ramp.elements[1].position = 1;
	nt.links.new(cr.outputs[0], em.inputs[0]);
	nt.links.new(al.outputs[0], mx.inputs[0]);
	nt.links.new(tr.outputs[0], mx.inputs[1]);
	nt.links.new(em.outputs[0], mx.inputs[2]);
	nt.links.new(mx.outputs[0], o.inputs[0]);
	m.surface_render_method = "DITHERED";
	sun.data.materials.append(m);
	R.sun = sun;
	R.sunE = em.inputs.get("Strength");
	// haze: a glow around the sun's own direction, in the world so the table and the shells pick it up
	{
		const nt = sc.world.node_tree,
			N = nt.nodes,
			L = nt.links,
			bg = R.bg,
			outN = Array.from(N).find((n) => n.type === "OUTPUT_WORLD") ?? N.new("ShaderNodeOutputWorld");
		const tc = N.new("ShaderNodeTexCoord"),
			nrm = N.new("ShaderNodeVectorMath"),
			dot = N.new("ShaderNodeVectorMath");
		nrm.operation = "NORMALIZE";
		dot.operation = "DOT_PRODUCT";
		L.new(tc.outputs.get("Generated"), nrm.inputs[0]);
		L.new(nrm.outputs[0], dot.inputs[0]);
		R.haloDir = dot.inputs[1];
		const fall = (k, col, w) => {
			const a = N.new("ShaderNodeMath"),
				b = N.new("ShaderNodeMath"),
				e = N.new("ShaderNodeMath"),
				g = N.new("ShaderNodeBackground");
			a.operation = "SUBTRACT";
			L.new(dot.outputs.get("Value"), a.inputs[0]);
			a.inputs[1].default_value = 1;
			b.operation = "MULTIPLY";
			L.new(a.outputs[0], b.inputs[0]);
			b.inputs[1].default_value = k;
			e.operation = "EXPONENT";
			L.new(b.outputs[0], e.inputs[0]);
			const h = N.new("ShaderNodeMath");
			h.operation = "MULTIPLY";
			L.new(e.outputs[0], h.inputs[0]);
			h.inputs[1].default_value = 0;
			g.inputs[0].default_value = [...col, 1];
			L.new(h.outputs[0], g.inputs[1]);
			return [g, h.inputs[1], w];
		};
		R.halo = [fall(7, [0.8, 0.13, 0.075], 0.085), fall(60, [1, 0.38, 0.075], 0.24)];
		let last = bg;
		for (const [g] of R.halo) {
			const ad = N.new("ShaderNodeAddShader");
			L.new(last.outputs[0], ad.inputs[0]);
			L.new(g.outputs[0], ad.inputs[1]);
			last = ad;
		}
		L.new(last.outputs[0], outN.inputs[0]);
	}
	R.world = sc.world;
	// floating dust that catches the light
	const dm = mat("dust", { color: [0.42, 0.36, 0.3], rough: 0.9, emit: [1, 0.75, 0.45], power: 0 });
	bpy.ops.mesh.primitive_ico_sphere_add({ subdivisions: 1, radius: 0.0007 });
	const d0 = C.active_object;
	d0.data.materials.append(dm);
	R.dust = [];
	let s = 7;
	const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
	for (let i = 0; i < 1; i++) {
		const d = i ? D.objects.new("dust", d0.data) : d0;
		if (i) sc.collection.objects.link(d);
		d.location = [lerp(-0.8, 0.8, rnd()), lerp(-0.6, 0.9, rnd()), TOP + 0.03 + rnd() * 0.6];
		const k = 0.5 + rnd();
		d.scale = [k, k, k];
		d.hide_render = true;
		R.dust.push([
			d,
			d.location.toArray ? d.location.toArray() : [d.location[0], d.location[1], d.location[2]],
			rnd() * 6,
			0.004 + rnd() * 0.01,
		]);
	}
	// lights that shape the arms do not wash the table
	const col = D.collections.new("noTable");
	sc.collection.children.link(col);
	for (const ob of Array.from(sc.collection.objects))
		if (ob.type === "MESH" && ob.name !== "table" && ob.name !== "sun") col.objects.link(ob);
	for (const l of [R.rim, R.rim2, R.fill, R.key]) {
		try {
			l.light_linking.receiver_collection = col;
		} catch (e) {
			R.linkErr = String(e);
		}
	}
	R.pool = area("pool", [0, 0.25, TOP + 1.5], [0, -0.1, TOP], 0.5, 0.5, 0, [1, 0.82, 0.6]);
	R.pool.data.specular_factor = 0;
}
/* a program's path in the air: one glowing line per code line, per arm. This colour is what the glow around the line gets; the line itself has a mask, and grade.py gives it the exact gold of brand.json */
const GOLD = [1.0, 0.43, 0.03];
export function paths(R, p) {
	const M = R.M,
		out = [];
	for (const s of [0, 1]) {
		let a = START[p];
		SEG[p].forEach((n, i) => {
			const b = a + n,
				pts = M.tcp[s].slice(a, b + 1);
			let len = 0;
			for (let k = 1; k < pts.length; k++)
				len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1], pts[k][2] - pts[k - 1][2]);
			const g = masked(mat("g", { color: [0, 0, 0], emit: GOLD, power: 0 })),
				e = g.node_tree.nodes.get("Principled BSDF").inputs.get("Emission Strength");
			let o = null,
				kind;
			if (len < 0.012) {
				kind = "knot";
				bpy.ops.mesh.primitive_uv_sphere_add({ radius: 0.0052, segments: 24, ring_count: 12 });
				o = C.active_object;
				o.location = [pts[0][0], pts[0][1], Math.max(TOP + 0.006, pts[0][2])];
				o.data.materials.append(g);
			} else {
				kind = "line";
				const c = D.curves.new("path", "CURVE");
				c.dimensions = "3D";
				c.bevel_depth = 0.0014;
				c.bevel_resolution = 3;
				c.bevel_factor_mapping_start = c.bevel_factor_mapping_end = "SPLINE";
				// a smooth curve through the recorded points, six pieces for every recorded step, so point 6k is where the gripper was at step k
				const v = pts.map((q, k) => {
						const w = k === 0 || k === pts.length - 1 ? [q, q, q] : [q, pts[k - 1], pts[k + 1]];
						return [0, 1, 2].map((d) => (w[0][d] * 2 + w[1][d] + w[2][d]) / 4);
					}),
					U = 6,
					fine = [];
				for (let k = 0; k < v.length - 1; k++)
					for (let m = 0; m < U; m++) {
						const u = m / U,
							a0 = v[Math.max(0, k - 1)],
							a1 = v[k],
							a2 = v[k + 1],
							a3 = v[Math.min(v.length - 1, k + 2)];
						fine.push(
							[0, 1, 2].map(
								(d) =>
									0.5 *
									(2 * a1[d] +
										(a2[d] - a0[d]) * u +
										(2 * a0[d] - 5 * a1[d] + 4 * a2[d] - a3[d]) * u * u +
										(3 * a1[d] - a0[d] - 3 * a2[d] + a3[d]) * u * u * u),
							),
						);
					}
				fine.push(v[v.length - 1]);
				c.bevel_factor_mapping_start = c.bevel_factor_mapping_end = "RESOLUTION";
				const sp = c.splines.new("POLY");
				sp.points.add(fine.length - 1);
				fine.forEach((q, k) => {
					sp.points[k].co = [q[0], q[1], Math.max(TOP + 0.004, q[2]), 1];
				});
				c.materials.append(g);
				o = D.objects.new("path", c);
				C.scene.collection.objects.link(o);
			}
			const moves =
				kind === "line" ||
				(M.events &&
					Object.values(M.events).some(
						(v) =>
							v.arms.includes(s) &&
							v.grab >= a - 1 &&
							v.release <= b + 400 &&
							(Math.abs(v.grab - b) < 6 || Math.abs(v.release - b) < 12),
					));
			out.push({ s, i, a, b, kind, o, e, moves });
			a = b;
		});
	}
	return out;
}
/* draw(t) says how far each line is drawn; the gripper then consumes it as it passes */
export function drawPaths(list, step, drawn, power) {
	for (const q of list) {
		const d = clamp(drawn(q.i)),
			gone = clamp((step - q.a) / (q.b - q.a)),
			flash = d > 0 && d < 1 ? 1.7 : 1,
			live = step > q.a && step < q.b ? 1.5 : 1;
		let v = power * flash * live;
		if (q.kind === "line") {
			q.o.data.bevel_factor_start = gone;
			q.o.data.bevel_factor_end = Math.min(1, Math.max(d, gone + 0.0005));
			if (d <= 0 || gone >= 1) v = 0;
			q.o.hide_render = v === 0;
		} else {
			const k = q.moves ? S(d) * (1 - S((step - q.b) / 6)) : 0;
			const z = Math.max(0.0001, k);
			q.o.scale = [z, z, z];
			q.o.hide_render = k <= 0;
			v *= 1.2;
		}
		q.e.default_value = v;
	}
}
export function light(R, L) {
	R.key.data.energy = L.key;
	R.rim.data.energy = L.rim;
	R.rim2.data.energy = L.rim * 0.55;
	R.fill.data.energy = L.fill;
	R.pool.data.energy = L.pool;
	R.sunE.default_value = L.sun;
	R.sun.location = [0, -7, TOP + L.sunZ];
	R.sun.scale = [L.sunR ?? 1.5, L.sunR ?? 1.5, 1];
	R.haloK = (L.halo ?? 0.5) * L.sun;
	const w = L.warm ?? 0;
	R.bg.inputs.get("Color").default_value = [lerp(0.0035, 0.013, w), lerp(0.0045, 0.012, w), lerp(0.008, 0.03, w), 1];
}
export function dust(R, t) {
	for (const [d, p, ph, sp] of R.dust)
		d.location = [
			p[0] + Math.sin(t * 0.3 + ph) * 0.02,
			p[1] + Math.cos(t * 0.23 + ph) * 0.02,
			p[2] + ((t * sp) % 0.4),
		];
}
export function view(R, c, t) {
	const n = 0.0012,
		j = [
			Math.sin(t * 1.1) * n + Math.sin(t * 2.3 + 1) * n * 0.4,
			Math.cos(t * 0.9) * n,
			Math.sin(t * 1.4 + 2) * n * 0.7,
		];
	aim(
		R,
		c.loc.map((v, i) => v + j[i]),
		c.tgt,
		c.lens,
		c.f,
		0,
		c.shift ?? 0,
	);
	// the glow sits where this camera sees the sun
	const d = Vector([R.sun.location.x, R.sun.location.y, Math.max(R.sun.location.z, TOP - 0.7)])
		.sub(R.cam.location)
		.normalized();
	R.haloDir.default_value = [d.x, d.y, d.z];
	for (const [, k, w] of R.halo) k.default_value = R.haloK * w;
}
/* a picture standing on the floor as a glowing panel */
export function panel(name, w, h, src, seq) {
	const b = box(
		name + "body",
		w + 0.012,
		0.016,
		h + 0.012,
		D.materials.get("panelbody") ?? mat("panelbody", { color: [0.006, 0.006, 0.007], rough: 0.3, coat: 0.3 }),
		0.002,
	);
	bpy.ops.mesh.primitive_plane_add({ size: 1 });
	const p = C.active_object;
	p.name = name;
	p.scale = [w, h, 1];
	bpy.ops.object.transform_apply({ location: false, rotation: false, scale: true });
	p.parent = b;
	p.rotation_euler = [Math.PI / 2, 0, Math.PI];
	p.location = [0, 0.0095, 0];
	const m = D.materials.new(name);
	m.use_nodes = true;
	const nt = m.node_tree,
		N = nt.nodes;
	for (const n of Array.from(N)) N.remove(n);
	const im = D.images.load(src),
		tx = N.new("ShaderNodeTexImage"),
		em = N.new("ShaderNodeEmission"),
		o = N.new("ShaderNodeOutputMaterial");
	if (seq) {
		im.source = "SEQUENCE";
		tx.image = im;
		const u = tx.image_user;
		u.frame_duration = seq.n;
		u.frame_start = seq.start ?? 0;
		u.frame_offset = seq.offset ?? -1;
		u.use_auto_refresh = true;
	} else tx.image = im;
	tx.interpolation = "Cubic";
	nt.links.new(tx.outputs[0], em.inputs[0]);
	nt.links.new(em.outputs[0], o.inputs[0]);
	em.inputs[1].default_value = 0;
	p.data.materials.append(m);
	return { body: b, face: p, e: em.inputs[1], w, h };
}
/* takes made of the recorded run; tower.js adds its own */
export const TAKES = {};
export async function open(ba, fs, look, name) {
	const R = await build(ba, fs, look);
	stage(R);
	const K = TAKES[name];
	// the long board alone can turn into the logo's gold bar
	const g = D.materials.get("maple").copy();
	g.name = "bar";
	const p = g.node_tree.nodes.get("Principled BSDF");
	p.inputs.get("Emission Color").default_value = [0.8, 0.52, 0.13, 1];
	R.gold = p.inputs.get("Emission Strength");
	R.gold.default_value = 0;
	R.obj.block0.data.materials[0] = g;
	const P = K.progs.map((i) => paths(R, i));
	if (K.init) K.init(R);
	return { R, K, P };
}
/* bake every frame as keys so the renderer can blur real motion */
export function bake(X, f0, f1) {
	const cams = [],
		{ R, K, P } = X,
		objs = [...R.arms.flatMap((a) => Object.values(a)), ...Object.values(R.obj)],
		sc = C.scene;
	for (let f = f0; f <= f1; f++) {
		const t = f / FPS;
		K.at(R, t, P);
		dust(R, t);
		const fr = { frame: f };
		for (const o of objs) {
			o.keyframe_insert("location", fr);
			o.keyframe_insert("rotation_quaternion", fr);
		}
		R.cam.keyframe_insert("location", fr);
		R.cam.keyframe_insert("rotation_quaternion", fr);
		R.cam.data.keyframe_insert("lens", fr);
		R.cam.data.keyframe_insert("shift_x", fr);
		R.cam.data.keyframe_insert("dof.focus_distance", fr);
		R.cam.data.keyframe_insert("dof.aperture_fstop", fr);
		for (const l of [R.key, R.rim, R.rim2, R.fill, R.pool]) l.data.keyframe_insert("energy", fr);
		R.sunE.keyframe_insert("default_value", fr);
		R.sun.keyframe_insert("location", fr);
		R.sun.keyframe_insert("scale", fr);
		R.gold.keyframe_insert("default_value", fr);
		R.bg.inputs.get("Color").keyframe_insert("default_value", fr);
		R.haloDir.keyframe_insert("default_value", fr);
		for (const [, k] of R.halo) k.keyframe_insert("default_value", fr);
		for (const L of P)
			for (const q of L) {
				q.e.keyframe_insert("default_value", fr);
				q.o.keyframe_insert("hide_render", fr);
				if (q.kind === "line") {
					q.o.data.keyframe_insert("bevel_factor_start", fr);
					q.o.data.keyframe_insert("bevel_factor_end", fr);
				} else q.o.keyframe_insert("scale", fr);
			}
		{
			const q = R.cam.rotation_quaternion,
				l = R.cam.location;
			cams.push([l.x, l.y, l.z, q.w, q.x, q.y, q.z, R.cam.data.lens].map((v) => Math.round(v * 1e6) / 1e6));
		}
		if (f % 6 === 0 || f === f1) for (const [d] of R.dust) d.keyframe_insert("location", fr);
	}
	sc.frame_start = f0;
	sc.frame_end = f1;
	return cams;
}
