# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "pillow", "trimesh"]
# ///
"""cameras.py : the light-coloured parts of the robot's wrist camera and its mount, from the model's .glb files into .stl"""

import pathlib

import numpy as np
import trimesh

ASSETS = pathlib.Path(__file__).parent.parent / "scene/assets"
for name in ("camera", "camera_base"):
    scene = trimesh.load(ASSETS / f"x5/meshes/{name}.glb", process=False)
    parts = []
    for node in scene.graph.nodes_geometry:
        transform, geometry = scene.graph[node]
        mesh = scene.geometry[geometry].copy()
        mesh.apply_transform(transform)
        colour = getattr(getattr(mesh.visual, "material", None), "baseColorFactor", None)
        if colour is None or np.mean(np.array(colour)[:3]) >= 90:
            parts.append(trimesh.Trimesh(mesh.vertices, mesh.faces, process=False))
    mesh = trimesh.util.concatenate(parts)
    mesh.merge_vertices()
    mesh.export(ASSETS / f"{name}_light.stl")
    print(name, len(mesh.faces), "faces")
