"""Decode HumanoidBench proprioception from a public spec and receipt."""

from math import atan2, hypot, isfinite

import numpy as np

from .robot import proprio_values


def decode_humanoidbench(spec, meta, joint_position_target=None):
    """Read joints and IMU directly from an existing RCB result.meta.

    Supply a native joint_position row only when it corresponds to the
    measured instant. The decoder makes no simulator or tool requests.
    """
    layout, values = proprio_values({"spec": spec, "meta": meta})
    measured = dict(zip(layout, values))
    names = (spec.get("proprio") or {}).get("joints") or dict.fromkeys(
        column[:-4] for column in layout if column.endswith(("_pos", "_vel"))
    )
    joints = {name: {"position_rad": measured.get(f"{name}_pos"),
                     "velocity_rad_s": measured.get(f"{name}_vel")} for name in names}
    gyro = [measured.get(f"imu_gyro_{axis}") for axis in "xyz"]
    gravity = [measured.get(f"imu_gravity_{axis}") for axis in "xyz"]
    tilt = None
    if all(value is not None and isfinite(value) for value in gravity) and any(gravity):
        x, y, z = gravity
        tilt = atan2(hypot(x, y), -z)
    if joint_position_target is not None:
        action = spec.get("action_types", {}).get("joint_position", {})
        actuators = action.get("layout") or []
        row = np.asarray(joint_position_target, dtype=float)
        if row.shape == (1, len(actuators)):
            row = row[0]
        if not actuators or row.shape != (len(actuators),) or not np.isfinite(row).all():
            raise ValueError("joint_position_target must be one finite row in the declared actuator order")
        targets_rad = {}
        for actuator, value, limits in zip(actuators, np.clip(row, -1, 1), action.get("range_rad") or []):
            if limits is not None and len(limits) == 2 and all(v is not None and isfinite(v) for v in limits):
                low, high = limits
                targets_rad[actuator] = low + (value + 1) * (high - low) / 2
        for name, feedback in joints.items():
            angle, position = targets_rad.get(name), feedback["position_rad"]
            feedback["target_rad"] = angle
            feedback["target_minus_position_rad"] = angle - position if angle is not None and position is not None else None
    return {"joints": joints, "imu": {"frame": (spec.get("imu") or {}).get("frame"),
                                      "gyro_rad_s": gyro, "gravity": gravity, "tilt_rad": tilt}}
