"""Run a controller's action calculation on saved observations."""

from copy import deepcopy
import json
from pathlib import Path

import numpy as np

from .actions import action_layout


def load_observations(path):
    """Read the JSONL values originally passed to policy, in file order."""
    with Path(path).open(encoding="utf-8") as source:
        return [json.loads(line) for line in source if line.strip()]


def replay(policy, observations, initial_state, params):
    """Evaluate policy(obs, state, params) -> (action rows, next state).

    Policy owns its explicit state. Use the online entry point to collect
    observations and submit actions. This function takes recorded values only.
    """
    if isinstance(observations, (str, Path)):
        observations = load_observations(observations)
    state, params = deepcopy((initial_state, params))
    actions = []
    for index, observation in enumerate(observations):
        action, state = policy(deepcopy(observation), state, params)
        rows = np.atleast_2d(np.asarray(action, dtype=float))
        if rows.ndim != 2 or not rows.size or not np.isfinite(rows).all():
            raise ValueError(f"Expected finite action rows at observation {index}")
        actions.append(rows.copy())
    return actions


def compare_actions(before, after, *, layout=None, bounds=None, atol=1e-8):
    """Compare corresponding plans from replay, with optional actuator clipping."""
    if not before or len(before) != len(after):
        raise ValueError("Compare action traces over the same nonempty observation segment")
    if not np.isfinite(atol) or atol < 0:
        raise ValueError("Action comparison tolerance must be finite and nonnegative")
    width = before[0].shape[1]
    names = tuple(str(index) for index in range(width)) if layout is None else tuple(layout)
    if len(names) != width or len(set(names)) != width:
        raise ValueError("Provide one unique name per action channel")
    left, right = [], []
    length_changes = 0
    for old, new in zip(before, after):
        if old.shape[1] != width or new.shape[1] != width:
            raise ValueError("Action channel counts differ between plans")
        length_changes += int(len(old) != len(new))
        common = min(len(old), len(new))
        left.append(old[:common])
        right.append(new[:common])

    old, new = np.concatenate(left), np.concatenate(right)
    delta = np.abs(new - old)
    columns = {"max_abs_delta": delta.max(axis=0), "changed_rows": (delta > atol).sum(axis=0)}
    if bounds is not None:
        lower, upper = [np.broadcast_to(value, (width,)) for value in bounds]
        if not (np.isfinite(lower).all() and np.isfinite(upper).all()) or (lower > upper).any():
            raise ValueError("Use finite actuator bounds in channel order")
        applied_delta = np.abs(np.clip(new, lower, upper) - np.clip(old, lower, upper))
        columns["clipped_max_abs_delta"] = applied_delta.max(axis=0)
        columns["clipped_changed_rows"] = (applied_delta > atol).sum(axis=0)
    return {
        "observations_compared": len(before),
        "rows_compared": len(old),
        "plan_length_changes": length_changes,
        "channels": {
            name: {field: values[index].item() for field, values in columns.items()}
            for index, name in enumerate(names)
        },
    }


def compare_recorded_actions(record, old_policy, new_policy, *, params=None, action_type="joint_position", atol=1e-8):
    """Compare two policies on the prior run's exact inputs, without an environment connection.

    Import the previous policy from its archived files. Pass a candidate JSON
    parameter path (or a decoded value), or reuse the archived settings.
    """
    if isinstance(record, (str, Path)):
        record = json.loads(Path(record).read_bytes())
    archive = record.get("replay", {})
    if not all(archive.get(name) for name in ("observations", "initial_state", "spec")):
        raise ValueError("The run needs archived policy observations, initial_state.json and spec.json")
    observations = load_observations(archive["observations"])
    initial = json.loads(Path(archive["initial_state"]).read_bytes())
    spec = json.loads(Path(archive["spec"]).read_bytes())
    original = record["files"].get("params")
    old_params = json.loads(Path(original["path"]).read_bytes()) if original else {}
    if isinstance(params, (str, Path)):
        params = json.loads(Path(params).read_bytes())
    action = spec["action_types"][action_type]
    layout = action_layout(action)
    bounds = (action["lower"], action["upper"]) if all(action.get(key) is not None
                                                     for key in ("lower", "upper")) else None
    old = replay(old_policy, observations, initial, old_params)
    new = replay(new_policy, observations, initial, old_params if params is None else params)
    return compare_actions(old, new, layout=layout, bounds=bounds, atol=atol)
