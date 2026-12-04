"""Native tool behavior layered over one public robot connection."""

from __future__ import annotations

from contextlib import nullcontext
from functools import partial
from itertools import combinations
import json
from string import Template
from threading import RLock
from uuid import uuid4

import numpy as np

from .actions import (
    action_layout, incremental_channels, measured_ee_residual, step_smooth,
    supports_recorded_control, supports_step_smooth,
)
from .balance import supports_balance_hold
from .controller import supports_visual_measurements
from .geometry import (
    Projection, components, fit, matrix_pose, pose_matrix, pose_path, stereo_camera,
    stereo_triangulate, stored_cloud,
)
from .grounding import Grounding, Sam3
from .landmarks import match_landmarks
from .proprioception import decode_humanoidbench
from .registry import Tool, ToolContext, ToolRegistry, official_version
from .resources import clean, encode, export_observation, sha
from .robot import SKILL_EGO_PROPRIO, has_skill_ego_feedback, proprio_values, skill_readings
from .schemas import MATH, MOTION_TOOLS, SENSOR_TOOLS, TOOLS, validate
from .skill_feedback import body_changes, compare_ego, ego_images, evidence, interval_actions, reading_changes, request_start, sit_attempts, view
from .wire import JSON, LostResponse


REALTIME_AT_HINT = (
    'Omit at to schedule from the next control step. In Python use '
    'r.submit("joint_position", row[None], cameras=[]) for immediate feedback.'
)
RUN_EPISODE_COMMAND = (
    """python -c 'from pi_embodied.client import RobotTools; """
    """print(RobotTools().run_episode("gen.py", params="params.json"))'"""
)
REPL_RUN_EPISODE = 'robot.run_episode("gen.py", params="params.json")'
REPL_SKILL_FEEDBACK = (
    'Use robot.submit_actions(action_type="skill", actions=rows, cameras=["ego"], video="none") in the current '
    "cell to see the executed skills, body changes and current ego frame together. Large turns and related "
    'interactions can include a reference view. Use robot.recall_ego(label=label, role="target") to mark one.'
)
REALTIME_SPEC_HINT = (
    f" Once gen.py and params.json are ready, run one recorded Realtime episode in Bash with `{RUN_EPISODE_COMMAND}`. "
    "Use rcb_client.Robot() with the supplied SIM_URL. It returns on script exit or episode end with saved inputs, "
    "executed time and any measured progress, so you can revise the next trial immediately. "
    "Read the archived parameters from PI_EMBODIED_PARAMS in gen.py and save evidence in PI_EMBODIED_RUN_DIR. "
    "Read the feedback example in this tool's realtime_example, also available from "
    '`RobotTools().call("robot_spec")["value"]["realtime_example"]`. '
    "For walking, stabilize the support leg and transfer weight before lifting the other foot. "
    "Then tune the forward and lateral landing targets separately. "
    "Before spending a reset on a change, run realtime_replay_example in a separate Bash call and read the clipped "
    "channel changes. Use compare_to with run_episode once you decide to test the physical effect. "
    "Use pi_embodied.actions.compose_action to update independent groups of named channels on the same feedback."
)
STANDARD_SPEC_HINT = (
    " Keep the closed-loop support policy running when changing the operation policy. "
    "With pi_embodied.actions.compose_action, both read the same feedback and contribute named channels to one "
    "native submit per step. Use rcb_client.Robot() with the supplied SIM_URL. See episode_example in robot_spec. "
    f"Archive and compare native Standard episodes with `{RUN_EPISODE_COMMAND}`. "
    "Before spending another reset, run episode_replay_example separately and read which channels actually changed "
    "after clipping. Use compare_to once you decide to measure the effect on support and operation progress."
)
VISUAL_MEASUREMENT_HINT = (
    " To compare what actually changed, attach measurements from saved RGB frames to each run_id with "
    "RobotTools.record_measurements. See visual_measurement_example in this tool's result. "
    "Keep the object, stage, unit, and measurement method consistent across runs. "
    "Record missing or occluded evidence as null and inspect the comparison before changing the controller again."
)
BALANCE_HOLD_EXAMPLE = '''\
from pi_embodied.actions import compose_action, step_smooth
from pi_embodied.balance import BALANCE_CHANNELS, balance_hold
from pi_embodied.proprioception import decode_humanoidbench
from rcb_client import EpisodeOver

def move_arms(r, reference, arm_targets_rad, steps=40):
    # Begin with both feet planted. reference is one valid native action row.
    # Carry desired finger and other unowned targets in reference.
    spec = r.spec()
    action = spec["action_types"]["joint_position"]
    realtime = (spec.get("timing") or {}).get("realtime", False)
    reply = r.get_obs(cameras=[], video="none")
    joints = decode_humanoidbench(spec, reply.meta)["joints"]
    support = balance_hold(spec, {name: joints[name]["position_rad"] for name in BALANCE_CHANNELS})
    arms = tuple(arm_targets_rad)

    def arm_update(meta):
        return step_smooth(spec, meta, arm_targets_rad, fraction=0.10, channels=arms)

    for _ in range(steps):
        if reply.meta.get("done"):
            break
        step = reply.meta["control_steps"]
        row = compose_action(action, reply.meta, reference, (arms, arm_update), (BALANCE_CHANNELS, support))
        try:
            reply = r.submit("joint_position", row[None], cameras=[], video="none", interpolate="hold")
        except EpisodeOver:
            break
        if realtime and not reply.meta.get("done") and reply.meta["control_steps"] == step:
            # A schedule acknowledgement may still carry the pre-action sample.
            reply = r.get_obs(cameras=[], seconds=spec["control_dt"], video="none")
    return reply
'''
STEP_SMOOTH_HINT = (
    "In gen.py, import step_smooth from pi_embodied.actions. "
    "Pass the latest result.meta, named radian targets, the ordered channels and fraction in [0, 1]. "
    "The helper returns normalized values in that order for compose_action."
)
VISUAL_MEASUREMENT_EXAMPLE = Template("""${imports}# After inspecting the saved frame, use the same labels and method across runs.
result = $robot.record_measurements(run_id, [{
    "object": object_label, "metric": metric_name, "value": measured_value_or_none,
    "unit": unit, "stage": stage, "source": camera_and_method, "image": saved_image,
}], compare_to=previous_run_id)
print(result["comparison"]["measurements"])

# Within a running script, the run_id is available as PI_EMBODIED_RUN_ID.""")
STANDARD_EPISODE_EXAMPLE = '''\
# In the importable policy, compose one native row each control step:
# row = compose_action(spec["action_types"]["joint_position"], obs, reference,
#                      (support_channels, support_update), (operation_channels, operation_update))
# Each update(obs) reads the same latest observation and returns its owned columns, in order.
# Keep the working support update and its state when replacing operation_update.
# Use an explicit reference row for every unowned channel.
import json
import os
from pathlib import Path

from pi_embodied.actions import compose_action
from rcb_client import EpisodeOver

def run_feedback(r, policy, state):
    directory = Path(os.environ["PI_EMBODIED_RUN_DIR"])
    params = json.loads(Path(os.environ["PI_EMBODIED_PARAMS"]).read_text())
    (directory / "initial_state.json").write_text(json.dumps(state))
    # The script chooses whether to reset. Its policy must also be importable without a Robot.
    reply = r.reset(cameras=[]) if params.get("reset", False) else r.get_obs(cameras=[], video="none")
    with (directory / "observations.jsonl").open("w", buffering=1) as recorded:
        while not reply.meta.get("done"):
            obs = reply.meta
            recorded.write(json.dumps(obs) + "\\n")
            row, state = policy(obs, state, params)
            try:
                reply = r.submit("joint_position", row, cameras=[], video="none", interpolate="hold")
            except EpisodeOver:
                break
            # Save comparable support measurements and operation progress as they become available.
            # Write progress.json before exiting, with metrics (value, unit, source) and stages.
    return reply
'''
EPISODE_REPLAY_EXAMPLE = Template('''\
# This offline $cell compares the two tested policies before any reset.
from pi_embodied.replay import compare_recorded_actions

# Import the old policy from report["files"]["inputs"] (or the archived script if it owns policy).
# Import the candidate separately; both use policy(obs, state, params) -> (row, next_state).
# report = compare_recorded_actions(previous_run_json, old_policy, new_policy, params="params.json")
# print(report)  # Read clipped_changed_rows and clipped_max_abs_delta in the intended channels.
# For a sensitivity check, copy the saved observations, perturb one measured value, and use
# replay and compare_actions with the same initial state, params and declared bounds.
#
# In a subsequent call, when ready to measure the effect in simulation:
# $robot.run_episode("gen.py", params="params.json", inputs=["policy.py"], compare_to=previous_run_json)
# Use matching source, units, stages and measurement windows in progress.json.
# Track upright support, manipulation progress and the environment verdict as separate evidence.
''')
REALTIME_FEEDBACK_EXAMPLE = '''\
# Separate the importable policy from gen.py's online loop.
# Implement gait.estimate, gait.support_target and gait.swing_target using the public spec.
# Keep evolving controller state in the state argument so that the same policy can be replayed.
# First stabilize in double support. Shift the body over the intended stance foot and check the shift
# from FK and IMU before lifting. Verify touchdown from the sole height and motion, then switch support.
# Keep the stance-foot target anchored. Use stance hip/ankle feedback for roll/pitch and angular rates.
# Apply the landing correction to the swing leg only. Normalize final servo angles with range_rad.
import json
from math import atan2
import os
from pathlib import Path
from time import sleep

import numpy as np
from rcb_client import EpisodeOver

def make_walk_policy(spec, gait):
    dt, layout = spec["control_dt"], spec["proprio_layout"]

    def policy(obs, state, params):
        step = obs["control_steps"]
        previous = state["step"]
        gap = 1 if previous is None else step - previous
        phase, transfers, target_speed = state["phase"], state["transfers"], state["target_speed"]
        p = dict(zip(layout, obs["proprio"]))
        gyro = np.array([p[f"imu_gyro_{axis}"] for axis in "xyz"])
        gravity = np.array([p[f"imu_gravity_{axis}"] for axis in "xyz"])
        pitch = atan2(gravity[0], -gravity[2])
        roll = atan2(gravity[1], -gravity[2])
        # Estimate support and sole motion with FK. For a plausible planted foot, rotate
        # -(foot_velocity + cross(gyro, foot_position)) to a horizontal heading frame.
        feet = gait.estimate(p, gyro, gravity, state, gap * dt)
        upright = max(abs(pitch), abs(roll)) < params["tilt_limit_rad"]
        settled = upright and np.linalg.norm(gyro[:2]) < params["gyro_limit_rad_s"]
        if gap > 3 or not settled:
            phase, transfers, target_speed = "recover", 0, 0.0
        elif phase == "swing" and feet["touchdown"]:
            transfers += 1
            phase = "transfer"
        elif phase == "transfer" and feet["transferred"]:
            phase = "swing"
            target_speed = params["small_step_speed_m_s"] if transfers < 2 else min(
                params["target_speed_m_s"], target_speed + params["speed_increment_m_s"]
            )
        elif phase in {"stand", "recover"} and feet["double_support"]:
            phase = "transfer"

        row = gait.support_target(feet, pitch, roll, gyro, phase, target_speed)
        landing = None
        velocity = feet["velocity_xy_m_s"]
        if phase == "swing":
            vx, vy = velocity if velocity is not None else (target_speed, 0.0)
            speed_error_m_s = vx - target_speed
            # Capture-step convention. A faster body needs a farther forward catch step.
            dx = params["velocity_gain_s"] * speed_error_m_s
            # Bound and smooth the forward and lateral landing corrections.
            row, landing = gait.swing_target(row, feet, target_speed, dx, vy, gap * dt)
        feedback = {
            "control_steps": step, "feedback_gap_steps": gap, "phase": phase,
            "support": feet["support"], "completed_transfers": transfers, "pitch_rad": pitch, "roll_rad": roll,
            "gyro_rad_s": gyro.tolist(), "target_speed_m_s": target_speed,
            "velocity_xy_m_s": np.asarray(velocity).tolist(),
            "commanded_landing_m": np.asarray(landing).tolist(),
            "swing_sole_m": np.asarray(feet["swing_sole_m"]).tolist(),
        }
        return np.repeat(np.asarray(row)[None], 2, axis=0), {
            **state, "step": step, "phase": phase, "transfers": transfers, "target_speed": target_speed,
            "stable_support": bool(settled and feet["double_support"]), "feedback": feedback,
        }

    return policy


def walk_feedback(r, make_gait):
    spec = r.spec()
    dt = spec["control_dt"]
    pause = spec["timing"]["wall_s_per_control_step"] / 4
    params = json.loads(Path(os.environ.get("PI_EMBODIED_PARAMS", "params.json")).read_text())
    policy = make_walk_policy(spec, make_gait(spec, params))
    directory = Path(os.environ.get("PI_EMBODIED_RUN_DIR", "."))
    state = {"step": None, "phase": "stand", "transfers": 0, "target_speed": 0.0}
    (directory / "initial_state.json").write_text(json.dumps(state))
    (directory / "spec.json").write_text(json.dumps(spec))
    cameras = ["room_camera"] if "room_camera" in spec["cameras"] else []
    before = r.reset(cameras=cameras) if params.get("reset", True) else r.get_obs(cameras=cameras)
    if cameras:
        before.save(str(directory / "before"))
    reply = before
    image_interval = max(1, round(1 / dt))
    next_image = image_interval
    with ((directory / "feedback.jsonl").open("w", buffering=1) as log,
          (directory / "observations.jsonl").open("w", buffering=1) as recorded):
        while not reply.meta["done"]:
            step = reply.meta["control_steps"]
            if step == state["step"]:
                sleep(pause)
                reply = r.get_obs(cameras=[])
                continue
            obs = {"control_steps": step, "proprio": reply.meta["proprio"]["now"]}
            recorded.write(json.dumps(obs) + "\\n")
            rows, state = policy(obs, state, params)
            capture = bool(cameras) and state["stable_support"] and step >= next_image
            try:
                reply = r.submit("joint_position", rows, cameras=cameras if capture else [])
            except EpisodeOver:
                break
            log.write(json.dumps({
                **state["feedback"], "plan_end_step": reply.meta.get("plan_end_step"),
                "feedback_step": reply.meta["control_steps"],
                "late_steps": reply.meta.get("late_steps"),
            }) + "\\n")
            if capture and "room_camera" in reply.last:
                reply.save(str(directory / f"room-{reply.meta['control_steps']:04d}"))
                next_image = step + image_interval
    after = r.get_obs(cameras=cameras)
    if cameras:
        after.save(str(directory / "after"))
    return before, after

# Start with a small positive speed once transfer is stable. Improve body control if tilt grows.
# Use the control_steps of each image and fixed floor landmarks for signed forward displacement.
# Use comparable grounded poses, including the last stable frame if the robot falls. Foot FK measures
# the realized landing separately. The velocity integral alone is a stance-based estimate.
# Save progress.json with forward_m, source, start_step and end_step when you can measure it.
# Report held_steps, late_steps and the environment verdict separately.
'''

REALTIME_REPLAY_EXAMPLE = Template('''\
# In $cell, use the record from run_episode. Import policies from files that only compute actions.
# reset(), get_obs() and submit() belong in gen.py's online entry point.
import json
from pathlib import Path
from pi_embodied.replay import compare_actions, load_observations, replay
from policy_v1 import policy as old_policy
from policy_v2 import policy as new_policy

# report = json.loads(Path(previous_run_json).read_text())
archive = report["replay"]
observations = load_observations(archive["observations"])
initial = json.loads(Path(archive["initial_state"]).read_text())
spec = json.loads(Path(archive["spec"]).read_text())
params = json.loads(Path(report["files"]["params"]["path"]).read_text())
actuators = spec["action_types"]["joint_position"]
old = replay(old_policy, observations, initial, params)
new = replay(new_policy, observations, initial, params)
print(compare_actions(old, new, layout=actuators["layout"], bounds=(actuators["lower"], actuators["upper"])))

# To test sensitivity, copy observations and perturb one public input, then replay the same policy.
# from copy import deepcopy
# imu_index = spec["proprio_layout"].index("imu_gravity_x")
# perturbed = deepcopy(observations)
# perturbed[0]["proprio"][imu_index] += 0.01
# print(compare_actions(new, replay(new_policy, perturbed, initial, params), layout=actuators["layout"]))
# To test a single parameter, replay the same policy with a copy of params and one changed key.
#
# Replay uses zero resets. Use raw and clipped channel changes to check wiring and limits.
# Save evidence as it becomes available in progress.json under PI_EMBODIED_RUN_DIR.
# progress = {
#     "target_stage": "walking",
#     "stages": {"walking": {"reached": observed_walking, "source": "feedback.jsonl"}},
#     "metrics": {"peak_roll": {"value": measured_peak_roll, "unit": "rad", "source": "pelvis IMU",
#                              "stage": "transfer", "window": "first weight transfer"}},
# }
# Use a stable measurement source and put any run-specific path or observation ID in evidence.
# Once a physical trial is useful, call $robot.run_episode("gen.py", params="params.json",
#                                                             compare_to=report["record"]).
# Fix earlier failures when the target stage was not reached. Investigate action wiring when replay
# leaves the intended channels unchanged. Use the next physical run to measure the effect of changed actions.
''')


def humanoidbench_realtime(spec):
    # The public EFE 2.3 realtime contract schedules an omitted at at the next step.
    return (spec.get("simulator") == "humanoidbench" and spec.get("protocol") == "eai-standard/2.3"
            and (spec.get("timing") or {}).get("realtime") is True
            and isinstance((spec.get("action_types") or {}).get("joint_position"), dict))


def _has_camera_pose(calibration):
    return calibration.get("extrinsic_cv") is not None or calibration.get("cam2world_gl") is not None


def _calibrated(camera):
    return camera.get("intrinsic_cv") is not None and _has_camera_pose(camera)


def stereo_camera_pairs(spec):
    declared = {}
    for name, camera in (spec.get("cameras") or {}).items():
        if not isinstance(camera, dict) or not camera.get("rgb"):
            continue
        mount = camera.get("mount")
        mount = mount if isinstance(mount, dict) else {}
        mount_type = mount.get("type")
        moving = mount_type == "link" or camera.get("moves") is True
        fixed = mount_type in {"static", "fixed"} or camera.get("moves") is False
        capture = camera.get("calibration_in_obs") is True
        # The v2.2 frame arrays can be present even when JSON calibration is disabled.
        capture |= moving and camera.get("intrinsic_cv") is not None and spec.get("protocol") in {
            "eai-standard/2.2", "rcb-limited/2.2", "eai-standard/2.4", "rcb-limited/2.4",
        }
        frame = camera.get("frame") or mount.get("frame") or "world"
        calibration = {"intrinsic_cv": camera.get("intrinsic_cv"), "frame": frame}
        if not moving and (fixed or not capture):
            pose = mount if fixed and _has_camera_pose(mount) else camera
            calibration.update({key: pose[key] for key in ("extrinsic_cv", "cam2world_gl") if pose.get(key) is not None})
        if _calibrated(calibration):
            declared[name] = ("fixed", calibration)
        elif capture:
            declared[name] = ("capture", calibration)
        elif spec.get("simulator") == "humanoidbench" and camera.get("mounted") == "head":
            try:
                declared[name] = ("rig", stereo_camera(camera))
            except (TypeError, ValueError):
                continue
    return {
        (left, right): (a, b)
        for (left, a), (right, b) in combinations(declared.items(), 2)
        if a[1]["frame"] == b[1]["frame"] and (a[0] == "rig") == (b[0] == "rig")
    }


def humanoidbench_smoothing(spec):
    if spec.get("simulator") != "humanoidbench":
        return False
    action = (spec.get("action_types") or {}).get("joint_position") or {}
    return any(supports_step_smooth(spec, (name,)) for name in action.get("layout") or ())


def official_selection(official="on", include=()):
    """Official Tool names a run registers for --official-tools and --include-tool."""
    if official not in {"on", "off"} or not set(include) <= TOOLS.keys():
        raise ValueError("Choose --official-tools on/off and known official tool names")
    return set(TOOLS) if official == "on" else set(include)


class Tools:
    def __init__(self, robot, *, sam3_url=None, grounding=True, repl=False, official="on", include=(), exclude=(),
                 replace=(), bundles=(), bundle_root=None):
        self.robot = robot
        self.resources = robot.resources
        self.grounding = Grounding(robot, self.projection, Sam3(sam3_url, robot.deadline) if sam3_url else None)
        self.grounding_enabled = grounding
        self.repl = repl
        self.completed = {}
        self.ego_labels = {}
        self.ego_roles = {}
        self.ego_landmarks = {}

        selected = official_selection(official, include)
        self.registry = ToolRegistry(replace=replace)
        self.plugin_lock = RLock()
        self.plugin_results = {}
        self.proposals = set()
        for name, (description, schema) in TOOLS.items():
            if name in selected:
                tool = Tool(name, description, schema, partial(self._builtin, name), requires=(name,))
                self.registry.register(tool, source="official", digest=official_version())
        self.registry.load(bundles, bundle_root)
        self.registry.finish(exclude)

    def available(self):
        capabilities = self._capabilities()
        return {name for name, tool in self.registry.entries.items() if capabilities.issuperset(tool.requires)}

    def inventory(self):
        return [self.registry.identities[name] for name in sorted(self.available())]

    def _capabilities(self):
        names = set(MATH)
        if self.robot.endpoint:
            names.add("robot_spec")
        if self.robot.version is None:
            return names
        spec, actions = self.robot.spec, self.robot.action_types
        names.update(("observe_rgbd", "read_proprioception", "save_observation", "watch", "preview_action"))
        if stereo_camera_pairs(spec) or (self.repl and self.robot.captured_stereo):
            names.add("stereo_triangulate")
        kinematics = spec.get("kinematics") or {}
        if kinematics and (not self.repl or kinematics.get("endpoint", "/kinematics") == "/kinematics"):
            operations = kinematics.get("requests") if self.repl else None
            if not isinstance(operations, (dict, list)):
                operations = ("ik", "fk")
            names.update(name for op, name in (("ik", "solve_ik"), ("fk", "forward_kinematics")) if op in operations)
        if actions:
            names.add("submit_actions")
            names.update("action:" + kind for kind in actions)
        names.update("camera:" + name for name in spec.get("cameras", {}))
        if has_skill_ego_feedback(spec):
            names.add("recall_ego")
        if "ee_pose" in actions:
            names.add("move_end_effector")
            if spec.get("kinematics") and spec["kinematics"].get("ee_frames") and "joint_position" in actions:
                names.add("return_to_pose")
        if "joint_position" in actions:
            names.update(("execute_joint_trajectory", "return_to_pose"))
            if self.gripper_channels(actions["joint_position"]):
                names.add("gripper_control")
        if self.grounding_enabled and spec.get("cameras"):
            names.update(("ground_object", "ground_feature"))
        return names

    def definitions(self):
        available = self.available()
        spec = self.robot.spec or {}
        realtime = humanoidbench_realtime(spec)
        recorded = supports_recorded_control(spec)
        balance = supports_balance_hold(spec)
        definitions = []
        for name in sorted(available):
            tool = self.registry.entries[name]
            identity = self.registry.identities[name]
            description, schema = tool.description, tool.input_schema
            if identity["source"] != "official":
                definitions.append({**identity, "description": description, "inputSchema": schema})
                continue
            if self.repl and name in {"ground_object", "ground_feature"} and not self.grounding.segmenter:
                description += (" Use measured points, a crop or a saved mask here. For an RGB range use fit_geometry "
                                "with kind='components'. This trial has no segmentation backend.")
            if realtime and "at" in schema["properties"]:
                properties = schema["properties"]
                at = properties["at"]
                hint = ('Omit at to schedule from the next control step. Use '
                        'robot.submit("joint_position", row[None], cameras=[]) in this cell.'
                        if self.repl else REALTIME_AT_HINT)
                schema = {**schema, "properties": {**properties, "at": {**at, "description": hint}}}
            if name == "robot_spec":
                if self.repl:
                    description += (" Use robot.brief() for a short overview or robot.robot_spec()['value'] "
                                    "for the full spec and examples.")
                    if recorded:
                        description += (f" Run a controller file from this cell with {REPL_RUN_EPISODE}. "
                                        "Use episode_replay_example to check the clipped actions before a reset, "
                                        "then pass compare_to to compare runs.")
                        if not self.robot.realtime:
                            description += (" See episode_example for a controller that combines support and operation "
                                            "updates on each new observation.")
                    if realtime:
                        description += " See realtime_example for the controller file's feedback loop."
                    if supports_visual_measurements(spec):
                        description += (" Attach image-backed measurements to a run with "
                                        "robot.record_measurements(run_id, measurements).")
                elif realtime:
                    description += REALTIME_SPEC_HINT
                elif recorded and not self.robot.realtime:
                    description += STANDARD_SPEC_HINT
                if not self.repl and supports_visual_measurements(spec):
                    description += VISUAL_MEASUREMENT_HINT
                if balance:
                    description += (
                        " Read balance_hold_example for runnable Python that smooths arm targets with step_smooth "
                        "while keeping double-support hip and ankle corrections active in the same native row."
                    )
                elif humanoidbench_smoothing(spec):
                    description += " " + STEP_SMOOTH_HINT
            if name == "submit_actions" and self.repl:
                description += (" " + REPL_SKILL_FEEDBACK if has_skill_ego_feedback(spec)
                                else " Use robot.submit_actions(action_type=kind, actions=rows) in this cell.")
            elif name == "submit_actions" and has_skill_ego_feedback(spec):
                description += (
                    ' When you need the result to choose your next skill, call this tool directly in Pi with '
                    'action_type="skill", cameras=["ego"], and video="none". The executed skills, '
                    'changes in pelvis_rise_m and actions_left, and the current ego image arrive together, '
                    'saving a separate read call for the image. Large turns and related interactions can also '
                    'attach the reference view and the intervening skills. Use recall_ego with role="target" '
                    'to keep a target view for those comparisons.'
                )
            entry = {**identity, "description": description, "inputSchema": schema}
            if self.repl:
                entry["declared_by_environment"] = name in available
            definitions.append(entry)
        return definitions

    def call(self, name, arguments, call_id=None, *, scope=None, parent=None):
        ident = call_id or uuid4().hex
        context = ToolContext(self, name, ident, scope)
        operation = arguments.get("operation", name) if name == "repl_action" and isinstance(arguments, dict) else name
        row = None
        if scope is not None and (name == "repl_action" or name in SENSOR_TOOLS):
            row = scope.begin("robotics_tool", operation, ident)
        identity = self.registry.identities.get(name, {})
        external = bool(identity) and identity["source"] != "official"
        try:
            self.robot.deadline.remaining()
            if not isinstance(arguments, dict):
                raise ValueError("Tool arguments must be an object")
            if self.repl and self.robot.endpoint and self.robot.spec is None and name not in MATH:
                self.robot.inspect()
            if name == "repl_action":
                if (proposal := arguments.get("proposal_id")) is not None and proposal not in self.proposals:
                    raise ValueError("proposal_id must identify a successful plugin call in this trial")
                result = self.repl_action(arguments, ident, scope)
            elif name not in self.available():
                raise ValueError(f"{name!r} is unavailable for the current robot specification")
            elif external:
                validator = self.registry.validators[name]
                if error := next(validator.iter_errors(arguments), None):
                    raise ValueError(error.message)
                # Explicit IDs also stabilize any nested actions when the caller retries.
                with self.plugin_lock if call_id else nullcontext():
                    signature = sha(encode([name, arguments]))
                    if call_id and ident in self.plugin_results:
                        previous, result = self.plugin_results[ident]
                        if signature != previous:
                            raise ValueError("Request ID is already bound to different tool arguments")
                    else:
                        value = self.registry.entries[name].handler(context, arguments)
                        result = context.blocked or self.result(value)
                        if not context.blocked:
                            encode(result)  # Check the handler's return contract before caching.
                            if call_id:
                                self.plugin_results[ident] = signature, result
            else:
                result = self.registry.entries[name].handler(context, arguments)
        except (ValueError, OverflowError, KeyError, IndexError, TypeError, OSError, LostResponse,
                np.linalg.LinAlgError) as error:
            result = self.result({"error": str(error), "status": "handler_error" if external else "not_started"}, failed=True)
        except Exception as error:
            if not external:
                raise
            result = self.result({"error": str(error), "status": "handler_error"}, failed=True)

        shortcuts = {"observe": "observe_rgbd", "submit": "submit_actions", "submit_named": "submit_actions"}
        shortcut = shortcuts.get(operation) if isinstance(operation, str) else None
        traced = shortcut if name == "repl_action" and shortcut else name
        # Replacements dispatched through a shortcut have their own nested tool event.
        forwarded = traced != name and self.registry.identities.get(traced, {}).get("source", "official") != "official"
        if scope is not None:
            scope.used_tool(name if forwarded else traced, not result["isError"])
            if row is not None:
                scope.finish(row, result["value"] if isinstance(result["value"], dict) else {})
        identity = self.registry.identities.get(traced, {}) if not forwarded else identity
        record = {"tool": name if forwarded else traced, "call_id": ident, "parent_call_id": parent, "cell": scope.cell if scope else None,
                  "source": identity.get("source", "repl" if name == "repl_action" else None),
                  "version": identity.get("version"), "is_error": result["isError"]}
        if name == "repl_action" or name in SENSOR_TOOLS:
            value = result["value"]
            if isinstance(value, dict):
                record.update(operation=operation, request_id=value.get("request_id"))
                if name == "repl_action" and isinstance(arguments, dict) and arguments.get("proposal_id"):
                    record["proposal_id"] = arguments["proposal_id"]
        if external:
            result = {**result, "call_id": ident}
            if not result["isError"]:
                self.proposals.add(ident)
            record["arguments"] = arguments
            record["output"] = self.resources.save(result["value"], name + "-output")["id"]
        self.resources.append(self.resources.directory / "tool-calls.jsonl", record)
        return result

    def _builtin(self, name, context, arguments):
        call_id = context.call_id
        if name == "ground_feature" and not arguments.get("segment"):
            arguments = {k: v for k, v in arguments.items() if k != "segmentation"}
        args = validate(name, arguments)
        if name in SENSOR_TOOLS:
            # Look up logical arguments before resolving latest/first references again.
            ident = args.pop("request_id", None) or call_id or uuid4().hex
            signature = sha(encode([name, args]))
            with self.robot.actions_lock:
                if ident in self.completed:
                    previous, result = self.completed[ident]
                    if previous != signature:
                        raise ValueError("Request ID is already bound to different tool arguments")
                    return result
                if name in MOTION_TOOLS and self.robot.controller is not None:
                    raise ValueError("The active controller owns movement. Stop it to hand control back.")
                kind, rows, options = self.prepare(name, args)
                receipt = self.robot.execute(name, ident, kind, rows, options)
                result = self.action_result(receipt, skill=name == "submit_actions" and kind == "skill")
                if receipt.get("http_status") != 428:
                    self.completed[ident] = signature, result
                return result
        if name in {"ground_object", "ground_feature"}:
            value, images, failed = self.grounding.call(name, args)
            return self.result(self.save_result(value, name, args), images, failed)
        if name == "recall_ego":
            value, images = self.recall_ego(args)
            return self.result(value, images)
        value = self.read_or_compute(name, args)
        if name in MATH or name in {"solve_ik", "forward_kinematics", "stereo_triangulate"}:
            value = self.save_result(value, name, args)
        return self.result(value)

    def repl_action(self, request, call_id, scope=None):
        """Record one Python action and bind its observation to its own receipt."""
        operation, arguments = request["operation"], request["arguments"]
        if operation not in {"observe", "submit", "submit_named", "reset"} or not isinstance(arguments, dict):
            raise ValueError("Specify a supported REPL operation and its arguments")
        if self.robot.version is None:
            self.robot.inspect()
        ident = call_id or uuid4().hex
        signature = sha(encode(["repl_action", request]))
        target = "observe_rgbd" if operation == "observe" else "submit_actions"
        forwarded = self.registry.identities.get(target, {}).get("source", "official") != "official"
        with self.plugin_lock if forwarded else self.robot.actions_lock:
            if ident in self.completed:
                previous, reply = self.completed[ident]
                if previous != signature:
                    raise ValueError("Request ID is already bound to different tool arguments")
                return reply
            try:
                before = self.robot.saved(active_episode=True)
            except ValueError:
                before = None
            before_episode = self.robot.episode
            kind = None
            submitted = None
            try:
                if operation == "reset":
                    if "observe_rgbd" not in self.available():
                        raise ValueError("Observation and reset tools are unavailable")
                    if set(arguments) - {"cameras", "video"}:
                        raise ValueError("Reset accepts cameras and video")
                    validate("observe_rgbd", arguments)
                    _, receipt = self.robot.exchange("POST", "/reset", encode(arguments), JSON, ident=ident)
                else:
                    name = "observe_rgbd" if operation == "observe" else "submit_actions"
                    if name not in self.available():
                        raise ValueError(f"{name!r} is unavailable for the current robot specification")
                    if operation == "submit_named":
                        arguments = self.named_submission(arguments, before)
                    if arguments.get("action_type") == "skill" and has_skill_ego_feedback(self.robot.spec):
                        arguments = {"cameras": ["ego"], "video": "none", **arguments}
                    if self.registry.identities[name]["source"] == "official":
                        kind, rows, options = self.prepare(name, validate(name, arguments))
                        if rows is not None:
                            submitted = self.resources.save(rows, "repl-action-rows", action_type=kind, request_id=ident)
                        receipt = self.robot.execute(name, ident, kind, rows, options)
                    else:
                        delegated = self.call(name, arguments, ident + ".1", scope=scope, parent=ident)
                        receipt = delegated["value"]
                        if not isinstance(receipt, dict) or "status" not in receipt:
                            raise ValueError(f"A replacement {name} must return an action receipt for this shortcut")
            except (ValueError, OverflowError, KeyError, IndexError, TypeError, OSError, np.linalg.LinAlgError) as error:
                receipt = {"status": "not_started", "request_id": ident, "error": str(error)}

            after = receipt.get("observation")
            captured = self.robot.saved(after) if after else None
            images = receipt.get("images", captured["images"] if captured else [])
            ego = receipt.get("resources", {}).get("image/ego") if kind == "skill" else None
            feedback = receipt.get("feedback", {})
            residual = {"status": "unknown", "reason": "no_measured_ee_action"}
            if kind == "ee_pose" and captured:
                residual = measured_ee_residual(captured["spec"], rows, captured["meta"],
                                                observation=after, status=receipt["status"])
            if ego and captured and has_skill_ego_feedback(captured["spec"]):
                execution = captured.get("executed_skill", {})
                protocol = captured["spec"]["action_types"]["skill"]
                starts_at = {}
                if before is not None and receipt["status"] in {"completed", "partial"}:
                    _, starts_at = request_start(before, captured, protocol, execution.get("count"))
                feedback = {**{key: feedback[key] for key in ("control_steps", "done", "reason") if key in feedback},
                            **reading_changes(starts_at, skill_readings(captured)),
                            "executed_skill": execution, "target_contact": "unknown"}
            request_id = receipt.get("request_id") or ident
            value = {"operation": operation, "request_id": request_id, "status": receipt["status"],
                     "before": before["id"] if before else None, "before_episode": before_episode,
                     "after": after, "after_episode": captured["episode"] if captured else None,
                     "receipt": {key: value for key, value in receipt.items() if key != "images"},
                     "feedback": feedback, "ego_image": ego, "ee_residual": residual}
            try:
                self.resources.append(self.resources.directory / "repl-actions.jsonl", {
                    "operation": operation, "call_id": ident, "request_id": request_id, "status": receipt["status"],
                    "before": value["before"],
                    "after": after, "before_episode": before_episode, "after_episode": value["after_episode"],
                    "action_type": kind, "proposal_id": request.get("proposal_id"), "commands": request["arguments"].get("commands"), "submitted_rows": submitted,
                    "feedback": feedback, "ee_residual": residual,
                })
            except OSError as error:
                value["receipt"]["trace_error"] = str(error)
            reply = self.result(value, images, receipt["status"] not in {"completed", "scheduled"})
            if receipt.get("http_status") != 428:
                self.completed[ident] = signature, reply
            return reply

    def named_submission(self, arguments, before):
        args = dict(arguments)
        commands = args.pop("commands")
        reference = args.pop("reference", None)
        kind = args["action_type"]
        action = self.robot.action_types[kind]
        layout = action_layout(action)
        if not isinstance(commands, dict) or not commands or set(commands) - set(layout):
            raise ValueError(f"Name one or more public {kind} channels from {layout}")
        if any(type(value) not in (int, float) or not np.isfinite(value) for value in commands.values()):
            raise ValueError("Named action values must be finite numbers in native units")
        neutral = [layout.index(name) for name in incremental_channels(action)]
        if reference is not None:
            rows = self.robot.rows(kind, self.resources.array(reference))
            if len(rows) != 1:
                raise ValueError("A named action reference must contain exactly one row")
            row = rows[0].astype(float)
            row[neutral] = 0
            for name, value in commands.items():
                row[layout.index(name)] = value
        elif not before and set(commands) != set(layout):
            raise ValueError("Observe before submitting partial named commands or pass a reference row")
        elif before:
            row = self.current_action(before, action, self.gripper_channels(action), neutral=neutral,
                                      use_prefixed_commands=True, overrides=commands, normalize_kind=kind)
        else:
            row = [commands[name] for name in layout]
        if neutral:
            args.setdefault("interpolate", "hold")
        return {**args, "actions": np.asarray(row).tolist()}

    @staticmethod
    def result(value, images=(), failed=False):
        return {"value": clean(value), "images": list(images), "isError": failed}

    def action_result(self, receipt, *, skill=False):
        value = {k: v for k, v in receipt.items() if k != "images"}
        images = receipt.get("images", [])
        text = None
        if (skill and "image/ego" in receipt.get("resources", {})
                and all(field in receipt["feedback"] for field in SKILL_EGO_PROPRIO)):
            text, comparison, paired = self.skill_feedback_text(receipt)
            if comparison:
                value["ego_comparison"] = comparison
                images = [image for image in images if image["camera"] != "ego"] + paired
        result = self.result(value, images, receipt["status"] not in {"completed", "scheduled"})
        if text is not None:
            result["modelText"] = text
        return result

    def skill_feedback_text(self, receipt):
        current = self.robot.saved(receipt["observation"])
        meta = current["meta"]
        step = meta.get("control_steps")
        previous, previous_ego = None, None
        observations = []
        with self.robot.state_lock:
            for observation in self.robot.observations.values():
                if observation["id"] == current["id"]:
                    break
                prior_step = observation["meta"].get("control_steps")
                if observation["episode"] != current["episode"] or (
                    type(prior_step) is int and type(step) is int and prior_step >= step
                ):
                    continue
                observations.append(observation)
                previous = observation
                if "image/ego" in observation["resources"]:
                    previous_ego = observation
            comparison, images = compare_ego([*observations, current], self.ego_labels, self.ego_roles)

        summary = {
            "executed_skill": current.get("executed_skill", {"count": meta.get("executed_rows"), "rows": None}),
            "feedback": body_changes(previous, current),
            "ego": {"observation": current["id"], "path": current["resources"]["image/ego"]["path"]},
            "target_contact": "unknown",
            "status": receipt["status"],
            "done": meta.get("done"),
        }
        if previous_ego:
            summary["previous_ego"] = {"observation": previous_ego["id"],
                                       "path": previous_ego["resources"]["image/ego"]["path"]}
        if self.repl:
            summary["ego"]["resource_id"] = current["resources"]["image/ego"]["id"]
            if previous_ego:
                summary["previous_ego"]["resource_id"] = previous_ego["resources"]["image/ego"]["id"]
        if receipt.get("error") or meta.get("reason"):
            summary["reason"] = receipt.get("error") or meta["reason"]
        if comparison:
            summary["ego_comparison"] = comparison
        return json.dumps(clean(summary), ensure_ascii=False, separators=(",", ":")), comparison, images

    def recall_ego(self, args):
        mode = args.get("mode", "compare")
        if mode != "compare" and any(key in args for key in ("label", "role", "landmark")):
            raise ValueError("Mark labels and notes in compare mode")
        if mode != "landmarks" and "limit" in args:
            raise ValueError("Limit applies to landmark retrieval")
        if mode == "landmarks" and "reference" in args:
            raise ValueError("Use current to select the landmark query frame")
        selection = args.get("images", "earlier" if mode == "compare" and "reference" in args else "none")
        with self.robot.state_lock:
            observations = [row for row in self.robot.observations.values() if row["episode"] == self.robot.episode]
            by_id = {row["id"]: index for index, row in enumerate(observations)}
            frames = {row["id"]: by_id[row["id"]] for row in observations if "image/ego" in row["resources"]}
            if not frames:
                raise ValueError("Capture an ego frame before recalling a view")
            latest = next(reversed(frames))

            def locate(reference, indices=frames):
                ident = self.ego_labels.get(reference, reference)
                resource = self.resources.describe(ident)
                ident = resource.get("observation", ident)
                if ident not in indices:
                    raise ValueError("Use a saved observation ID, image resource ID or label in the current episode")
                return indices[ident]

            if mode == "sit_attempts":
                end = locate(args.get("current", observations[-1]["id"]), by_id)
                earlier_frames = [index for index in frames.values() if index <= end]
                if not earlier_frames:
                    raise ValueError("The sit review needs a saved ego frame at or before the end observation")
                anchor = args.get("reference")
                if anchor is None:
                    marked = [(frames[ident], label) for label, ident in self.ego_labels.items()
                              if self.ego_roles.get(label) == "target" and ident in frames and frames[ident] <= end]
                    start, anchor = max(marked, default=(earlier_frames[0], None))
                else:
                    start = locate(anchor)
                if start > end:
                    raise ValueError("The seat reference must precede the end observation")
                earlier, current = observations[start], observations[earlier_frames[-1]]
                interval = observations[start:end + 1]
            elif mode == "landmarks":
                end = locate(args.get("current", latest))
                current = observations[end]
                annotations = {}
                for label, ident in self.ego_labels.items():
                    if ident in frames and frames[ident] < end:
                        annotations.setdefault(frames[ident], []).append({
                            "label": label, "role": self.ego_roles.get(label),
                            "landmark": self.ego_landmarks.get(label, {}),
                        })
                candidates = [(observations[index], annotations[index]) for index in sorted(annotations, reverse=True)]
            else:
                start = locate(args.get("reference", latest))
                end = locate(args.get("current", latest))
                if start > end:
                    raise ValueError("The reference ego frame must precede the comparison frame")
                earlier, current = observations[start], observations[end]
                self.mark_ego(earlier, args)
                labels = {label: ident for label, ident in self.ego_labels.items() if ident in frames}
                interval = observations[start + 1:end + 1]

        if mode == "landmarks":
            matches = match_landmarks(self.resources, current, candidates, limit=args.get("limit", 3))
            selected = [] if selection == "none" else [
                observations[by_id[item["view"]["observation"]]] for item in matches]
            if selection == "both":
                selected.append(current)
            return {"current": view(current), "candidates": matches,
                    "match_basis": "RGB color and edge agreement after small image-plane shifts"}, [
                image for row in selected for image in ego_images(row)]

        selected = [] if selection == "none" else [earlier]
        if selection == "both" and current["id"] != earlier["id"]:
            selected.append(current)
        images = [image for row in selected for image in ego_images(row)]
        if mode == "sit_attempts":
            return {"earlier": view(earlier), "current": view(current), "through": evidence(interval[-1]),
                    "reference": anchor or earlier["id"], "target_contact": "unknown",
                    **sit_attempts(interval)}, images
        return {"earlier": view(earlier), "current": view(current), "actions": interval_actions(interval),
                "labels": labels}, images

    def mark_ego(self, observation, args):
        if "label" not in args:
            if "role" in args or "landmark" in args:
                raise ValueError("Specify a label when assigning a role or recording landmark notes")
            return
        label = args["label"].strip()
        if not label or label.startswith(("observation:", "resource:")):
            raise ValueError("Use a descriptive label distinct from saved resource IDs")
        bound = self.ego_labels.get(label)
        if bound is not None and bound != observation["id"]:
            raise ValueError("This label already refers to a different ego frame")
        previous_role = self.ego_roles.get(label)
        previous_notes = self.ego_landmarks.get(label, {})
        role = args.get("role", previous_role)
        notes = {**previous_notes, **args.get("landmark", {})}
        if bound is None or role != previous_role or notes != previous_notes:
            record = {"label": label, "role": role, "observation": observation["id"], "at": observation["captured_at"]}
            if notes:
                record["landmark"] = notes
            self.resources.append(self.resources.directory / "ego-labels.jsonl", record)
            self.ego_labels[label] = observation["id"]
            self.ego_roles[label] = role
            self.ego_landmarks[label] = notes

    def save_result(self, value, name, args):
        resource = self.resources.save(clean(value), "calculation", tool=name,
                                       input_sha256=sha(encode(args)), frame=value.get("frame"),
                                       units=value.get("units"), quaternion_order=value.get("quaternion_order"))
        return {**value, "result_ref": {"reference": resource["id"], "pointer": ""}}

    def read_or_compute(self, name, args):
        if name == "robot_spec":
            spec, reused = self.robot.inspect(args.get("refresh", False))
            robot = "robot" if self.repl else "RobotTools()"
            result = {"spec": spec, "id": "robot-spec:" + sha(encode(spec)), "reused": reused,
                      "supported_tools": sorted(self.available())}
            if humanoidbench_realtime(spec):
                result["realtime_example"] = REALTIME_FEEDBACK_EXAMPLE
                if not self.repl or supports_recorded_control(spec):
                    result["realtime_run_command"] = REPL_RUN_EPISODE if self.repl else RUN_EPISODE_COMMAND
                    result["realtime_replay_example"] = REALTIME_REPLAY_EXAMPLE.substitute(
                        cell="a Python cell" if self.repl else "Bash", robot=robot)
            if self.robot.version is not None and supports_recorded_control(spec):
                result["episode_replay_example"] = EPISODE_REPLAY_EXAMPLE.substitute(
                    cell="Python cell" if self.repl else "Bash call", robot=robot)
                if not self.robot.realtime:
                    result["episode_example"] = STANDARD_EPISODE_EXAMPLE
                if supports_visual_measurements(spec):
                    result["visual_measurement_example"] = VISUAL_MEASUREMENT_EXAMPLE.substitute(
                        imports="" if self.repl else "from pi_embodied.client import RobotTools\n\n", robot=robot)
            if supports_balance_hold(spec):
                result["balance_hold_example"] = BALANCE_HOLD_EXAMPLE
            if humanoidbench_smoothing(spec):
                result["step_smooth_hint"] = STEP_SMOOTH_HINT
            if pairs := stereo_camera_pairs(spec):
                result["stereo_camera_pairs"] = [list(pair) for pair in pairs]
            if has_skill_ego_feedback(spec):
                result["skill_feedback_hint"] = REPL_SKILL_FEEDBACK if self.repl else (
                    "Call submit_actions directly in Pi when you need to see a skill's result before deciding "
                    "whether to continue, adjust, or stop. A single tool result includes the new ego frame, "
                    "the executed skills and the change in body readings, saving a separate read call. "
                    "Mark a target with recall_ego(label=..., role=\"target\"). Large turns and related interaction "
                    "results can include the marked or pre-turn ego frame with the current one and intervening skills. "
                    "Use recall_ego(mode=\"sit_attempts\") to review Sit requests and their saved readings together. "
                    "Use recall_ego(mode=\"landmarks\") to compare the current view with earlier marked views. "
                    "Use both frames to check the target and how your position or orientation changed. "
                    "Check the pose and contact evidence before stop. When the task asks for gen.py, "
                    "keep a runnable record of the submitted skill batches there."
                )
            return result
        if name in {"read_proprioception", "save_observation"}:
            observation = self.robot.saved(args.get("observation"))
            if name == "save_observation":
                return export_observation(self.resources, observation, args.get("name"))
            return self.proprioception(observation, args)
        if name in {"solve_ik", "forward_kinematics"}:
            return self.kinematics(name, args)
        if name == "preview_action":
            operation = args["operation"]
            if operation not in SENSOR_TOOLS or operation not in self.available():
                raise ValueError("Preview a supported observation or action")
            kind, rows, options = self.prepare(operation, validate(operation, args["arguments"]))
            return {"operation": operation, "planned_cost": self.robot.preview(kind, rows, options),
                    "state": dict(self.robot.state)}
        return self.compute(name, args)

    def proprioception(self, observation, args):
        spec = observation["spec"]
        layout, current = proprio_values(observation)
        groups = spec.get("proprio_groups") or {}
        name = args.get("group")
        if name:
            if name not in groups:
                raise ValueError(f"Unknown proprioception group {name!r}")
            start, size = groups[name][:2]
        else:
            start, size = 0, len(layout)
        now = args.get("now", True)
        target = args.get("joint_position_target")
        humanoidbench = spec.get("simulator") == "humanoidbench"
        if target is not None and (not now or not humanoidbench):
            raise ValueError("joint_position_target requires a HumanoidBench snapshot (now=true)")
        if now:
            values = current[start:start + size]
        else:
            part = observation["resources"].get("proprio")
            if not part:
                raise ValueError("This saved observation has no proprioception series")
            values = self.resources.save(self.resources.array(part)[:, start:start + size], "proprioception-series",
                                         observation=observation["id"])
        result = {"observation": observation["id"], "group": name, "layout": layout[start:start + size],
                  "groups": groups, "values": values}
        if now and humanoidbench:
            row = self.resources.array(target, dtype=float) if target is not None else None
            result.update(decode_humanoidbench(spec, observation["meta"], row))
        return result

    def kinematics(self, name, arguments):
        args = dict(arguments)
        for field in ("q", "seed"):
            if field in args:
                values = self.resources.array(args[field], dtype=float)
                if values.ndim != 1 or not np.isfinite(values).all():
                    raise ValueError(f"{field} needs a finite joint vector")
                args[field] = values.tolist()
        if "targets" in args:
            args["targets"] = {frame: self.resources.array(value, dtype=float).tolist()
                               for frame, value in args["targets"].items()}
        return self.robot.kinematics("ik" if name == "solve_ik" else "fk", args)

    @staticmethod
    def gripper_channels(action):
        layout, kinds = action.get("layout") or [], action.get("kinds") or []
        parts = {}
        for name, limits in (action.get("parts") or {}).items():
            if (name.casefold().endswith(("gripper", "grip")) and isinstance(limits, (list, tuple))
                    and len(limits) == 2 and all(type(n) is int for n in limits)
                    and 0 <= limits[0] < limits[1] <= len(layout)):
                parts[name] = layout[limits[0]:limits[1]]
        columns = [name for name, kind in zip(layout, kinds) if kind in {"grip", "gripper"}]
        if not columns:
            grouped = {column for part in parts.values() for column in part}
            columns = [name for name in layout if name in grouped]
        if not columns:
            columns = [name for name in layout if "gripper" in name.casefold()]
        channels = {column: column for column in columns}
        for name, part in {**{column: [column] for column in columns}, **parts}.items():
            matches = [column for column in part if column in columns]
            if len(matches) == 1:
                channels.setdefault(name, matches[0])
                for suffix in ("_gripper", "_grip"):
                    if name.endswith(suffix):
                        channels.setdefault(name.removesuffix(suffix), matches[0])
        if len(columns) == 1:
            channels.setdefault("gripper", columns[0])
        return channels

    @staticmethod
    def gripper_values(commands, channels):
        result = {}
        for name, target in commands.items():
            column = channels.get(name)
            if column is None:
                raise ValueError(f"Choose a native gripper column from {list(channels)}")
            if column in result:
                raise ValueError(f"Duplicate command for {column}")
            result[column] = target
        return result

    def current_action(self, observation, action, channels, *, neutral=(), use_prefixed_commands=False,
                       overrides=None, normalize_kind=None):
        spec = observation["spec"]
        names, values = proprio_values(observation)
        measured = dict(zip(names, values))
        groups = spec.get("proprio_groups", {})
        layout = action.get("layout", [])
        grippers = list(dict.fromkeys(channels.values()))
        group = groups.get("gripper_cmd")
        fallback = groups.get("joint_cmd") or groups.get("joint_pos")
        target = []
        for index, field in enumerate(layout):
            if overrides is not None and field in overrides:
                value = overrides[field]
            elif index in neutral:
                value = 0.0
            elif use_prefixed_commands and f"cmd_{field}" in measured:
                value = measured[f"cmd_{field}"]
            elif f"{field}_cmd" in measured:
                value = measured[f"{field}_cmd"]
            elif field in grippers and group and len(grippers) == group[1]:
                value = values[group[0] + grippers.index(field)]
            elif (normalize_kind == "joint_position" and action.get("range_rad") is not None
                  and f"{field}_pos" in measured):
                value = step_smooth(spec, observation["meta"], {}, fraction=0, channels=(field,))[0]
            elif field in measured:
                value = measured[field]
            elif field not in grippers and fallback and fallback[1] == len(layout):
                value = values[fallback[0] + index]
            else:
                raise ValueError(f"Cannot resolve current native column {field!r} from the saved state")
            target.append(value)
        return np.asarray(target, dtype=float)

    def link_poses(self, observation):
        kin = self.robot.spec.get("kinematics") or {}
        frames = kin.get("ee_frames")
        if not frames or not kin.get("joint_names"):
            raise ValueError("Named pose targets need declared FK and end-effector frames")
        measured = dict(zip(*proprio_values(observation)))
        reply = self.robot.kinematics("fk", {"q": [measured[name] for name in kin["joint_names"]], "links": frames})
        if not reply.get("ok", True) or not all(frame in reply.get("poses", {}) for frame in frames):
            raise ValueError("Environment FK did not supply the declared end-effector poses")
        return reply["poses"]

    def pose_rows(self, args, *, saved=None):
        if "poses" in args:
            if "path" in args or "targets" in args:
                raise ValueError("Use native pose rows or named targets/path")
            return self.resources.array(args["poses"], dtype=float)
        ee_layout = self.robot.action_types["ee_pose"].get("layout", [])
        action = self.robot.action_types.get("joint_position", {})
        joint_layout = action.get("layout", [])
        frames = self.robot.spec.get("kinematics", {}).get("ee_frames", [])
        if not frames or len(ee_layout) != 8 * len(frames) or not joint_layout:
            raise ValueError("Use explicit native pose rows for this end-effector layout")
        current = self.robot.saved(active_episode=True)
        poses = self.link_poses(saved or current)
        order = self.robot.spec.get("world", {}).get("quaternion_order") or self.robot.spec["kinematics"].get(
            "quaternion_order",
        )
        if order not in {"wxyz", "xyzw"}:
            raise ValueError("Environment did not declare quaternion order. Use explicit native rows.")
        for frame, value in args.get("targets", {}).items():
            if frame not in frames:
                raise ValueError(f"Unknown end-effector frame {frame!r}")
            poses[frame] = self.resources.array(value, dtype=float).tolist()
        channels = self.gripper_channels(action)
        grip_values = self.current_action(current, action, channels)
        grippers = {field: grip_values[joint_layout.index(field)] for field in channels.values()}
        grippers.update(self.gripper_values(args.get("grippers", {}), channels))
        path = [None]
        frame = None
        path_order = order
        if "path" in args:
            frame = args.get("frame") or (frames[0] if len(frames) == 1 else None)
            if frame not in frames:
                raise ValueError("Select the declared frame for the generated path")
            path = self.resources.array(args["path"], dtype=float)
            if path.ndim != 2 or path.shape[1] != 7:
                raise ValueError("Expected a generated xyz+quaternion path")
            path_order = self.resources.describe(args["path"]).get("quaternion_order") or order
        elif not args.get("targets") and saved is None:
            raise ValueError("Provide poses, targets or a path")
        result = []
        for pose in path:
            if pose is not None:
                poses[frame] = matrix_pose(pose_matrix(pose, path_order), order)
            row = []
            for index, frame_name in enumerate(frames):
                target = np.asarray(poses[frame_name], dtype=float)
                grip = ee_layout[index * 8 + 7]
                if target.shape != (7,) or grip not in grippers:
                    raise ValueError("Named targets need seven pose values and a known gripper column per frame")
                row.extend([*target, grippers[grip]])
            result.append(row)
        return result

    def prepare(self, name, args):
        options = self.robot.sensors(args)
        if name in {"observe_rgbd", "watch"}:
            options["seconds"] = args.get("seconds", 0)
            return None, None, options
        if name in {"submit_actions", "execute_joint_trajectory"}:
            kind = args.get("action_type", "joint_position")
            data = self.resources.array(args["actions"])
        elif name == "move_end_effector":
            kind, data = "ee_pose", self.pose_rows(args)
        elif name == "gripper_control":
            kind = "joint_position"
            action = self.robot.action_types[kind]
            layout = action.get("layout", [])
            channels = self.gripper_channels(action)
            neutral = [index for index, channel_kind in enumerate(action.get("kinds") or [])
                       if index < len(layout) and channel_kind in {"delta", "velocity"}]
            if "current_action" in args:
                current = self.robot.rows(kind, self.resources.array(args["current_action"]))
                if len(current) != 1:
                    raise ValueError("current_action must contain exactly one action row")
                current = current[0].astype(float)
                current[neutral] = 0
            else:
                current = self.current_action(self.robot.saved(active_episode=True), action, channels,
                                              neutral=neutral, use_prefixed_commands=True)
            target = current.copy()
            for column, value in self.gripper_values(args["commands"], channels).items():
                target[layout.index(column)] = value
            period = self.robot.spec.get("control_dt")
            if not period and self.robot.spec.get("control_hz"):
                period = 1 / self.robot.spec["control_hz"]
            if not period:
                raise ValueError("Gripper interpolation needs a declared control period")
            steps = max(1, round(args.get("duration_s", period) / period))
            limit = self.robot.spec.get("max_chunk_s")
            if limit and steps * period > limit + 1e-9:
                raise ValueError("Gripper duration exceeds the environment's maximum action chunk")
            data = np.linspace(current, target, steps + 1)[1:]
            options["dt"] = period
            if neutral:
                options["interpolate"] = "hold"
        else:
            saved = self.robot.saved(args.get("observation", "first"), active_episode=True)
            if ("ee_pose" in self.robot.action_types and self.robot.spec.get("kinematics", {}).get("ee_frames")
                    and "joint_position" in self.robot.action_types):
                kind, data = "ee_pose", self.pose_rows(args, saved=saved)
            elif args.get("targets"):
                raise ValueError("This environment supports return to saved joint positions only")
            else:
                kind = "joint_position"
                action = self.robot.action_types[kind]
                layout = action.get("layout", [])
                channels = self.gripper_channels(action)
                data = self.current_action(saved, action, channels)
                for column, value in self.gripper_values(args.get("grippers", {}), channels).items():
                    data[layout.index(column)] = value
        return kind, self.robot.rows(kind, data), options

    def projection(self, arguments):
        calibration, basis = {}, None
        depth = arguments.get("depth")
        if depth is None or arguments.get("observation") or arguments.get("camera"):
            observation, camera = self.robot.camera(arguments, ("last_depth/", "depth/"))
            basis = {"observation": observation["id"], "camera": camera}
            calibration = observation["calibration"].get(camera, {})
            if depth is None:
                channels = observation["resources"]
                depth = channels.get(f"last_depth/{camera}") or channels.get(f"depth/{camera}")
        if depth is None:
            raise ValueError("Provide depth or capture an RGB-D observation")
        metadata = self.resources.describe(depth)
        if basis is None and metadata.get("observation") and metadata.get("camera"):
            basis = {"observation": metadata["observation"], "camera": metadata["camera"]}
        calibration = {**metadata.get("calibration", {}), **calibration}
        intrinsic = arguments.get("intrinsic_cv", calibration.get("intrinsic_cv"))
        if intrinsic is None:
            raise ValueError("Supply the intrinsic_cv matrix for this observation")
        return Projection(
            self.resources.array(depth), intrinsic, arguments.get("extrinsic_cv", calibration.get("extrinsic_cv")),
            arguments.get("cam2world_gl", calibration.get("cam2world_gl")),
            scale=arguments.get("depth_scale", 0.001 if metadata.get("units") == "mm" else 1.0),
            invalid=arguments.get("invalid_values", metadata.get("invalid_values", [0])),
        ), basis

    def stereo_capture(self, observation, camera, declared, *, rig=False):
        parts = observation["resources"]
        meta = (observation["meta"].get("cameras") or {}).get(camera) or {}
        calibration = {
            "intrinsic_cv": meta.get("intrinsic_cv", declared.get("intrinsic_cv")),
            "frame": meta.get("frame") or ("world" if rig else declared["frame"]),
        }
        frame_axis = parts.get("frame_step") or parts.get("frame_time_s") or {}
        length = (frame_axis.get("shape") or [None])[0]
        fields = (("extrinsic_cv", {(3, 4), (4, 4)}), ("cam2world_gl", {(4, 4)}))
        for key, shapes in fields:
            if resource := parts.get(f"{key}/{camera}"):
                values = self.resources.array(resource)
                if (values.ndim == 3 and len(values) and values.shape[1:] in shapes
                        and length in (None, len(values)) and np.isfinite(values[-1]).all()):
                    calibration[key] = values[-1].tolist()
                    return calibration
        # The public per-camera metadata also describes the terminal image.
        calibration.update({key: meta[key] for key, _ in fields if meta.get(key) is not None})
        return calibration

    def stereo_measurement(self, args):
        observation = self.robot.saved(args.get("observation"))
        left, right = cameras = (args["left_camera"], args["right_camera"])
        pairs = stereo_camera_pairs(observation["spec"])
        pair = pairs.get(cameras)
        if pair is None and (right, left) in pairs:
            pair = pairs[(right, left)][::-1]
        if pair is None and self.repl and left != right and all(
            f"last/{camera}" in observation["resources"] for camera in cameras
        ):
            # A capture can supply calibration the startup spec did not advertise.
            pair = tuple(("capture", {"frame": "world"}) for _ in cameras)
        if pair is None:
            raise ValueError("Choose two cameras from a stereo pair declared in robot_spec")
        if any(f"last/{camera}" not in observation["resources"] for camera in cameras):
            raise ValueError("Capture both stereo cameras in the same observation")
        explicit = [args.get(f"{side}_calibration") for side in ("left", "right")]
        if any(explicit) and not all(explicit):
            raise ValueError("Provide calibration for both cameras in a shared frame")
        captured = [self.stereo_capture(observation, name, calibration, rig=kind == "rig")
                    for name, (kind, calibration) in zip(cameras, pair)]
        missing = [name for name, (kind, _), actual in zip(cameras, pair, captured)
                   if kind == "capture" and not _has_camera_pose(actual)]
        captured_rig = all(map(_calibrated, captured))
        calibrations, sources = [], set()
        for (kind, declared), actual, provided in zip(pair, captured, explicit):
            if provided is not None and kind != "capture":
                calibration, source = provided, "provided"
            elif kind == "capture" or (_calibrated(actual) and (kind != "rig" or captured_rig)):
                calibration, source = actual, "observation"
            else:
                calibration, source = declared, "public_spec"
            calibrations.append(calibration)
            sources.add(source)
        frame = next((camera["frame"] for camera in calibrations if camera.get("frame")), "world")
        options = {key: args[key] for key in ("min_ray_angle_deg", "max_reprojection_error_px") if key in args}
        value = stereo_triangulate(args["left_pixels"], args["right_pixels"], *calibrations, frame=frame, **options)
        basis = {"observation": observation["id"], "cameras": list(cameras),
                 "calibration_source": "_and_".join(sorted(sources))}
        if missing:
            value["reasons"] = ["missing_frame_extrinsics"] * len(value["points"])
            basis["missing_frame_extrinsics"] = missing
        return {**value, "basis": basis}

    def compute(self, name, args):
        order = args.get("quaternion_order", "wxyz")
        if name == "stereo_triangulate":
            return self.stereo_measurement(args)
        if name == "transform_pose":
            transform = pose_matrix(self.resources.array(args["transform"]), order)
            frame = np.linalg.inv(transform) if args.get("inverse") else transform
            pose = frame @ pose_matrix(self.resources.array(args["pose"]), order)
            if "tool_offset" in args:
                pose = pose @ pose_matrix(self.resources.array(args["tool_offset"]), order)
            return {"pose": matrix_pose(pose, order).tolist(), "matrix": pose.tolist(), "quaternion_order": order}
        if name == "generate_pose_path":
            poses = [self.resources.array(args["start"])]
            if "waypoints" in args:
                poses.extend(self.resources.load(args["waypoints"]))
            if "goal" in args:
                poses.append(self.resources.array(args["goal"]))
            path = pose_path(poses, args.get("steps", 20), order)
            return {"path": self.resources.save(path, "pose_path", quaternion_order=order),
                    "count": len(path), "start": path[0].tolist(), "end": path[-1].tolist()}
        if name == "fit_geometry":
            if args["kind"] == "components":
                return self.find_components(args)
            return fit(self.resources.array(args["points"]), args["kind"])
        projection, basis = self.projection(args)
        if name == "pixel_to_world":
            return {**projection.project(args["pixels"]), "basis": basis}
        mask = self.resources.array(args["mask"]) if "mask" in args else None
        return stored_cloud(self.resources, projection, mask, args.get("stride", 1), basis)

    def find_components(self, args):
        selection = dict(args)
        if "mask" in args:
            mask = self.resources.array(args["mask"])
        else:
            if "rgb" in args:
                rgb = self.resources.array(args["rgb"])
            else:
                observation, camera = self.robot.camera(args, ("last/",))
                rgb = self.resources.array(observation["resources"][f"last/{camera}"])
                if any(f"{channel}/{camera}" in observation["resources"] for channel in ("last_depth", "depth")):
                    selection.update(observation=observation["id"], camera=camera)
            if "rgb_min" not in args or "rgb_max" not in args or rgb.ndim != 3 or rgb.shape[2] != 3:
                raise ValueError("Provide a mask or an RGB image and two RGB bounds")
            mask = ((rgb >= args["rgb_min"]) & (rgb <= args["rgb_max"])).all(axis=2)
        projection = None
        if "depth" in selection or selection.get("observation") or selection.get("camera"):
            try:
                projection, _ = self.projection(selection)
            except ValueError:
                if "depth" in selection:
                    raise
        found = []
        for component, pixels in components(mask, args.get("min_pixels", 1)):
            if projection:
                points, valid = projection.unproject(pixels)
                count = int(valid.sum())
                component["valid_depth_pixels"] = count
                if count:
                    component.update(centre=np.median(points[valid], axis=0).tolist(),
                                     frame=projection.frame, units="m")
                if count >= 3:
                    component["geometry"] = fit(points[valid], "box")
            found.append(component)
        return {"components": found, "count": len(found)}
