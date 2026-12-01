"""Four small inference adapters. Each handler returns data to the calling Python cell."""

import numpy as np

from pi_embodied.registry import Tool
from pi_embodied.schemas import TEXT, array, obj


XYZ = {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3}
XY = {**XYZ, "minItems": 2, "maxItems": 2}
RGB = array(array({"type": "array", "items": {"type": "integer", "minimum": 0, "maximum": 255},
                   "minItems": 3, "maxItems": 3}))


def vla(ctx, args):
    rgb = np.asarray(args["rgb"])
    if rgb.ndim != 3 or not rgb.size:
        raise ValueError("Supply a nonempty RGB image")
    # Approach the brightest image column or move away, depending on the instruction.
    column = int(np.argmax(rgb.mean(axis=(0, 2))))
    offset = 2 * column / max(1, rgb.shape[1] - 1) - 1
    direction = -1 if "away" in args["instruction"].lower() else 1
    return {"action_type": "ee_delta", "actions": [[direction * offset, 0, 0, 0]]}


def wam(ctx, args):
    state = np.asarray(args["position"])
    goal = np.asarray(args["goal"])
    return {"predictions": [{"position": (state + 0.01 * np.asarray(delta)).tolist(),
                             "score": -float(np.linalg.norm(state + 0.01 * np.asarray(delta) - goal))}
                            for delta in args["candidates"]]}


def vln(ctx, args):
    position, waypoint = np.asarray(args["position"]), np.asarray(args["waypoint"])
    delta = waypoint - position
    distance = float(np.linalg.norm(delta))
    return {"waypoint": waypoint.tolist(), "stop": distance <= 0.05,
            "velocity_xy": (delta / max(1.0, distance)).tolist() if distance > 0.05 else [0, 0]}


def policy(ctx, args):
    # A deterministic stand-in for policy inference on a measured 3-D position and a target.
    delta = np.clip((np.asarray(args["goal"]) - args["position"]) * 8, -1, 1)
    return {"action_type": "ee_delta", "actions": [[*delta, 0.0]]}


def register(add):
    add(Tool("demo_vla", "Propose a camera-relative step from RGB and an instruction.",
             obj({"rgb": RGB, "instruction": TEXT}, "rgb", "instruction"), vla))
    add(Tool("demo_wam", "Predict the next position and score each candidate delta.",
             obj({"position": XYZ, "goal": XYZ, "candidates": array(XYZ)}, "position", "goal", "candidates"), wam))
    add(Tool("demo_vln", "Return a waypoint, planar velocity and a stop decision.",
             obj({"position": XY, "waypoint": XY}, "position", "waypoint"), vln))
    add(Tool("demo_rl", "Propose one normalized ee_delta row from measured position and goal.",
             obj({"position": XYZ, "goal": XYZ}, "position", "goal"), policy))
