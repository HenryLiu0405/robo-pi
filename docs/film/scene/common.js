import bpy from "bpy";
import { Matrix, Vector, Quaternion } from "mathutils";
const D = bpy.data,
	C = bpy.context;
/* The scene folder. setup.sh and take.sh link it here, so that Blender's own file loaders get a path without spaces. */
export const ROOT = "/tmp/robo-pi-film/";
export const TOP = 0.765;
export function mat(name, o) {
	const m = D.materials.new(name);
	m.use_nodes = true;
	const b = m.node_tree.nodes.get("Principled BSDF"),
		s = (k, v) => {
			b.inputs.get(k).default_value = v;
		};
	s("Base Color", [...o.color, 1]);
	s("Roughness", o.rough ?? 0.5);
	s("Metallic", o.metal ?? 0);
	if (o.coat) {
		s("Coat Weight", o.coat);
		s("Coat Roughness", o.coatRough ?? 0.08);
	}
	if (o.emit) {
		s("Emission Color", [...o.emit, 1]);
		s("Emission Strength", o.power ?? 1);
	}
	if (o.spec != null) s("Specular IOR Level", o.spec);
	if (o.sss) {
		s("Subsurface Weight", o.sss);
		s("Subsurface Radius", [0.01, 0.006, 0.004]);
	}
	return m;
}
export function wood(name, a, b, scale) {
	const m = mat(name, { color: a, rough: 0.52, coat: 0.12 }),
		nt = m.node_tree,
		N = nt.nodes,
		L = nt.links;
	const tc = N.new("ShaderNodeTexCoord"),
		mp = N.new("ShaderNodeMapping"),
		no = N.new("ShaderNodeTexNoise"),
		cr = N.new("ShaderNodeValToRGB"),
		bu = N.new("ShaderNodeBump");
	mp.inputs.get("Scale").default_value = scale;
	no.inputs.get("Scale").default_value = 6;
	no.inputs.get("Detail").default_value = 8;
	no.inputs.get("Roughness").default_value = 0.62;
	cr.color_ramp.elements[0].position = 0.36;
	cr.color_ramp.elements[0].color = [...b, 1];
	cr.color_ramp.elements[1].position = 0.64;
	cr.color_ramp.elements[1].color = [...a, 1];
	bu.inputs.get("Strength").default_value = 0.08;
	bu.inputs.get("Distance").default_value = 0.002;
	L.new(tc.outputs.get("Object"), mp.inputs.get("Vector"));
	L.new(mp.outputs.get("Vector"), no.inputs.get("Vector"));
	L.new(no.outputs[0], cr.inputs[0]);
	const p = N.get("Principled BSDF");
	L.new(cr.outputs[0], p.inputs.get("Base Color"));
	L.new(no.outputs[0], bu.inputs.get("Height"));
	L.new(bu.outputs[0], p.inputs.get("Normal"));
	return m;
}
export function box(name, sx, sy, sz, m, bev) {
	bpy.ops.mesh.primitive_cube_add({ size: 1 });
	const o = C.active_object;
	o.name = name;
	o.scale = [sx, sy, sz];
	bpy.ops.object.transform_apply({ location: false, rotation: false, scale: true });
	if (bev) {
		const b = o.modifiers.new("b", "BEVEL");
		b.width = bev;
		b.segments = 3;
		b.harden_normals = true;
	}
	o.data.shade_smooth();
	o.data.materials.append(m);
	return o;
}
export function area(name, loc, target, sx, sy, power, color) {
	const l = D.lights.new(name, "AREA");
	l.shape = "RECTANGLE";
	l.size = sx;
	l.size_y = sy;
	l.energy = power;
	l.color = color;
	const o = D.objects.new(name, l);
	C.scene.collection.objects.link(o);
	o.location = loc;
	o.rotation_euler = Vector(target).sub(Vector(loc)).to_track_quat("-Z", "Y").to_euler();
	return o;
}
export function m4(a) {
	return Matrix([a.slice(0, 4), a.slice(4, 8), a.slice(8, 12), [0, 0, 0, 1]]);
}
export const LOOKS = {
	night: {
		table: [0.006, 0.0065, 0.008],
		tableRough: 0.16,
		world: [0.004, 0.005, 0.008],
		arm: [0.012, 0.012, 0.014],
		shell: [0.78, 0.77, 0.74],
		key: 26,
		rim: 34,
		fill: 2.0,
		keyC: [1, 0.86, 0.68],
		rimC: [0.55, 0.72, 1],
	},
};
export async function build(ba, fs, look) {
	const K = LOOKS[look],
		M = JSON.parse(fs.read("motion.json")),
		R = { M, K, arms: [], obj: {} };
	await ba.session.reset({ width: 1920, height: 1080, fps: 24 });
	for (const o of Array.from(D.objects)) D.objects.remove(o);
	const sc = C.scene;
	sc.render.engine = "BLENDER_EEVEE";
	const black = mat("black", { color: K.arm, rough: 0.34, coat: 0.25, coatRough: 0.2 }),
		shell = mat("shell", { color: K.shell, rough: 0.3, coat: 0.5, coatRough: 0.12 }),
		rubber = mat("rubber", { color: [0.008, 0.008, 0.009], rough: 0.62 });
	const mats = { link3: shell, link7: rubber, link8: rubber };
	const mesh = {};
	for (const n of M.links) {
		bpy.ops.wm.stl_import({ filepath: ROOT + "assets/x5/meshes/" + n + ".STL" });
		const o = C.active_object;
		bpy.ops.object.mode_set({ mode: "EDIT" });
		bpy.ops.mesh.select_all({ action: "SELECT" });
		bpy.ops.mesh.remove_doubles({ threshold: 0.00002 });
		bpy.ops.object.mode_set({ mode: "OBJECT" });
		bpy.ops.object.shade_smooth_by_angle({ angle: 0.5 });
		o.data.materials.clear();
		o.data.materials.append(mats[n] ?? black);
		mesh[n] = o.data;
		D.objects.remove(o);
	}
	for (const s of [0, 1]) {
		const A = {};
		for (const n of M.links) {
			const o = D.objects.new((s ? "R_" : "L_") + n, mesh[n]);
			sc.collection.objects.link(o);
			o.rotation_mode = "QUATERNION";
			A[n] = o;
		}
		R.arms.push(A);
	}
	// the wrist cameras the recorded robot carries
	const Rz = (a) =>
			Matrix([
				[Math.cos(a), -Math.sin(a), 0, 0],
				[Math.sin(a), Math.cos(a), 0, 0],
				[0, 0, 1, 0],
				[0, 0, 0, 1],
			]),
		Ry = (a) =>
			Matrix([
				[Math.cos(a), 0, Math.sin(a), 0],
				[0, 1, 0, 0],
				[-Math.sin(a), 0, Math.cos(a), 0],
				[0, 0, 0, 1],
			]),
		Tr = (x, y, z) =>
			Matrix([
				[1, 0, 0, x],
				[0, 1, 0, y],
				[0, 0, 1, z],
				[0, 0, 0, 1],
			]);
	const cb = Tr(0.057, 0, 0).matmul(Rz(-Math.PI)),
		cc = cb
			.matmul(Tr(-0.0275, 0, 0.05))
			.matmul(Rz(Math.PI))
			.matmul(Ry(0.3491))
			.matmul(Rz(-Math.PI / 2));
	for (const [f, m, X] of [
		["camera_base_light", black, cb],
		["camera_light", shell, cc],
	]) {
		bpy.ops.wm.stl_import({ filepath: ROOT + "assets/" + f + ".stl" });
		const o = C.active_object;
		bpy.ops.object.shade_smooth_by_angle({ angle: 0.6 });
		o.data.materials.clear();
		o.data.materials.append(m);
		const me = o.data;
		D.objects.remove(o);
		for (const s of [0, 1]) {
			const c = D.objects.new((s ? "R_" : "L_") + f, me);
			sc.collection.objects.link(c);
			c.parent = R.arms[s].link6;
			c.matrix_local = X;
		}
	}
	const maple = wood("maple", [0.8, 0.6, 0.36], [0.66, 0.45, 0.24], [2.2, 26, 26]),
		oak = wood("oak", [0.62, 0.38, 0.17], [0.46, 0.25, 0.1], [3, 30, 30]);
	const chalk = mat("chalk", { color: [0.82, 0.81, 0.78], rough: 0.55 }),
		green = mat("green", { color: [0.13, 0.42, 0.045], rough: 0.42, coat: 0.2 });
	const by = { block0: maple, block7: maple, block3: oak, block4: green };
	for (const k in M.objects) {
		const z = M.objects[k].size;
		let o;
		if (k === "block4") {
			const w = z[0] / 2,
				h = z[1],
				l = z[2] / 2,
				me = D.meshes.new("roof"),
				y0 = -h / 3,
				y1 = (2 * h) / 3;
			me.from_pydata(
				[
					[-w, y0, -l],
					[w, y0, -l],
					[0, y1, -l],
					[-w, y0, l],
					[w, y0, l],
					[0, y1, l],
				],
				[],
				[
					[0, 2, 1],
					[3, 4, 5],
					[0, 1, 4, 3],
					[1, 2, 5, 4],
					[2, 0, 3, 5],
				],
			);
			me.update();
			o = D.objects.new(k, me);
			sc.collection.objects.link(o);
			const b = o.modifiers.new("b", "BEVEL");
			b.width = 0.0012;
			b.segments = 3;
			me.materials.append(green);
		} else o = box(k, z[0], z[1], z[2], by[k] ?? chalk, 0.0014);
		o.name = k;
		o.rotation_mode = "QUATERNION";
		R.obj[k] = o;
	}
	const tm = mat("table", { color: K.table, rough: K.tableRough, spec: 0.5 });
	const t = box("table", 9, 9, 0.05, tm, 0);
	t.location = [0, 0, TOP - 0.025];
	R.table = t;
	R.tableMat = tm;
	sc.world = sc.world ?? D.worlds.new("w");
	sc.world.use_nodes = true;
	const bg = sc.world.node_tree.nodes.get("Background") ?? sc.world.node_tree.nodes.new("ShaderNodeBackground");
	bg.inputs.get("Color").default_value = [...K.world, 1];
	bg.inputs.get("Strength").default_value = 1;
	R.bg = bg;
	const T = [0, -0.12, TOP + 0.06];
	R.key = area("key", [-0.95, 0.35, TOP + 1.25], T, 0.9, 0.5, K.key, K.keyC);
	R.rim = area("rim", [0.9, -1.35, TOP + 0.95], T, 1.4, 0.35, K.rim, K.rimC);
	R.rim2 = area("rim2", [-1.1, -1.2, TOP + 0.7], T, 0.3, 1.1, K.rim * 0.5, K.rimC);
	R.fill = area("fill", [0.4, 1.6, TOP + 0.8], T, 2.2, 1.2, K.fill, [0.8, 0.88, 1]);
	const cd = D.cameras.new("cam"),
		cam = D.objects.new("cam", cd);
	sc.collection.objects.link(cam);
	sc.camera = cam;
	cam.rotation_mode = "QUATERNION";
	R.cam = cam;
	cd.clip_start = 0.01;
	cd.sensor_width = 36;
	const ee = sc.eevee;
	ee.taa_render_samples = 32;
	ee.use_raytracing = true;
	try {
		ee.ray_tracing_options.resolution_scale = "1";
	} catch (e) {}
	sc.view_settings.view_transform = "AgX";
	try {
		sc.view_settings.look = "AgX - Medium High Contrast";
	} catch (e) {}
	return R;
}
export function pose(R, step) {
	const M = R.M,
		i = Math.max(0, Math.min(M.steps, step)),
		a = Math.floor(i),
		b = Math.min(M.steps, a + 1),
		u = i - a;
	const put = (o, seq) => {
		const p = seq[Math.min(a, seq.length - 1)],
			q = seq[Math.min(b, seq.length - 1)],
			A = m4(p).decompose(),
			B = m4(q).decompose();
		o.location = A[0].lerp(B[0], u);
		o.rotation_quaternion = A[1].slerp(B[1], u);
	};
	for (const s of [0, 1]) for (const n of M.links) put(R.arms[s][n], M.arms[s][n]);
	for (const k in M.objects) put(R.obj[k], M.objects[k].m);
}
export function aim(R, loc, target, lens, fstop, roll, shift) {
	R.cam.data.shift_x = shift ?? 0;
	const v = Vector(target).sub(Vector(loc));
	let q = v.to_track_quat("-Z", "Y");
	if (roll) q = q.matmul(Quaternion([0, 0, 1], roll));
	R.cam.location = loc;
	R.cam.rotation_quaternion = q;
	R.cam.data.lens = lens;
	R.cam.data.dof.use_dof = !!fstop;
	if (fstop) {
		R.cam.data.dof.aperture_fstop = fstop;
		R.cam.data.dof.focus_distance = v.length;
	}
}
