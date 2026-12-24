/* A dark mirror floor where recordings stand as glowing panels; the camera looks along +y. Takes P and Q are set here. */
import bpy from "bpy";
import { ROOT, mat, box } from "./common.js";
import { clamp } from "./stage.js";
const D = bpy.data,
	C = bpy.context,
	B = ROOT;
export const MX = 14;
export async function room(ba, samples) {
	await ba.session.reset({ width: 1920, height: 1080, fps: 24 });
	for (const o of Array.from(D.objects)) D.objects.remove(o);
	const sc = C.scene;
	sc.render.engine = "BLENDER_EEVEE";
	const ee = sc.eevee;
	ee.taa_render_samples = samples ?? 32;
	ee.use_raytracing = true;
	try {
		ee.ray_tracing_options.resolution_scale = "1";
	} catch (e) {}
	// recordings keep their own colours: no film curve in this room
	sc.view_settings.view_transform = "Standard";
	try {
		sc.view_settings.look = "None";
	} catch (e) {}
	const R = {},
		floor = box("floor", 400, 400, 0.05, mat("floor", { color: [0.004, 0.0045, 0.006], rough: 0.13, spec: 0.42 }), 0);
	floor.location = [0, 0, -0.025];
	sc.world = sc.world ?? D.worlds.new("w");
	sc.world.use_nodes = true;
	const nt = sc.world.node_tree,
		N = nt.nodes;
	for (const n of Array.from(N)) N.remove(n);
	const tc = N.new("ShaderNodeTexCoord"),
		sp = N.new("ShaderNodeSeparateXYZ"),
		cr = N.new("ShaderNodeValToRGB"),
		bg = N.new("ShaderNodeBackground"),
		o = N.new("ShaderNodeOutputWorld");
	nt.links.new(tc.outputs.get("Generated"), sp.inputs[0]);
	nt.links.new(sp.outputs[2], cr.inputs[0]);
	nt.links.new(cr.outputs[0], bg.inputs[0]);
	nt.links.new(bg.outputs[0], o.inputs[0]);
	cr.color_ramp.interpolation = "B_SPLINE";
	const e = cr.color_ramp.elements;
	e[0].position = 0;
	e[0].color = [0.04, 0.013, 0.007, 1];
	e[1].position = 0.4;
	e[1].color = [0.001, 0.0013, 0.0034, 1];
	for (const [p, c] of [
		[0.018, [0.016, 0.0055, 0.0052]],
		[0.05, [0.0062, 0.0028, 0.005]],
		[0.13, [0.0022, 0.0018, 0.0046]],
	]) {
		const m = e.new(p);
		m.color = [...c, 1];
	}
	R.glow = bg.inputs[1];
	const cd = D.cameras.new("cam"),
		cam = D.objects.new("cam", cd);
	sc.collection.objects.link(cam);
	sc.camera = cam;
	cam.rotation_mode = "QUATERNION";
	cd.clip_start = 0.01;
	cd.clip_end = 600;
	cd.sensor_width = 36;
	R.cam = cam;
	return R;
}
const bodyMat = () =>
	D.materials.get("panelbody") ?? mat("panelbody", { color: [0.004, 0.004, 0.005], rough: 0.35, coat: 0.2 });
/* a screen material; seq: { n, start, offset } plays numbered pictures, one a frame */
export function screen(name, src, seq, share) {
	const m = D.materials.new(name);
	m.use_nodes = true;
	const nt = m.node_tree,
		N = nt.nodes;
	for (const n of Array.from(N)) N.remove(n);
	const im = share ?? D.images.load(B + src),
		tx = N.new("ShaderNodeTexImage"),
		em = N.new("ShaderNodeEmission"),
		o = N.new("ShaderNodeOutputMaterial");
	if (seq) {
		im.source = "SEQUENCE";
		tx.image = im;
		const u = tx.image_user;
		u.frame_duration = seq.n;
		u.frame_start = seq.start;
		u.frame_offset = seq.offset ?? -1;
		u.use_auto_refresh = true;
	} else tx.image = im;
	tx.interpolation = "Cubic";
	tx.extension = "EXTEND";
	nt.links.new(tx.outputs[0], em.inputs[0]);
	nt.links.new(em.outputs[0], o.inputs[0]);
	em.inputs[1].default_value = 1;
	return { m, e: em.inputs[1], tx, im };
}
export function stand(name, w, h, scr, x, y, yaw, uv) {
	const b = box(name + "b", w + 0.03, 0.05, h + 0.03, bodyMat(), 0.006),
		me = D.meshes.new(name);
	me.from_pydata(
		[
			[-w / 2, 0, -h / 2],
			[w / 2, 0, -h / 2],
			[w / 2, 0, h / 2],
			[-w / 2, 0, h / 2],
		],
		[],
		[[0, 1, 2, 3]],
	);
	me.update();
	const u = uv ?? [0, 0, 1, 1],
		L = me.uv_layers.new({ name: "uv" });
	[
		[u[0], u[1]],
		[u[2], u[1]],
		[u[2], u[3]],
		[u[0], u[3]],
	].forEach((q, i) => {
		L.data[i].uv = q;
	});
	const p = D.objects.new(name, me);
	C.scene.collection.objects.link(p);
	p.parent = b;
	p.location = [0, -0.0275, 0];
	b.location = [x, y, h / 2 + 0.03];
	b.rotation_euler = [0, 0, yaw ?? 0];
	me.materials.append(scr.m);
	return { body: b, face: p };
}
/* like track() in stage.js, but it never swings past a key, so a hold after a fast move really holds */
export function calm(keys) {
	const f = (k) => [...k[1], ...k[2], Math.log(k[3]), Math.log(k[4])],
		K = keys.map(f),
		n = keys.length,
		T = keys.map((k) => k[0]);
	const sl = K.slice(1).map((v, i) => v.map((x, j) => (x - K[i][j]) / (T[i + 1] - T[i])));
	const m = K.map((v, i) =>
		v.map((_, j) => {
			if (i === 0 || i === n - 1) return 0;
			const a = sl[i - 1][j],
				b = sl[i][j];
			if (a * b <= 0) return 0;
			const h0 = T[i] - T[i - 1],
				h1 = T[i + 1] - T[i],
				w1 = 2 * h1 + h0,
				w2 = h1 + 2 * h0;
			return (w1 + w2) / (w1 / a + w2 / b);
		}),
	);
	return (t) => {
		let i = 0;
		while (i < n - 2 && t > T[i + 1]) i++;
		const h = T[i + 1] - T[i],
			u = clamp((t - T[i]) / h),
			u2 = u * u,
			u3 = u2 * u;
		const o = K[i].map(
			(p, j) =>
				(2 * u3 - 3 * u2 + 1) * p +
				(u3 - 2 * u2 + u) * h * m[i][j] +
				(3 * u2 - 2 * u3) * K[i + 1][j] +
				(u3 - u2) * h * m[i + 1][j],
		);
		return { loc: o.slice(0, 3), tgt: o.slice(3, 6), lens: Math.exp(o[6]), f: Math.exp(o[7]) };
	};
}
/* every value takes P and Q move, keyed on every frame */
export function bakeRoom(R, f0, f1, when) {
	const sc = C.scene,
		cams = [];
	const hide = (q, v, fr) => {
		for (const o of [q.body, q.face]) {
			o.hide_render = v;
			o.keyframe_insert("hide_render", fr);
		}
	};
	for (let f = f0; f <= f1; f++) {
		when(R, f / 24);
		const fr = { frame: f };
		R.cam.keyframe_insert("location", fr);
		R.cam.keyframe_insert("rotation_quaternion", fr);
		R.cam.data.keyframe_insert("lens", fr);
		for (const s of [R.kit, ...R.mods, ...R.rows]) s.e.keyframe_insert("default_value", fr);
		R.glow.keyframe_insert("default_value", fr);
		for (const s of R.rows)
			if (f === f0 || s.was !== s.on) {
				for (const q of s.o) hide(q, !s.on, fr);
				s.was = s.on;
			}
		if (R.kp && (f === f0 || R.kw !== R.kp.on)) {
			hide(R.kp, !R.kp.on, fr);
			R.kw = R.kp.on;
		}
		const q = R.cam.rotation_quaternion,
			l = R.cam.location;
		cams.push([l.x, l.y, l.z, q.w, q.x, q.y, q.z, R.cam.data.lens].map((v) => Math.round(v * 1e6) / 1e6));
	}
	sc.frame_start = f0;
	sc.frame_end = f1;
	return cams;
}
