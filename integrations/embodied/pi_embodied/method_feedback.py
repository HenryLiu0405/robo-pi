"""Measurements shared by the REPL methods. All inputs are bound to a public response."""

import re

import numpy as np


def unique_patch(tools, result, camera, band, min_pixels=1):
    if not result.observation_id:
        return None
    reply = tools.fit_geometry(kind="components", observation=result, camera=camera,
                               rgb_min=band[0], rgb_max=band[1], min_pixels=min_pixels)
    regions = reply["value"].get("components", [])
    return regions[0] if len(regions) == 1 else None


def surface_centres(tools, result, camera, bands, min_pixels=3):
    """World-metre centres of all unambiguous, depth-supported patches in this capture."""
    if result.status != "completed" or not result.observation_id or not len(bands):
        return None
    points = []
    for band in bands:
        patch = unique_patch(tools, result, camera, band, min_pixels)
        if (not patch or patch.get("frame") != "world" or patch.get("units") != "m"
                or patch.get("valid_depth_pixels", 0) < max(min_pixels, 0.75 * patch["count"])):
            return None
        points.append(patch["centre"])
    return np.asarray(points)


def lift_evidence(tools, before, after, camera, bands, tcp_fields, up, min_rise_m, min_pixels=3):
    """Compare two executed, same-episode captures, using world-metre TCP fields and a unit up vector."""
    basis = {"before": before.observation_id, "after": after.observation_id}
    if (not all(basis.values()) or before.observation_id == after.observation_id or before.after_episode is None
            or before.after_episode != after.after_episode or len(tcp_fields) != 3):
        return {**basis, "status": "unknown", "reason": "need_two_comparable_captures_and_tcp_xyz"}
    samples = []
    for result in (before, after):
        points = surface_centres(tools, result, camera, bands, min_pixels)
        if points is None:
            return {**basis, "status": "unknown", "reason": "missing_unique_world_depth_patch"}
        state = tools.read_proprioception(observation=result)["value"]
        measured = dict(zip(state.get("layout", []), state.get("values", [])))
        tcp = np.asarray([measured.get(name, np.nan) for name in tcp_fields], dtype=float)
        if not np.isfinite(tcp).all():
            return {**basis, "status": "unknown", "reason": "missing_measured_tcp"}
        samples.append((points, tcp))
    (old, hand0), (new, hand1) = samples
    displacement = hand1 - hand0
    rise = float(displacement @ up)
    if rise <= min_rise_m:
        return {**basis, "status": "unknown", "reason": "insufficient_measured_lift", "hand_rise_m": rise}
    return {**basis, "status": "measured", "hand_rise_m": rise,
            "follow_error_m": np.linalg.norm((new - old) - displacement, axis=1).tolist()}


def executed_sample(tools, ticket, cameras, depth=False):
    """The ticket's executed sample or one follow-up sample at its exclusive end step."""
    if ticket.status == "completed":
        return ticket if ticket.observation_id and not ticket.feedback.get("done") else None
    if ticket.status != "scheduled" or ticket.feedback.get("done"):
        return None
    start, end = ticket.feedback.get("start_step"), ticket.feedback.get("plan_end_step")
    if type(start) is not int or type(end) is not int or end <= start or ticket.after_episode is None:
        return None
    seen = ticket
    clock = seen.feedback.get("control_steps")
    if type(clock) is not int or clock < end:
        seen = tools.observe(cameras=cameras, depth=depth)
        clock = seen.feedback.get("control_steps")
        if seen.status != "completed":
            return None
    if (seen.after_episode == ticket.after_episode and seen.observation_id and not seen.feedback.get("done")
            and type(clock) is int and clock >= end):
        return seen
    return None


def marker_points(tools, result, cameras, bands, frame):
    """Measure the same ordered features with calibrated depth or synchronized stereo."""
    if not bands or len(cameras) not in (1, 2):
        return None
    matched = [[unique_patch(tools, result, cam, band) for band in bands] for cam in cameras]
    if any(point is None for view in matched for point in view):
        return None
    if len(cameras) == 1:
        if all(p.get("frame") == frame and p.get("units") == "m" and "centre" in p for p in matched[0]):
            return np.asarray([p["centre"] for p in matched[0]])
        return None
    left, right = [[p["pixel_centre"] for p in view] for view in matched]
    stereo = tools.stereo_triangulate(observation=result, left_camera=cameras[0], right_camera=cameras[1],
                                      left_pixels=left, right_pixels=right)["value"]
    if stereo.get("frame") == frame and stereo.get("valid") == [True] * len(bands):
        return np.asarray(stereo["points"])
    return None


def world_pose_interface(spec):
    actions = spec.get("action_types", {})
    ee = actions.get("ee_pose")
    if isinstance(ee, dict):
        frame = str(ee.get("frame", "")).lower()
        meaning = " ".join(str(ee.get(k, "")).lower() for k in ("frame", "mode", "semantics", "units"))
        if re.search(r"\bworld\b", frame) and not re.search(r"\b(delta|relative|velocity|incremental)\b", meaning):
            return "ee_pose"
    if isinstance(actions.get("joint_position"), dict):
        return "joint_position"
    return None


def world_pose_sender(tools, *, joint_rows_for_pose=None):
    """Bind a metric waypoint example to its actual public action backend.

    On a joint interface the program supplies its verified, motion-free waypoint
    converter. It accepts the waypoint(s) in the program's declared world-pose
    layout and returns complete absolute joint target rows, including grippers.
    """
    interface = world_pose_interface(tools.capabilities()["spec"])
    if interface is None or (interface == "joint_position" and not callable(joint_rows_for_pose)):
        raise ValueError("Need an absolute world ee_pose interface or a verified joint_rows_for_pose converter")

    def send(waypoints, **sensors):
        if interface == "joint_position":
            reply = tools.execute_joint_trajectory(actions=joint_rows_for_pose(waypoints), **sensors)
        else:
            reply = tools.move_end_effector(poses=waypoints, **sensors)
        return tools.bound_result(reply)

    return send
