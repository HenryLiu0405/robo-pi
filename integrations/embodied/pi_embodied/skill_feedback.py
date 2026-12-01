"""Frame comparisons using only public observations and executed skill receipts."""

import math
import re

from .robot import SKILL_EGO_PROPRIO, skill_readings


TURN_DEGREES = 90
INTERACTION = re.compile(r"^(sit|stand up|pick|place|grasp|release|interact|open|close|push|pull|press)\b")
TRANSLATION = re.compile(r"^(walk forward|step back|side step|climb up|walk down)\b")
SIT = re.compile(r"^sit\b")
METRES = re.compile(r"\bm\b|\bmet(?:er|re)s?\b")


def ego_images(observation):
    return [image for image in observation["images"] if image["camera"] == "ego"][-1:]


def body_changes(earlier, current):
    return reading_changes(skill_readings(earlier), skill_readings(current))


def reading_changes(before, after):
    changes = {}
    for name in SKILL_EGO_PROPRIO:
        start, end = before.get(name), after.get(name)
        delta = end - start if type(start) in (int, float) and type(end) in (int, float) else None
        change = {"previous": start, "current": end}
        if name == "pelvis_rise_m":
            change["delta_cm"] = round(100 * delta, 2) if delta is not None else None
        else:
            change["delta"] = delta
        changes[name] = change
    return changes


def evidence(row):
    return {"observation": row["id"], "control_steps": row["meta"].get("control_steps"),
            "captured_at": row["captured_at"], "feedback": skill_readings(row)}


def view(row):
    resource = row["resources"]["image/ego"]
    return {**evidence(row), "image": {"path": resource["path"], "resource": resource["id"]}}


def named_skills(declared, rows):
    for index, row in enumerate(rows):
        if not isinstance(row, (list, tuple)) or len(row) != 2:
            continue
        ident, value = row
        if (type(ident) not in (int, float) or not math.isfinite(ident) or int(ident) != ident
                or type(value) not in (int, float) or not math.isfinite(value)):
            continue
        if isinstance(label := declared.get(str(int(ident))), str):
            name, _, description = label.lower().partition(";")
            yield index, name, description, value


def motion(name, description):
    if name.startswith("turn") and "degree" in description:
        return "turn", "deg"
    if TRANSLATION.match(name):
        return "translation", "m" if METRES.search(description) else None
    return ("interaction" if INTERACTION.match(name) else "other"), None


def skills(observation):
    execution = observation.get("executed_skill") or {}
    declared = observation["spec"]["action_types"]["skill"].get("actions") or {}
    for _, name, description, value in named_skills(declared, execution.get("rows") or ()):
        kind, unit = motion(name, description)
        yield name, kind, value, unit


def request_start(previous, current, protocol, executed_count):
    meta = current["meta"]
    end, chunk = meta.get("control_steps"), meta.get("control_steps_chunk")
    if chunk is None and "one control step" in str(protocol.get("units", "")).lower():
        chunk = executed_count
    start = (end - chunk if type(end) is int and type(chunk) is int and 0 <= chunk <= end
             and (executed_count is None or chunk == executed_count) else None)
    sample = current.get("skill_initial_feedback") or {}
    if start is not None and sample.get("control_steps") == start and isinstance(sample.get("feedback"), dict):
        return {"observation": current["id"], "source": "request_start_feedback", "control_steps": start,
                "expected_control_steps": start, "gap_steps": 0, "immediate": True}, sample["feedback"]

    previous_step = previous["meta"].get("control_steps")
    gap = (start - previous_step if start is not None and type(previous_step) is int and 0 <= previous_step <= start
           and previous["episode"] == current["episode"] else None)
    before = {"observation": previous["id"], "source": "previous_observation", "control_steps": previous_step,
              "expected_control_steps": start, "gap_steps": gap, "immediate": gap == 0}
    return before, skill_readings(previous) if gap == 0 else {}


def sit_attempts(observations):
    """Describe saved movement and one set of body readings per Sit-containing request."""
    movement = []
    attempts = []
    for previous, current in zip(observations, observations[1:]):
        execution = current.get("executed_skill") or {}
        submitted = current.get("submitted_skill_rows")
        if not execution and submitted is None:
            continue
        protocol = current["spec"]["action_types"]["skill"]
        declared = protocol.get("actions") or {}
        meta = current["meta"]
        clipped = execution.get("clipped") or meta.get("clipped") or meta.get("n_clipped")
        count = execution.get("count")
        confirmed = execution.get("rows")
        if clipped or not isinstance(confirmed, list) or type(count) is not int or count != len(confirmed):
            confirmed = None
        receipt = {"request_id": current["request_id"], "observation": current["id"],
                   "control_steps": meta.get("control_steps")}
        for index, name, description, value in named_skills(declared, confirmed or []):
            kind, unit = motion(name, description)
            if kind in {"turn", "translation"}:
                movement.append({**receipt, "row_index": index, "skill": name, "kind": kind,
                                 "command_value": value, "unit": unit})

        scope = "complete_request"
        if submitted is None:
            submitted = execution.get("submitted_rows_before_clipping") if clipped else confirmed
            scope = "submitted_prefix_before_clipping" if clipped else "executed_prefix"
        sits = []
        for index, name, description, value in named_skills(declared, submitted or []):
            if not SIT.match(name):
                continue
            executed = None
            if confirmed is not None:
                if index >= len(confirmed):
                    executed = False
                elif submitted[index] == confirmed[index]:
                    executed = True
            sits.append({"row_index": index, "skill": name, "command_value": value,
                         "requested_height_m": value if METRES.search(description) else None, "executed": executed})
        if not sits:
            continue

        attribution = "unavailable"
        if any(sit["executed"] for sit in sits):
            attribution = "single_sit" if count == 1 else "request_aggregate"
        before, readings = request_start(previous, current, protocol, count if confirmed is not None else None)
        attempt = {**receipt, "sits": sits, "submitted_rows_scope": scope, "reported_executed_rows": count,
                   "execution_attribution": attribution, "before": before,
                   "body_changes": reading_changes(readings, skill_readings(current))}
        if resource := current["resources"].get("image/ego"):
            attempt["ego"] = {"path": resource["path"], "resource": resource["id"]}
        attempts.append(attempt)
    return {"movement": movement, "attempts": attempts}


def interval_actions(interval, *, include_motion=False):
    actions = []
    for row in interval:
        if "executed_skill" not in row:
            continue
        action = {**evidence(row), "request_id": row["request_id"], "executed_skill": row["executed_skill"]}
        if include_motion:
            action["motion"] = [
                {"skill": name, "kind": kind, "command_value": value, "unit": unit}
                for name, kind, value, unit in skills(row) if kind in {"translation", "turn"}
            ]
            if row["executed_skill"].get("rows") is None:
                action["motion"] = None
        actions.append(action)
    return actions


def reference_for(observations):
    """Select the pre-turn or pre-interaction boundary for the last observation."""
    end = len(observations) - 1
    angle = 0
    turn_start = None
    last_interaction = None
    pending_turn = None
    last_turn = None
    reference = None
    for index, observation in enumerate(observations):
        execution = observation.get("executed_skill")
        if execution and execution.get("rows") is None:
            angle = 0
            turn_start = None
        for name, kind, value, _ in skills(observation):
            if kind == "turn":
                if turn_start is None:
                    turn_start = index
                had_large_turn = abs(angle) >= TURN_DEGREES
                angle += value
                if not had_large_turn and abs(angle) >= TURN_DEGREES:
                    pending_turn = last_turn = turn_start
                    if index == end:
                        reference = ("large_turn", turn_start)
                continue
            angle = 0
            turn_start = None
            if kind != "interaction":
                continue
            if index == end and pending_turn is not None:
                reference = ("first_interaction_after_turn", pending_turn)
            elif index == end and last_interaction and last_interaction[0] == name and reference is None:
                reference = ("repeated_interaction", last_turn if last_turn is not None else last_interaction[1])
            pending_turn = None
            last_interaction = name, index
    return reference


def compare_ego(observations, labels, roles):
    if (reference := reference_for(observations)) is None:
        return None, []
    reason, before = reference
    earlier_frames = [(i, row) for i, row in enumerate(observations[:-1]) if ego_images(row)]
    for role in ("target", None):
        marked = [(i, label) for i, row in earlier_frames for label, ident in labels.items()
                  if row["id"] == ident and roles.get(label) == role]
        if marked:
            start, label = max(marked)
            break
    else:
        prior = [i for i, _ in earlier_frames if i < before]
        if not prior:
            return None, []
        start, label = prior[-1], None
    earlier, current = observations[start], observations[-1]
    comparison = {
        "trigger": reason, "reference": view(earlier), "current": view(current),
        "body_change": body_changes(earlier, current),
        "actions": interval_actions(observations[start + 1:], include_motion=True),
    }
    if label:
        comparison["reference_label"] = label
    return comparison, [*ego_images(earlier), *ego_images(current)]
