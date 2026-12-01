"""Construct native action rows from declared layouts and public feedback."""

from collections.abc import Mapping, Set
from numbers import Real

import numpy as np


def action_layout(action):
    layout = action.get("layout")
    if (not isinstance(layout, list) or not layout or action.get("dim", len(layout)) != len(layout)
            or not all(isinstance(name, str) and name for name in layout) or len(set(layout)) != len(layout)):
        raise ValueError("The public action spec needs one unique name per channel")
    return layout


def incremental_channels(action):
    """Return declared channels whose zero value holds still."""
    return [name for name, kind in zip(action.get("layout") or [], action.get("kinds") or [])
            if kind in ("delta", "velocity")]


def measured_ee_residual(spec, rows, meta, *, observation, status):
    """Compare the final public EE target to the same receipt's measured TCP."""
    action = (spec.get("action_types") or {}).get("ee_pose", {})
    motion_frame = action.get("frame")
    group = (spec.get("proprio_groups") or {}).get("tcp_pose", ())
    if (not isinstance(motion_frame, str) or "world" not in motion_frame.casefold().split()
            or not isinstance(group, (tuple, list)) or len(group) < 3 or not isinstance(group[2], str)
            or "world frame" not in group[2].casefold()):
        return {"status": "unknown", "reason": "missing_shared_tcp_frame"}
    plan = meta.get("plan")
    last_row = plan[-1].get("row") if isinstance(plan, list) and plan and isinstance(plan[-1], dict) else None
    index = len(rows) - 1
    if (status not in {"completed", "partial"} or index < 0
            or (len(rows) != 1 or status == "partial") and (type(last_row) is not int or last_row != index)):
        return {"status": "unknown", "reason": "missing_terminal_ee_target"}

    target = dict(zip(action_layout(action), rows[index]))
    proprio = meta.get("proprio") or {}
    layout = spec.get("proprio_layout") or []
    start, size = group[:2]
    if (type(start) is not int or type(size) is not int or not 0 <= start < start + size <= len(layout)
            or (proprio.get("layout") and proprio["layout"] != layout)):
        return {"status": "unknown", "reason": "missing_public_tcp_reading"}
    measured = {name: reading for name, reading in zip(layout[start:start + size], (proprio.get("now") or [])[start:start + size])}
    names = {field.removesuffix("_x") for field in target if field.endswith("_x")}
    if "x" in target:
        names.add("")
    arms = {}
    for name in sorted(names):
        prefix = f"{name}_" if name else ""
        goal = np.array([target.get(f"{prefix}{axis}") for axis in "xyz"], dtype=float)
        tcp = np.array([measured.get(f"{prefix}tcp_{axis}") for axis in "xyz"], dtype=float)
        if not np.isfinite(goal).all() or not np.isfinite(tcp).all():
            continue
        delta = goal - tcp
        arms[name or "tcp"] = {"target_m": goal.tolist(), "measured_m": tcp.tolist(),
                               "target_minus_measured_m": delta.tolist(), "norm_m": float(np.linalg.norm(delta))}
    if not arms:
        return {"status": "unknown", "reason": "missing_public_tcp_reading"}
    return {"status": "measured", "source": "public_ee_pose_target_and_tcp_feedback", "observation": observation,
            "frame": "world", "row": index, "arms": arms}


def supports_recorded_control(spec):
    """A named joint target and measured feedback support recorded feedback loops."""
    action = (spec.get("action_types") or {}).get("joint_position")
    proprio = spec.get("proprio_layout")
    if not isinstance(action, dict) or not isinstance(proprio, list) or not proprio:
        return False
    try:
        action_layout(action)
    except ValueError:
        return False
    return True


def _step_smooth_layout(spec, channels):
    actions = spec.get("action_types") if isinstance(spec, Mapping) else None
    action = actions.get("joint_position") if isinstance(actions, Mapping) else None
    feedback = spec.get("proprio_layout") if isinstance(spec, Mapping) else None
    if not isinstance(action, dict) or not isinstance(feedback, list) or not feedback:
        raise ValueError("step_smooth needs a declared joint_position and proprioception layout")
    layout = action_layout(action)
    if channels is None:
        names = layout
    else:
        if isinstance(channels, (str, bytes, Mapping, Set)):
            raise ValueError("channels must be an ordered sequence of joint names")
        try:
            names = tuple(channels)
        except TypeError as error:
            raise ValueError("channels must be an ordered sequence of joint names") from error
        if not names or not all(isinstance(name, str) for name in names) or len(set(names)) != len(names):
            raise ValueError("channels must contain unique joint names")
    actuator_indices = {name: index for index, name in enumerate(layout)}
    if not all(isinstance(name, str) for name in feedback) or len(set(feedback)) != len(feedback):
        raise ValueError("The public proprioception layout must declare unique names")
    position_indices = {name: index for index, name in enumerate(feedback)}
    slots, measured = [], []
    for name in names:
        if name not in actuator_indices:
            raise ValueError(f"Unknown joint_position channel {name!r}")
        position = f"{name}_pos"
        if position not in position_indices:
            raise ValueError(f"No measured position declared for joint_position channel {name!r}")
        slots.append(actuator_indices[name])
        measured.append(position_indices[position])
    ranges = action.get("range_rad")
    if not isinstance(ranges, (list, tuple)) or len(ranges) != len(layout):
        raise ValueError("range_rad must declare one pair of limits per joint_position channel")
    try:
        limits = np.asarray([ranges[index] for index in slots], dtype=float)
    except (TypeError, ValueError, OverflowError) as error:
        raise ValueError("Selected channels need finite, increasing range_rad limits") from error
    if limits.shape != (len(names), 2) or not np.isfinite(limits).all():
        raise ValueError("Selected channels need finite, increasing range_rad limits")
    low, high = limits.T
    with np.errstate(over="ignore"):
        span = high - low
    if not np.isfinite(span).all() or (span <= 0).any():
        raise ValueError("Selected channels need finite, increasing range_rad limits")
    return names, measured, low, high, span


def supports_step_smooth(spec, channels=None):
    """Check that the spec declares measured positions and ranges for these channels."""
    try:
        _step_smooth_layout(spec, channels)
    except ValueError:
        return False
    return True


def step_smooth(spec, meta, target_rad, *, fraction, channels=None):
    """Interpolate from the latest receipt's measured pose and return a normalized row.

    Vector targets follow the specified channel order or the full action layout.
    Omitted dictionary targets hold their measured angle. Angles are clipped to
    range_rad before interpolation. Call again with the next receipt for each step.
    """
    if not isinstance(fraction, Real) or isinstance(fraction, bool) or not 0 <= fraction <= 1:
        raise ValueError("fraction must be a finite number in [0, 1]")
    fraction = float(fraction)
    names, measured, low, high, span = _step_smooth_layout(spec, channels)
    sample = meta.get("proprio") if isinstance(meta, Mapping) else None
    now = sample.get("now") if isinstance(sample, Mapping) else None
    if (not isinstance(now, (list, tuple, np.ndarray)) or (isinstance(now, np.ndarray) and now.ndim != 1)
            or len(now) != len(spec["proprio_layout"])):
        raise ValueError("Pass the latest result.meta with a position sample in the public proprioception layout")
    if sample.get("layout") is not None and sample["layout"] != spec["proprio_layout"]:
        raise ValueError("Measured position layout differs from the public proprioception layout")
    try:
        current = np.asarray([now[index] for index in measured], dtype=float)
    except (TypeError, ValueError, OverflowError) as error:
        raise ValueError("Every selected channel needs a finite measured joint position") from error
    if current.shape != (len(names),) or not np.isfinite(current).all():
        raise ValueError("Every selected channel needs a finite measured joint position")
    if isinstance(target_rad, Mapping):
        for name in target_rad:
            if name not in names:
                raise ValueError(f"Target channel {name!r} was not selected")
        target_rad = [target_rad.get(name, value) for name, value in zip(names, current)]
    try:
        goal = np.asarray(target_rad, dtype=float)
    except (TypeError, ValueError, OverflowError) as error:
        raise ValueError("Provide one finite radian target per selected channel") from error
    if goal.shape == (1, len(names)):
        goal = goal[0]
    if goal.shape != (len(names),) or not np.isfinite(goal).all():
        raise ValueError("Provide one finite radian target per selected channel")
    start = (np.clip(current, low, high) - low) / span
    end = (np.clip(goal, low, high) - low) / span
    return 2 * ((1 - fraction) * start + fraction * end) - 1


def compose_action(action, observation, reference, *policies):
    """Build one row in the declared order without reading or advancing the environment.

    Each (channels, update) pair owns an ordered list of names. Its update reads
    the shared observation and returns one value per owned channel. Keep the
    observation read-only and pass any evolving policy state in via the caller.
    """
    layout = action_layout(action)
    indices = {name: index for index, name in enumerate(layout)}
    row = np.asarray(reference, dtype=float).copy()
    if row.shape != (len(layout),) or not np.isfinite(row).all():
        raise ValueError("Provide one finite reference row in the public action order")

    used, updates = set(), []
    for channels, update in policies:
        if isinstance(channels, (str, bytes)):
            raise ValueError("Provide a sequence of owned action channel names")
        owned = []
        for name in channels:
            if name not in indices:
                raise ValueError(f"Unknown action channel {name!r}")
            if name in used:
                raise ValueError(f"Action channel {name!r} has multiple owners")
            used.add(name)
            owned.append(indices[name])
        if not owned or not callable(update):
            raise ValueError("Each policy needs owned action channels and a callable update")
        updates.append((owned, update))

    for owned, update in updates:
        values = np.asarray(update(observation), dtype=float)
        if values.shape != (len(owned),) or not np.isfinite(values).all():
            raise ValueError("Each policy must return one finite value per owned channel")
        row[owned] = values
    return row
