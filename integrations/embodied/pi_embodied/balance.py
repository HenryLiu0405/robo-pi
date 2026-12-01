"""Local feedback control for a HumanoidBench stance with both feet planted."""

from collections.abc import Mapping
from itertools import product

import numpy as np
from scipy.spatial.transform import Rotation

from .actions import step_smooth, supports_step_smooth
from .geometry import finite_array
from .proprioception import decode_humanoidbench


BALANCE_CHANNELS = tuple(f"{side}_{joint}" for side in ("left", "right")
                         for joint in ("hip_yaw", "hip_roll", "hip_pitch", "knee", "ankle"))
FOOT_LINKS = ("left_ankle_link", "right_ankle_link")
IMU_COLUMNS = {f"imu_{kind}_{axis}" for kind in ("gravity", "gyro") for axis in "xyz"}


def _support_geometry(spec):
    imu = spec.get("imu") or {}
    if (spec.get("simulator") != "humanoidbench" or not isinstance(imu, Mapping)
            or imu.get("frame") != "pelvis: x forward, y left, z up"
            or not supports_step_smooth(spec, BALANCE_CHANNELS)
            or not IMU_COLUMNS.issubset(spec.get("proprio_layout") or ())):
        raise ValueError("balance_hold needs measured leg positions and a pelvis-frame IMU")
    proprio, links = spec.get("proprio") or {}, spec.get("links") or {}
    if not isinstance(proprio, Mapping) or not isinstance(links, Mapping):
        raise ValueError("balance_hold needs declared joint and link geometry")
    joints, names, parents = proprio.get("joints"), links.get("names"), links.get("parent")
    if (not isinstance(joints, list) or not all(isinstance(joint, str) for joint in joints)
            or not set(BALANCE_CHANNELS).issubset(joints)
            or not isinstance(names, list) or not all(isinstance(name, str) for name in names)
            or not isinstance(parents, list) or len(names) != len(parents) or len(set(names)) != len(names)
            or any(parent is not None and parent not in names[:index] for index, parent in enumerate(parents))):
        raise ValueError("balance_hold needs declared joint geometry and parent-ordered links")
    axes = finite_array(proprio.get("axis"), (len(joints), 3), "Joint axes")
    anchors = finite_array(proprio.get("position_m"), axes.shape, "Joint anchors")
    centres = finite_array(links.get("com_m"), (len(names), 3), "Link centres of mass")
    masses = finite_array(links.get("mass_kg"), (len(names),), "Link masses")
    if (masses < 0).any() or masses.sum() <= 0:
        raise ValueError("Link masses must be nonnegative with positive total mass")

    positions = set(spec["proprio_layout"])
    # Transform named body joints. Unmapped distal hand links follow their closest mapped parent.
    joint_links = {f"{name}_link": i for i, name in enumerate(joints) if f"{name}_pos" in positions}
    for side in ("left", "right"):
        wrist = f"{side}_wrist_yaw"
        if wrist in joints and f"{wrist}_pos" in positions and f"{wrist}_link" not in names:
            joint_links[f"{side}_hand"] = joints.index(wrist)
    indices = [joint_links.get(name) for name in names]
    if (not all(f"{name}_link" in names for name in BALANCE_CHANNELS)
            or any(np.linalg.norm(axes[i]) < 1e-8 for i in indices if i is not None)):
        raise ValueError("balance_hold needs a rotation axis and link for each leg joint")

    feet = {}
    for foot in FOOT_LINKS:
        box = (links.get("feet") or {}).get(foot)
        low, high = finite_array(box, (2, 3), f"{foot} bounds")
        if foot not in names or (high <= low).any():
            raise ValueError("balance_hold needs two nonempty foot boxes")
        feet[foot] = np.array(list(product((low[0], high[0]), (low[1], high[1]), (low[2],))))
    return joints, names, parents, axes, anchors, centres, masses, indices, feet


def supports_balance_hold(spec):
    """Check for the public HumanoidBench geometry and feedback used by the helper."""
    try:
        _support_geometry(spec)
    except (TypeError, ValueError):
        return False
    return True


def balance_hold(spec, reference_rad, *, position_gain=1.0, damping_s=0.08,
                 max_correction_rad=0.18, max_sole_gap_m=0.06):
    """Return a compose_action policy for BALANCE_CHANNELS.

    Start from a planted stance. Pass the nominal angles of all leg channels
    in radians. The returned update uses only the newest result.meta and
    estimates mass and sole geometry from public data. A small estimated
    height gap is a consistency check for the caller's double-support
    assumption. It does not measure contact.
    """
    joints, names, parents, axes, anchors, centres, masses, indices, feet = _support_geometry(spec)
    if not isinstance(reference_rad, Mapping) or set(reference_rad) != set(BALANCE_CHANNELS):
        raise ValueError("Provide a nominal radian target for every balance channel")
    reference = finite_array([reference_rad[name] for name in BALANCE_CHANNELS],
                             (len(BALANCE_CHANNELS),), "Nominal stance")
    settings = finite_array([position_gain, damping_s, max_correction_rad, max_sole_gap_m], (4,), "Balance settings")
    position_gain, damping_s, max_correction_rad, max_sole_gap_m = settings
    if (settings < 0).any() or max_sole_gap_m == 0:
        raise ValueError("Use nonnegative gains and correction limit and a positive sole-height tolerance")

    movable = [i for i in indices if i is not None]
    joint_axes = axes[movable] / np.linalg.norm(axes[movable], axis=1, keepdims=True)
    pitch_columns = [BALANCE_CHANNELS.index(f"{side}_ankle") for side in ("left", "right")]
    roll_columns = [BALANCE_CHANNELS.index(f"{side}_hip_roll") for side in ("left", "right")]
    pitch_sign = np.sign([axes[joints.index(BALANCE_CHANNELS[column]), 1] for column in pitch_columns])
    roll_sign = np.sign([axes[joints.index(BALANCE_CHANNELS[column]), 0] for column in roll_columns])
    if 0 in pitch_sign or 0 in roll_sign:
        raise ValueError("Expected ankle pitch and hip roll axes in the declared pelvis frame")
    identity = (np.eye(3), np.zeros(3))

    def update(meta):
        reading = decode_humanoidbench(spec, meta)
        gravity = finite_array(reading["imu"]["gravity"], (3,), "Measured gravity")
        gyro = finite_array(reading["imu"]["gyro_rad_s"], (3,), "Measured gyro")
        if gravity[2] >= -1e-6:
            raise ValueError("balance_hold requires an upright pelvis")
        up = -gravity / np.linalg.norm(gravity)
        lateral = np.cross(up, [1, 0, 0])
        lateral /= np.linalg.norm(lateral)
        level = np.stack((np.cross(lateral, up), lateral, up))

        angles = finite_array([reading["joints"][joints[i]]["position_rad"] for i in movable],
                              (len(movable),), "Measured joint positions")
        rotations = iter(Rotation.from_rotvec(joint_axes * angles[:, None]).as_matrix())
        transforms, body = {}, []
        for name, parent, i, centre in zip(names, parents, indices, centres):
            rotation, offset = transforms.get(parent, identity)
            if i is not None:
                relative = next(rotations)
                offset = offset + rotation @ (anchors[i] - relative @ anchors[i])
                rotation = rotation @ relative
            transforms[name] = (rotation, offset)
            body.append(rotation @ centre + offset)
        soles = np.asarray([(points @ transforms[foot][0].T + transforms[foot][1]) @ level.T
                            for foot, points in feet.items()])
        heights = soles[:, :, 2].min(axis=1)
        if abs(heights[0] - heights[1]) > max_sole_gap_m:
            raise ValueError("Estimated sole heights differ too much for double support")
        com = level @ np.average(body, axis=0, weights=masses)
        offset = com[:2] - soles[:, :, :2].mean(axis=(0, 1))
        height = com[2] - heights.mean()
        if height <= 0:
            raise ValueError("Estimated centre of mass must be above the support plane")
        gx, gy, _ = level @ gyro
        pitch, roll = position_gain * offset / height
        target = reference.copy()
        target[pitch_columns] += pitch_sign * np.clip(pitch + damping_s * gy, -max_correction_rad, max_correction_rad)
        target[roll_columns] += roll_sign * np.clip(-roll + damping_s * gx, -max_correction_rad, max_correction_rad)
        return step_smooth(spec, meta, target, fraction=1, channels=BALANCE_CHANNELS)

    return update
