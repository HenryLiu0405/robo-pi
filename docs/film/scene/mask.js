/* The accent leaves the renderer with a mask of its own, because the film curve cannot reach the brand colours; grade.py puts the exact colour back. The logo's mark has a second one.
   Bloom is made here too, so that one render gives the picture and the mask. */
import bpy from "bpy";
const D = bpy.data,
	C = bpy.context;
export function masked(m, name) {
	const nt = m.node_tree,
		a = nt.nodes.new("ShaderNodeOutputAOV");
	a.aov_name = name ?? "acc";
	a.inputs.get("Value").default_value = 1;
	return m;
}
export function mask(dir, bloom, masks) {
	const sc = C.scene,
		vl = C.view_layer;
	for (const n of masks)
		if (!Array.from(vl.aovs).some((a) => a.name === n)) {
			const a = vl.aovs.add();
			a.name = n;
			a.type = "VALUE";
		}
	const g = D.node_groups.new("comp", "CompositorNodeTree"),
		N = g.nodes,
		L = g.links;
	g.interface.new_socket({ name: "Image", in_out: "OUTPUT", socket_type: "NodeSocketColor" });
	const rl = N.new("CompositorNodeRLayers"),
		gl = N.new("CompositorNodeGlare"),
		out = N.new("NodeGroupOutput"),
		fo = N.new("CompositorNodeOutputFile"),
		s = (k, v) => {
			gl.inputs.get(k).default_value = v;
		};
	s("Type", "Bloom");
	s("Quality", "High");
	s("Threshold", bloom.threshold);
	s("Strength", bloom.strength);
	s("Size", bloom.size);
	L.new(rl.outputs.get("Image"), gl.inputs.get("Image"));
	L.new(gl.outputs.get("Image"), out.inputs[0]);
	fo.directory = dir;
	fo.file_name = "mask_";
	fo.format.media_type = "IMAGE";
	fo.format.file_format = "PNG";
	fo.format.color_mode = "BW";
	fo.format.color_depth = "8";
	fo.format.color_management = "OVERRIDE";
	fo.format.view_settings.view_transform = "Raw";
	masks.forEach((n, i) => {
		fo.file_output_items.new("FLOAT", n);
		L.new(rl.outputs.get(n), fo.inputs[i]);
	});
	sc.compositing_node_group = g;
	return { items: Array.from(fo.file_output_items).map((i) => i.name) };
}
