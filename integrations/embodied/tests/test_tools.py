import base64
import hashlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace

import numpy as np
import pytest

from pi_embodied.balance import BALANCE_CHANNELS
from pi_embodied.client import RobotTools
from pi_embodied.geometry import stereo_camera, stereo_triangulate
from pi_embodied.proprioception import decode_humanoidbench
from pi_embodied.replay import load_observations, replay
from pi_embodied.resources import png
from pi_embodied.schemas import MATH, MOTION, TOOLS
from pi_embodied.servers import Handler, listen, tools_handler
from pi_embodied.wire import encode, pack


def call(tools, name, args=None, *, fails=False):
    reply = tools.call(name, args or {}, None)
    assert reply["isError"] == fails, reply
    return reply["value"]


def test_observation_geometry_grounding_and_pose_chain(efe):
    with efe() as (sim, robot, tools, _):
        sim.spec["action_types"]["skill"]["dtype"] = "values are rounded to 4 decimals; action_id must be a whole number 0-7"
        assert tools.available() == MATH | {"robot_spec"}
        spec = call(tools, "robot_spec")
        assert set(spec["supported_tools"]) == TOOLS.keys() - {"recall_ego", "stereo_triangulate"}
        assert "balance_hold_example" not in spec and "step_smooth_hint" not in spec
        assert call(tools, "robot_spec")["reused"]
        obs = tools.call("observe_rgbd", {}, None)
        assert not obs["isError"]
        original = obs["value"]["observation"]
        assert len(obs["images"]) == 1 and Path(obs["images"][0]["path"]).is_file()
        assert Path(obs["value"]["resources"]["last_depth/camera"]["path"]).suffix == ".npy"

        before = list(sim.calls)
        assert call(tools, "read_proprioception", {"group": "gripper_cmd"})["values"] == [0.8]
        data = call(tools, "read_proprioception", {"now": False})["values"]
        np.testing.assert_allclose(robot.resources.array(data), [[0.1, 0.2, 0.3, 0.8]])
        manifest = call(tools, "save_observation", {"name": "first"})["manifest"]
        assert {"image/camera", "last_depth/camera", "raw", "proprio"} <= json.loads(Path(manifest).read_text())["files"].keys()
        assert call(tools, "save_observation", {"name": "first"})["manifest"] == manifest
        point = call(tools, "pixel_to_world", {"pixels": [[1, 0], [0, 0], [200, 200]]})
        assert point["points"] == [[2, 0, 2], None, None] and point["frame"] == "world"
        camera = call(tools, "pixel_to_world", {"pixels": [[1, 0]], "depth": [[2, 2]],
                                               "intrinsic_cv": [[2, 0, 0], [0, 2, 0], [0, 0, 1]]})
        assert camera["points"] == [[1, 0, 2]] and camera["frame"] == "camera_cv"
        cloud = call(tools, "depth_to_pointcloud", {"stride": 2})
        assert cloud["count"] == 11 and robot.resources.array(cloud["pixels"]).shape == (11, 2)
        box = call(tools, "fit_geometry", {"kind": "box", "points": cloud["points"]["id"]})
        assert len(box["extent"]) == 3
        found = call(tools, "fit_geometry", {"kind": "components", "rgb_min": [200, 0, 0], "rgb_max": [255, 20, 20]})
        assert found["components"][0]["bbox"] == [0, 0, 8, 6]

        shifted = call(tools, "transform_pose", {"pose": [0, 0, 0, 1, 0, 0, 0], "transform": [1, 2, 3, 1, 0, 0, 0]})
        assert shifted["pose"] == [1, 2, 3, 1, 0, 0, 0]
        path = call(tools, "generate_pose_path", {
            "start": [0.1, 0.2, 0.3, 0, 0, 0, 1], "goal": [0.3, 0.4, 0.5, 0, 0, 1, 0],
            "steps": 3, "quaternion_order": "xyzw",
        })
        assert path["count"] == 3
        view = call(tools, "ground_feature", {"crop": [1, 1, 5, 4], "zoom": 2})
        chosen = call(tools, "ground_feature", {"view_ref": view["view_ref"], "points": [[2.5, 2.5]],
                                               "geometry": {"kind": "point"}, "segmentation": {"text": ""}})
        assert chosen["candidates"][0]["points"] == [[2, 2]]
        opening = call(tools, "ground_feature", {
            "observation": original, "points": [[2, 2]], "boundary": [[1, 1], [3, 1], [3, 3], [1, 3]],
            "geometry": {"kind": "opening"},
        })
        np.testing.assert_allclose(opening["candidates"][0]["geometry"]["points"][0]["point"], [3, 2, 2])
        roi = call(tools, "ground_object", {"bbox": [0, 0, 4, 4], "segment": False,
                                           "geometry": {"kind": "plane"}}, fails=True)
        assert roi["status"] == "partial" and "ROI" in roi["errors"][0]
        assert sim.calls == before

        fk = call(tools, "forward_kinematics", {"q": [0.25, 0.5, 0.75]})
        ik = call(tools, "solve_ik", {"targets": {
            "hand_tcp": {"reference": fk["result_ref"]["reference"], "pointer": "/poses/hand_tcp"},
        }})
        assert ik["ok"] and ik["q"] == [0.25, 0.5, 0.75]
        estimate = call(tools, "preview_action", {"operation": "execute_joint_trajectory",
                                                 "arguments": {"actions": [[0.5, 0.5, 0.5, 0.4]], "dt": 0.2}})
        assert estimate["planned_cost"]["control_steps"] == 2 and sim.step == 0
        moved = call(tools, "move_end_effector", {"path": path["path"]["id"], "frame": "hand_tcp"})
        assert moved["status"] == "completed" and moved["operation_id"]
        np.testing.assert_allclose(sim.calls[-1][2][-1], [0.3, 0.4, 0.5, 0, 0, 0, 1, 0.8], atol=1e-6)
        grip = {"commands": {"hand": 0.2}, "duration_s": 0.2, "request_id": "grip"}
        first_grip = call(tools, "gripper_control", grip)
        np.testing.assert_allclose(sim.calls[-1][2], [[0.3, 0.4, 0.5, 0.5], [0.3, 0.4, 0.5, 0.2]], atol=1e-6)
        total_calls = len(sim.calls)
        assert call(tools, "gripper_control", grip) == first_grip and len(sim.calls) == total_calls
        assert "different" in call(tools, "gripper_control", {**grip, "duration_s": 0.3}, fails=True)["error"]
        assert "gripper" in call(tools, "gripper_control", {"commands": {"j1": 0}}, fails=True)["error"]
        call(tools, "return_to_pose", {"observation": original})
        np.testing.assert_allclose(sim.q, [0.1, 0.2, 0.3, 0.2], atol=1e-6)
        call(tools, "execute_joint_trajectory", {"actions": [[0.123456789123, 0.2, 0.3, 0.4]]})
        assert sim.q[0] == 0.123456789123
        skill = call(tools, "submit_actions", {"action_type": "skill", "actions": [[1, 0]]})
        assert "pelvis_rise_m" not in skill["feedback"] and "actions_left" not in skill["feedback"]
        assert sim.calls[-1][1]["type"] == "skill"
        assert sim.calls[-1][2].dtype == np.dtype("float64")
        call(tools, "watch", {"seconds": 0.3})
        assert sim.calls[-1][0] == "/observe" and sim.step == 11


def test_native_lifecycle_and_uncertain_action_replay(efe):
    with efe(protocol="eai-standard/2.1") as (sim, robot, tools, _):
        del sim.spec["kinematics"]
        sim.spec["action_types"].pop("ee_pose")
        names = set(call(tools, "robot_spec")["supported_tools"])
        assert not {"move_end_effector", "solve_ik", "forward_kinematics"} & names
        first = call(tools, "observe_rgbd", {"depth": True})["observation"]
        assert sim.calls[-1][1]["include_depth"] is True and "depth" not in sim.calls[-1][1]
        robot.exchange("POST", "/reset", encode({}), "application/json")
        assert call(tools, "read_proprioception", {"observation": first})["observation"] == first
        assert "different episode" in call(tools, "return_to_pose", {"observation": first}, fails=True)["error"]
        sim.failed_submit = True
        args = {"actions": [[0.1, 0.2, 0.3, 0.4]], "request_id": "failed"}
        assert call(tools, "execute_joint_trajectory", args, fails=True)["status"] == "unknown"
        sim.failed_submit = False
        assert call(tools, "execute_joint_trajectory", args, fails=True)["status"] == "unknown"
        assert sum(path == "/submit" for path, _, _ in sim.calls) == 1
        robot.exchange("POST", "/finish", encode({}), "application/json")
        assert robot.terminal and robot.state["reason"] == "finished"


def test_saved_depth_uses_calibration_from_the_captured_frame(efe):
    with efe() as (sim, _, tools, _):
        sim.calibration_in_frames = True
        sim.spec["cameras"]["camera"]["intrinsic_cv"] = sim.calibration["intrinsic_cv"]
        call(tools, "robot_spec")
        saved = call(tools, "observe_rgbd")
        depth = saved["resources"]["last_depth/camera"]
        projected = call(tools, "pixel_to_world", {"pixels": [[1, 0]], "depth": depth["id"]})
        assert projected["points"] == [[2, 0, 2]]
        assert projected["frame"] == "world"
        assert projected["basis"] == {"camera": "camera", "observation": saved["observation"]}


@pytest.mark.parametrize(("command_field", "grip_kind"), [("cmd_{}", "grip"), ("{}_cmd", "absolute")])
def test_mobile_gripper_holds_targets_and_does_not_repeat_velocity(efe, monkeypatch, command_field, grip_kind):
    with efe(protocol="eai-standard/2.1") as (sim, _, tools, _):
        layout = [*(f"arm_joint{index}" for index in range(1, 8)),
                  "grip", "base_x", "base_y", "base_yaw", "torso", "hybrid_mode"]
        command = [0.1, -0.6, 0.03, -2, 0.7, 1.1, -0.2, -1, 0.6, -0.25, 0.35, 0.5, 1]
        sim.spec.update(control_dt=0.05, proprio_layout=[command_field.format(name) for name in layout])
        sim.spec["action_types"]["joint_position"] = {
            "dim": 13, "layout": layout, "kinds": ["absolute"] * 7 + [grip_kind] + ["delta"] * 4 + ["mode"],
            "parts": {"right": [0, 7], "right_gripper": [7, 8], "base": [8, 11],
                      "torso": [11, 12], "hybrid_mode": [12, 13]},
        }
        sim.q = command
        spec = call(tools, "robot_spec")
        assert "gripper_control" in spec["supported_tools"]
        call(tools, "observe_rgbd", {"cameras": []})
        args = {"commands": {"right_gripper": 1}, "duration_s": 0.10, "request_id": "grip-only", "cameras": []}
        reply = call(tools, "gripper_control", args)
        with listen(tools_handler(tools, "fixture-token")) as url:
            monkeypatch.setenv("PI_EMBODIED_TOOLS_URL", url)
            monkeypatch.setenv("PI_EMBODIED_TOOLS_TOKEN", "fixture-token")
            native = RobotTools().call("gripper_control", args)
        assert not native["isError"] and native["value"] == reply
        submissions = [(metadata, rows) for path, metadata, rows in sim.calls if path == "/submit"]
        assert len(submissions) == 1
        metadata, rows = submissions[0]
        assert metadata["interpolate"] == "hold" and rows.shape == (2, 13)
        np.testing.assert_allclose(rows, [[*command[:7], grip, 0, 0, 0, 0, 1] for grip in (0, 1)])


def test_ground_object_grasp_measures_top_and_marks_ambiguous_axes(efe):
    with efe() as (sim, robot, tools, _):
        sim.spec["world"]["up"] = "+z"
        call(tools, "robot_spec")
        image_size = 100
        height, camera_z, focal = 0.8, 2, 200
        depth = np.full((image_size, image_size), camera_z - height, dtype=np.float32)
        centre = image_size / 2
        cam2world_gl = np.eye(4)
        cam2world_gl[2, 3] = camera_z
        meta = {"cameras": {"camera": {"intrinsic_cv": [[focal, 0, centre], [0, focal, centre], [0, 0, 1]],
                                       "cam2world_gl": cam2world_gl.tolist()}}}
        saved = robot.remember("mask-observe", b"", meta, {
            "last/camera": ("array", np.zeros((image_size, image_size, 3), dtype=np.uint8)),
            "last_depth/camera": ("array", depth),
        }, robot.episode)
        args = {"observation": saved["id"], "camera": "camera"}
        origin = call(tools, "ground_object", {**args, "bbox": [0, 0, image_size, image_size],
                                               "segment": False})["origin"]
        y, x = (np.indices(depth.shape) - centre) * (camera_z - height) / focal
        theta = np.deg2rad(33)
        major = np.array([np.cos(theta), np.sin(theta), 0])
        major_coordinate = x * major[0] - y * major[1]
        minor_coordinate = -x * major[1] - y * major[0]
        rectangular = (np.abs(major_coordinate) < 0.15) & (np.abs(minor_coordinate) < 0.055)
        near_square = (np.abs(major_coordinate) < 0.063) & (np.abs(minor_coordinate) < 0.059)
        round_top = x * x + y * y < 0.08 ** 2
        before = list(sim.calls)
        for mask, status in ((rectangular, "estimated"), (near_square, "ambiguous"), (round_top, "ambiguous")):
            mask_ref = robot.resources.save(mask, "test-mask", grounding_kind="mask", origin=origin)
            result = call(tools, "ground_object", {**args, "mask_ref": mask_ref["id"], "geometry": {"kind": "grasp"}})
            geometry = result["candidates"][0]["geometry"]
            assert geometry["status"] == status and geometry["frame"] == "world" and geometry["units"] == "m"
            assert geometry["top_surface"]["height_m"] == pytest.approx(height, abs=1e-5)
            if status == "estimated":
                assert abs(np.dot(geometry["major_axis"], major)) > np.cos(np.deg2rad(2))
                yaws = geometry["grasp_yaw_candidates_rad"]
                assert len(yaws) == 2 and abs(yaws[0] - yaws[1]) == pytest.approx(np.pi)
                assert abs(geometry["major_axis"][0] * np.cos(yaws[0]) +
                           geometry["major_axis"][1] * np.sin(yaws[0])) < 1e-6
            else:
                assert not geometry["grasp_yaw_candidates_rad"] and geometry["major_axis"] is None
        assert sim.calls == before


def test_humanoidbench_stereo_uses_one_saved_observation_and_shared_geometry(efe):
    with efe(cameras=2) as (sim, robot, tools, _):
        left, right = sim.cameras
        rig_frame = "pelvis (x forward, y left, z up), every joint at 0"
        for name, y in zip(sim.cameras, (0.03, -0.03)):
            sim.spec["cameras"][name].update(
                mounted="head", fovy_deg=90, hw=[6, 8],
                pose={"frame": rig_frame, "position_m": [0, y, 0],
                      "right": [0, -1, 0], "up": [0, 0, 1], "forward": [1, 0, 0]},
            )
        sim.spec["simulator"] = "humanoidbench"
        sim.calibration = {}
        assert call(tools, "robot_spec")["stereo_camera_pairs"] == [[left, right]]
        obs = call(tools, "observe_rgbd")["observation"]
        before = len(sim.calls)
        args = {"observation": obs, "left_camera": left, "right_camera": right,
                "left_pixels": [[3.65, 2.5], [3.5, 2.5]], "right_pixels": [[3.35, 2.5], [3.5, 2.5]]}
        reply = tools.call("stereo_triangulate", args, None)
        assert not reply["isError"] and not reply["images"]
        value = reply["value"]
        assert value["basis"] == {"observation": obs, "cameras": [left, right], "calibration_source": "public_spec"}
        assert value["valid"] == [True, False] and value["reasons"] == [None, "low_disparity"]
        np.testing.assert_allclose(value["points"][0], [0.6, 0, 0], atol=1e-10)
        assert value["points"][1] is None and max(value["reprojection_error_px"][0]) < 1e-10
        cameras = [stereo_camera(sim.spec["cameras"][name]) for name in (left, right)]
        python = stereo_triangulate(args["left_pixels"], args["right_pixels"], *cameras, frame=rig_frame)
        assert all(value[key] == expected for key, expected in python.items())
        assert value["frame"] == rig_frame
        assert robot.resources.load(value["result_ref"])["points"] == value["points"]
        missing = call(tools, "stereo_triangulate", {
            **args, "left_calibration": cameras[0], "right_calibration": {"intrinsic_cv": cameras[1]["intrinsic_cv"]},
        })
        assert missing["reasons"] == ["missing_calibration", "missing_calibration"]
        assert len(sim.calls) == before

        single = call(tools, "observe_rgbd", {"cameras": [left]})["observation"]
        failure = call(tools, "stereo_triangulate", {**args, "observation": single}, fails=True)
        assert "same observation" in failure["error"]


@pytest.mark.parametrize("pose_part", ["extrinsic_cv", "cam2world_gl"])
def test_stereo_pair_discovery_and_terminal_moving_camera_calibration(efe, pose_part):
    with efe(protocol="eai-standard/2.2") as (sim, robot, tools, _):
        left, right = "fixed", "wrist"
        intrinsic = [[10, 0, 3.5], [0, 10, 2.5], [0, 0, 1]]
        camera_to_world_gl = np.diag([1, -1, -1, 1])
        stale = [[1, 0, 0, -0.4], [0, 1, 0, 0], [0, 0, 1, 0]]
        terminal = [[1, 0, 0, -0.2], [0, 1, 0, 0], [0, 0, 1, 0]]
        sim.spec["cameras"] = {
            left: {"rgb": True, "intrinsic_cv": intrinsic,
                   "mount": {"type": "static", "cam2world_gl": camera_to_world_gl.tolist()}},
            right: {"rgb": True, "intrinsic_cv": intrinsic, "calibration_in_obs": False,
                    "mount": {"type": "link", "link": "arm_tip"}, "extrinsic_cv": stale},
            "uncalibrated": {"rgb": True, "depth": True},
            "other_frame": {"rgb": True, "intrinsic_cv": intrinsic, "extrinsic_cv": terminal, "frame": "local"},
        }
        spec = call(tools, "robot_spec")
        assert spec["stereo_camera_pairs"] == [[left, right]]
        assert "stereo_triangulate" in spec["supported_tools"]
        before = list(sim.calls)
        frame = np.zeros((6, 8, 3), dtype=np.uint8)
        parts = {f"last/{camera}": ("array", frame) for camera in (left, right)}
        parts["frame_step"] = ("array", np.array([1, 2]))
        if pose_part == "cam2world_gl":
            poses = [np.linalg.inv(np.vstack((pose, [0, 0, 0, 1]))) @ camera_to_world_gl for pose in (stale, terminal)]
        else:
            poses = [stale, terminal]
        args = {"left_camera": left, "right_camera": right,
                "left_pixels": [[4, 2.5], [3.5, 2.5]], "right_pixels": [[3, 2.5], [3.5, 2.5]]}
        saved = robot.remember("with-pose", b"", {},
                               {**parts, f"{pose_part}/{right}": ("array", np.array(poses))}, robot.episode)
        value = call(tools, "stereo_triangulate", {**args, "observation": saved["id"]})
        expected = stereo_triangulate(
            args["left_pixels"], args["right_pixels"],
            {"intrinsic_cv": intrinsic, "cam2world_gl": camera_to_world_gl},
            {"intrinsic_cv": intrinsic, pose_part: poses[-1]},
        )
        assert all(value[key] == item for key, item in expected.items())
        np.testing.assert_allclose(value["points"][0], [0.1, 0, 2], atol=1e-10)
        assert value["reasons"] == [None, "low_disparity"]
        assert value["basis"]["calibration_source"] == "observation_and_public_spec"

        for missing_parts in (parts, {**parts, f"{pose_part}/{right}": ("array", np.array(poses[:1]))}):
            missing = robot.remember("without-pose", b"", {}, missing_parts, robot.episode)
            args["observation"] = missing["id"]
            value = call(tools, "stereo_triangulate", args)
            assert value["points"] == [None, None] and value["valid"] == [False, False]
            assert value["reasons"] == ["missing_frame_extrinsics"] * 2
            assert value["basis"]["missing_frame_extrinsics"] == [right]
        assert sim.calls == before


def test_balance_example_keeps_support_feedback_when_arm_policy_changes(efe, monkeypatch):
    joints = [*BALANCE_CHANNELS, "left_shoulder_pitch"]
    links = [name + "_link" for name in joints]
    layout = [*joints, "finger_tendon"]
    imu = [f"imu_{kind}_{axis}" for kind in ("gyro", "gravity") for axis in "xyz"]
    feet = {"left_ankle_link": [[-0.10, 0.07, -1.0], [0.10, 0.13, -0.91]],
            "right_ankle_link": [[-0.10, -0.13, -1.0], [0.10, -0.07, -0.91]]}
    with efe(protocol="eai-standard/2.3", mode="realtime") as (sim, _, tools, _):
        sim.spec.update(
            simulator="humanoidbench", control_dt=0.02,
            proprio_layout=[*(f"{name}_pos" for name in joints), *imu],
            proprio={"joints": joints, "axis": [[0, 0, 1], [1, 0, 0], *([[0, 1, 0]] * 3)] * 2 + [[0, 1, 0]],
                     "position_m": [[0, 0, 0]] * len(joints)},
            imu={"frame": "pelvis: x forward, y left, z up"},
            links={"names": ["pelvis", *links],
                   "parent": [None, "pelvis", *links[:4], "pelvis", *links[5:9], "pelvis"],
                   "com_m": [[0, 0, 0]] * (len(links) + 1),
                   "mass_kg": [10, *([0] * len(links))], "feet": feet},
        )
        sim.spec["action_types"]["joint_position"] = {
            "dim": len(layout), "layout": layout, "range_rad": [[-1, 1]] * len(layout),
        }
        examples = call(tools, "robot_spec")
    monkeypatch.setitem(sys.modules, "rcb_client", SimpleNamespace(EpisodeOver=RuntimeError))
    namespace = {}
    exec(compile(examples["balance_hold_example"], "<Double support example>", "exec"), namespace)
    for goal in (0.4, -0.2):
        submitted, observed = [], []

        def observation(step, shoulder, gyro_y):
            now = [0] * len(BALANCE_CHANNELS) + [shoulder, 0, gyro_y, 0, 0, 0, -1]
            return SimpleNamespace(meta={"control_steps": step, "done": False, "proprio": {"now": now}})

        def get_obs(**kwargs):
            observed.append(kwargs)
            return observation(1, 0.2, 0.8) if "seconds" in kwargs else observation(0, 0, 0)

        def submit(kind, row, **kwargs):
            assert kind == "joint_position" and row.shape == (1, len(layout)) and "at" not in kwargs
            submitted.append(row[0].copy())
            return observation(0, 0, 0) if len(submitted) == 1 else observation(2, 0.2, 0.8)

        client = SimpleNamespace(spec=lambda: sim.spec, get_obs=get_obs, submit=submit)
        reference = np.zeros(len(layout))
        reference[-1] = 0.35
        namespace["move_arms"](client, reference, {"left_shoulder_pitch": goal}, steps=2)
        first, next_row = submitted
        ankles = [layout.index(f"{side}_ankle") for side in ("left", "right")]
        assert observed[-1]["seconds"] == 0.02
        np.testing.assert_allclose(first[ankles], [0, 0])
        np.testing.assert_allclose(next_row[ankles], [0.064, 0.064])
        assert first[-2] == pytest.approx(0.10 * goal)
        assert next_row[-2] == pytest.approx(0.9 * 0.2 + 0.1 * goal)
        assert first[-1] == next_row[-1] == reference[-1]


def test_humanoidbench_feedback_from_saved_layout_and_native_targets(efe):
    with efe() as (sim, robot, tools, _):
        sim.spec.pop("proprio_groups")
        sim.spec.update(
            simulator="humanoidbench",
            proprio={"joints": ["hip", "knee"]},
            imu={"frame": "pelvis"},
            proprio_layout=["knee_vel", "imu_gravity_z", "hip_pos", "imu_gravity_x", "imu_gyro_y",
                            "imu_gravity_y", "knee_pos"],
        )
        sim.spec["action_types"]["joint_position"].update(
            dim=2, layout=["knee", "hip"], range_rad=[[-2, 0], [0, 2]],
            dtype="float32: the simulator applies each target as a 32-bit float",
        )
        sim.q = [0.4, -1, -0.3, 0, 0.2, 0, 0.2]
        call(tools, "robot_spec")
        assert robot.rows("joint_position", [[-1, 0]]).dtype == np.dtype("float32")
        before = call(tools, "observe_rgbd")["observation"]
        sim.q = [0.4, -(3 ** 0.5) / 2, -0.3, 0.5, 0.2, 0, 0.2]
        after = call(tools, "observe_rgbd")["observation"]
        sim.q[1] = None
        incomplete = call(tools, "observe_rgbd")["observation"]
        upstream_calls = len(sim.calls)

        state = call(tools, "read_proprioception", {
            "observation": before, "joint_position_target": [[-1, 0]],
        })
        assert state["groups"] == {} and state["values"][2] == -0.3
        assert state["imu"] == {"frame": "pelvis", "gyro_rad_s": [None, 0.2, None],
                                "gravity": [0, 0, -1], "tilt_rad": 0}
        assert state["joints"]["hip"] == {"position_rad": -0.3, "velocity_rad_s": None,
                                           "target_rad": 1.0, "target_minus_position_rad": 1.3}
        assert state["joints"]["knee"]["velocity_rad_s"] == 0.4
        assert state["joints"]["knee"]["target_minus_position_rad"] == pytest.approx(-2.2)
        assert decode_humanoidbench(robot.spec, robot.saved(before)["meta"], [[-1, 0]]) == {
            name: state[name] for name in ("joints", "imu")
        }
        tilted = call(tools, "read_proprioception", {"observation": after})
        assert np.degrees(tilted["imu"]["tilt_rad"]) == pytest.approx(30)
        unavailable = call(tools, "read_proprioception", {"observation": incomplete})
        assert unavailable["imu"]["gravity"] == [0.5, 0, None] and unavailable["imu"]["tilt_rad"] is None
        assert len(sim.calls) == upstream_calls


def test_humanclaw_skill_feedback_requires_an_ego_frame(efe):
    with efe(protocol="eai-standard/2.1") as (sim, _, tools, _):
        sim.cameras = ["ego"]
        sim.spec.update(cameras={"ego": {"rgb": True}}, default_cameras=sim.cameras,
                        proprio_layout=["actions_left", "pelvis_rise_m"])
        sim.q = [98]
        call(tools, "robot_spec")
        action = {"action_type": "skill", "actions": [[4, 0.5]], "video": "none"}
        reply = tools.call("submit_actions", {**action, "cameras": ["ego"]}, None)
        assert not reply["isError"]
        with_ego = reply["value"]
        assert with_ego["feedback"]["actions_left"] == 98 and with_ego["feedback"]["pelvis_rise_m"] is None
        summary = json.loads(reply["modelText"])
        assert summary["feedback"]["pelvis_rise_m"] == {"previous": None, "current": None, "delta_cm": None}
        assert summary["executed_skill"] == {"count": 1, "rows": [[4, 0.5]]}
        no_ego = tools.call("submit_actions", {**action, "cameras": []}, None)
        assert "modelText" not in no_ego
        without_ego = no_ego["value"]
        assert "actions_left" not in without_ego["feedback"] and "pelvis_rise_m" not in without_ego["feedback"]


def test_submit_actions_schema_rejects_invalid_data_before_native_calls(efe, tmp_path):
    with efe() as (sim, robot, tools, _):
        sim.spec["action_types"]["joint_position"]["dtype"] = "float32"
        call(tools, "robot_spec")
        args = {"action_type": "joint_position", "cameras": []}
        path = tmp_path / "scalar.json"
        path.write_text("4")
        for invalid in (4, [], [[]], [[1, 2], 3], [True] * 4, [1] * 3, [1e100] * 4, str(path),
                        {"pointer": "/rows"}, {"reference": "resource:unknown", "pointer": "/rows"}):
            before = len(sim.calls)
            failed = call(tools, "submit_actions", {**args, "actions": invalid}, fails=True)
            assert failed["status"] == "not_started"
            assert len(sim.calls) == before
            if invalid == 4:
                assert "actions:" in failed["error"]

        row = [0.25, 0.5, 0.75, 0.0]
        resource = robot.resources.save({"rows": [row]}, "rows")
        for valid in (row, [row], {"reference": resource["id"], "pointer": "/rows"}):
            before = len(sim.calls)
            assert call(tools, "submit_actions", {**args, "actions": valid})["status"] == "completed"
            assert len(sim.calls) == before + 1 and sim.calls[-1][0] == "/submit"
            np.testing.assert_array_equal(sim.calls[-1][2], [row])


def test_recall_ego_compares_saved_frames_and_native_skills_without_observing(efe):
    with efe(protocol="eai-standard/2.1") as (sim, robot, tools, _):
        sim.cameras = ["ego"]
        sim.spec.update(cameras={"ego": {"rgb": True}}, default_cameras=sim.cameras,
                        proprio_layout=["actions_left", "pelvis_rise_m"])
        sim.spec["action_types"]["skill"]["actions"] = {"1": "step; distance", "4": "sit; height"}
        sim.q = [20, 0.0]
        call(tools, "robot_spec")
        first = call(tools, "observe_rgbd", {"cameras": ["ego"]})
        tagged = tools.call("recall_ego", {"label": "junction"}, None)
        assert not tagged["images"] and not tagged["isError"]

        sim.q = [19, -0.03]
        _, movement = robot.exchange("POST", "/submit",
                                     pack({"type": "skill", "cameras": []}, np.array([[1., 0.3]])),
                                     "application/x-rcb1")
        sim.q = [18, -0.2]
        last = call(tools, "submit_actions", {"action_type": "skill", "actions": [4, 0.4], "cameras": ["ego"]})
        before = list(sim.calls)
        reply = tools.call("recall_ego", {"reference": "junction", "images": "both"}, None)
        assert not reply["isError"] and len(reply["images"]) == 2
        value = reply["value"]
        assert value["earlier"]["observation"] == first["observation"]
        assert value["current"]["observation"] == last["observation"]
        assert value["labels"] == {"junction": first["observation"]}
        walked, sat = value["actions"]
        assert walked["observation"] == movement["observation"]
        assert walked["executed_skill"] == {"count": 1, "rows": [[1, 0.3]], "names": {"1": "step"}}
        assert sat["feedback"] == {"actions_left": 18, "pelvis_rise_m": -0.2}
        args = {"reference": value["earlier"]["image"]["resource"]}
        assert len(tools.call("recall_ego", args, None)["images"]) == 1
        assert call(tools, "recall_ego", {"label": "junction"}, fails=True)["status"] == "not_started"
        assert sim.calls == before


def test_sit_review_keeps_batch_measurements_and_body_only_receipts(efe, monkeypatch):
    with efe(protocol="eai-standard/2.1") as (sim, robot, tools, _):
        sim.spec.update(cameras={"ego": {"rgb": True}}, proprio_layout=["actions_left", "pelvis_rise_m"])
        sim.spec["action_types"]["skill"].update(
            units="one row is one control step",
            actions={"2": "turn in place; degrees", "4": "sit down; target pelvis height in m", "5": "step back; m"},
        )
        sim.q = [20, 0]
        call(tools, "robot_spec")
        seat = call(tools, "observe_rgbd", {"cameras": ["ego"]})["observation"]
        call(tools, "recall_ego", {"label": "target seat", "role": "target"})

        sim.q = [19, 0]
        call(tools, "submit_actions", {"action_type": "skill", "actions": [2, 120], "cameras": []})
        sim.q = [16, -0.15]
        mixed = call(tools, "submit_actions", {
            "action_type": "skill", "actions": [[5, 0.20], [4, 0.45], [4, 0.42]], "cameras": ["ego"],
        })
        sim.q = [15, -0.16]
        _, last = robot.exchange("POST", "/submit", pack({"type": "skill", "cameras": []}, np.array([[4., .40]])),
                                 "application/x-rcb1")
        end = last["observation"]
        before = list(sim.calls)
        args = {"mode": "sit_attempts", "current": end}
        result = call(tools, "recall_ego", args)
        assert result["earlier"]["observation"] == seat and result["reference"] == "target seat"
        assert result["current"]["observation"] == mixed["observation"] and result["through"]["observation"] == end
        assert result["target_contact"] == "unknown"
        assert [(action["skill"], action["command_value"], action["unit"]) for action in result["movement"]] == [
            ("turn in place", 120, "deg"), ("step back", 0.20, "m")]
        first, second = result["attempts"]
        assert [(sit["requested_height_m"], sit["row_index"]) for sit in first["sits"]] == [(0.45, 1), (0.42, 2)]
        assert first["execution_attribution"] == "request_aggregate"
        assert first["body_changes"]["pelvis_rise_m"]["delta_cm"] == -15
        assert first["ego"]["resource"] == result["current"]["image"]["resource"]
        assert second["sits"][0]["requested_height_m"] == 0.40 and second["execution_attribution"] == "single_sit"
        assert second["body_changes"]["pelvis_rise_m"]["delta_cm"] == -1 and "ego" not in second

        with listen(tools_handler(tools, "test-token")) as url:
            monkeypatch.setenv("PI_EMBODIED_TOOLS_URL", url)
            monkeypatch.setenv("PI_EMBODIED_TOOLS_TOKEN", "test-token")
            native = RobotTools().call("recall_ego", args)
        assert native["value"] == result and native["images"] == [] and not native["isError"]
        reply = tools.call("recall_ego", {**args, "reference": seat, "images": "both"}, None)
        assert [image["path"] for image in reply["images"]] == [
            result["earlier"]["image"]["path"], result["current"]["image"]["path"]]
        assert sim.calls == before


def test_landmark_retrieval_preserves_competing_views_and_route_notes(efe):
    with efe(protocol="eai-standard/2.1") as (sim, robot, tools, _):
        sim.spec.update(cameras={"ego": {"rgb": True}}, proprio_layout=["actions_left", "pelvis_rise_m"])
        call(tools, "robot_spec")
        doorway = np.full((48, 48, 3), [117, 95, 73], dtype=np.uint8)
        doorway[8:42, 15:32] = [26, 32, 40]
        doorway[34:39, 7:13] = [205, 175, 117]

        def capture(step, rgb):
            return robot.remember(str(step), b"", {"control_steps": step, "proprio": {"now": [20, 0]}},
                                  {"last/ego": ("array", rgb)}, robot.episode)

        hall = capture(1, doorway)
        call(tools, "recall_ego", {"label": "hall", "role": "landmark",
                                  "landmark": {"doorway": "wide doorway", "tried_exit": "left passage"}})
        call(tools, "recall_ego", {"label": "hall", "reference": hall["id"], "landmark": {"obstacle": "stool"}})
        call(tools, "recall_ego", {"label": "approach", "reference": hall["id"], "role": "target",
                                  "landmark": {"approach_side": "cabinet side"}})
        capture(2, np.flipud(255 - doorway))
        call(tools, "recall_ego", {"label": "different junction"})
        other = capture(3, doorway)
        call(tools, "recall_ego", {"label": "similar doorway", "role": "landmark"})
        current = capture(4, np.roll(doorway, 1, axis=1))
        call(tools, "recall_ego", {"label": "current doorway"})
        capture(5, doorway)
        call(tools, "recall_ego", {"label": "later doorway"})

        before = list(sim.calls)
        args = {"mode": "landmarks", "current": current["id"], "limit": 2}
        result = tools.call("recall_ego", args, None)
        assert not result["isError"] and not result["images"]
        value = result["value"]
        assert value["current"]["observation"] == current["id"]
        matches = {item["view"]["observation"]: item for item in value["candidates"]}
        assert set(matches) == {hall["id"], other["id"]}
        for item in matches.values():
            assert item["match"]["status"] == "ambiguous" and item["match"]["edge_similarity"] > 0.9
        candidate = matches[hall["id"]]
        assert candidate["view"]["image"]["resource"] == hall["resources"]["image/ego"]["id"]
        assert candidate["annotations"] == [
            {"label": "hall", "role": "landmark",
             "landmark": {"doorway": "wide doorway", "tried_exit": "left passage", "obstacle": "stool"}},
            {"label": "approach", "role": "target", "landmark": {"approach_side": "cabinet side"}},
        ]
        assert len(tools.call("recall_ego", {**args, "images": "both"}, None)["images"]) == 3
        assert sim.calls == before


def test_skill_action_feedback_pairs_executed_turns_and_related_interactions(efe):
    with efe(protocol="eai-standard/2.1") as (sim, _, tools, _):
        sim.cameras = ["ego"]
        sim.spec.update(cameras={"ego": {"rgb": True}}, default_cameras=sim.cameras,
                        proprio_layout=["actions_left", "pelvis_rise_m"])
        sim.spec["action_types"]["skill"]["actions"] = {
            "0": "walk forward; value in m", "3": "turn in place; value in signed degrees",
            "7": "sit down; value in m",
        }
        sim.q = [10, 0.0]
        call(tools, "robot_spec")
        first = call(tools, "observe_rgbd", {"cameras": ["ego"]})
        call(tools, "recall_ego", {"label": "seat", "role": "target"})

        def action(rows):
            return tools.call("submit_actions", {"action_type": "skill", "actions": rows, "cameras": ["ego"]}, None)

        walk = action([[0, 0.4]])
        assert len(walk["images"]) == 1 and "ego_comparison" not in walk["value"]
        sim.q = [8, 0.01]
        turn = action([[3, 100], [3, 60]])
        assert len(turn["images"]) == 2
        paired = json.loads(turn["modelText"])["ego_comparison"]
        assert paired["trigger"] == "large_turn" and paired["reference_label"] == "seat"
        assert paired["reference"]["observation"] == first["observation"]
        assert paired["current"]["observation"] == turn["value"]["observation"]
        assert paired["actions"][0]["motion"] == [
            {"kind": "translation", "skill": "walk forward", "command_value": 0.4, "unit": "m"},
        ]
        assert [entry["command_value"] for entry in paired["actions"][1]["motion"]] == [100, 60]
        assert turn["images"][0]["path"] == paired["reference"]["image"]["path"]
        assert turn["images"][1]["path"] == paired["current"]["image"]["path"]

        sim.q = [7, -0.16]
        sit = action([[7, 0.45]])["value"]["ego_comparison"]
        assert sit["trigger"] == "first_interaction_after_turn"
        assert sit["body_change"]["pelvis_rise_m"]["delta_cm"] == -16
        repeated = action([[7, 0.4]])
        assert repeated["value"]["ego_comparison"]["trigger"] == "repeated_interaction"
        assert len(repeated["images"]) == 2
        assert [path for path, _, _ in sim.calls] == ["/spec", "/observe", *["/submit"] * 4]


def test_realtime_hints_follow_the_public_spec_and_preserve_motion_schema(efe):
    old_at = dict(MOTION["at"])
    with efe(protocol="eai-standard/2.3", mode="realtime") as (sim, _, tools, _):
        sim.spec["simulator"] = "humanoidbench"
        value = call(tools, "robot_spec")
        assert 'run_episode("gen.py", params="params.json")' in value["realtime_run_command"]
        assert "walk_feedback" in value["realtime_example"]
        assert "pi_embodied.replay import" in value["realtime_replay_example"]
        assert 'compare_to=report["record"]' in value["realtime_replay_example"]
        for tool in tools.definitions():
            if tool["name"] == "robot_spec":
                assert value["realtime_run_command"] in tool["description"]
                assert 'RobotTools().call("robot_spec")' in tool["description"]
                assert "realtime_replay_example" in tool["description"]
            if at := tool["inputSchema"]["properties"].get("at"):
                assert "Omit at to schedule from the next control step" in at["description"]
        reply = call(tools, "execute_joint_trajectory", {"actions": [[0.1, 0.2, 0.3, 0.8]], "cameras": []})
        assert reply["status"] == "scheduled" and "at" not in sim.calls[-1][1]
        assert MOTION["at"] == old_at

    with efe(protocol="eai-standard/2.1") as (sim, _, tools, _):
        sim.spec["simulator"] = "humanoidbench"
        spec = call(tools, "robot_spec")
        assert "realtime_example" not in spec and "realtime_run_command" not in spec
        assert "realtime_replay_example" not in spec
        assert "compose_action" in spec["episode_example"]
        assert "compare_recorded_actions" in spec["episode_replay_example"]
        for tool in tools.definitions():
            assert "realtime_example" not in tool["description"]
            assert "realtime_replay_example" not in tool["description"]
            if tool["name"] == "robot_spec":
                assert "run_episode" in tool["description"]
            if at := tool["inputSchema"]["properties"].get("at"):
                assert at == old_at


def test_walk_example_replays_the_online_policy_without_new_calls(efe, tmp_path, monkeypatch):
    with efe(protocol="eai-standard/2.3", mode="realtime") as (sim, _, tools, _):
        sim.spec["simulator"] = "humanoidbench"
        examples = call(tools, "robot_spec")

    monkeypatch.setitem(sys.modules, "rcb_client", SimpleNamespace(EpisodeOver=RuntimeError))
    params = tmp_path / "archived.json"
    params.write_text(json.dumps({
        "small_step_speed_m_s": 0.12, "target_speed_m_s": 0.4, "speed_increment_m_s": 0.05,
        "velocity_gain_s": 0.5, "tilt_limit_rad": 0.2, "gyro_limit_rad_s": 0.5,
    }))
    monkeypatch.setenv("PI_EMBODIED_PARAMS", str(params))
    monkeypatch.setenv("PI_EMBODIED_RUN_DIR", str(tmp_path))
    layout = [f"imu_{field}_{axis}" for field in ("gyro", "gravity") for axis in "xyz"]
    spec = {"proprio_layout": [*layout, "sample"], "control_dt": 0.02,
            "timing": {"wall_s_per_control_step": 0.02}, "cameras": {},
            "action_types": {"joint_position": {"layout": ["support_hip", "swing_hip"],
                                                "lower": [-1, -1], "upper": [1, 1]}}}
    steps = iter([1, 2, 3, 4, 5, 6, 10, 11])
    actions = []
    resets = []

    def observation(step):
        return SimpleNamespace(meta={"control_steps": step, "done": step == 11, "plan_end_step": step + 2,
                                     "late_steps": 0, "proprio": {"now": [0, 0, 0, 0, 0, -1, step]}})

    def submit(kind, rows, **options):
        assert kind == "joint_position" and options == {"cameras": []}
        assert rows.shape == (2, 2)
        actions.append(rows.copy())
        return observation(next(steps))

    def reset(**_):
        resets.append(0)
        return observation(0)

    def estimate(p, gyro, gravity, state, elapsed):
        step = p["sample"]
        return {"support": "left", "velocity_xy_m_s": [0.07 if step == 1 else 0.17, 0],
                "swing_sole_m": [0, 0, 0], "transferred": step in (1, 4, 6),
                "touchdown": step in (3, 5), "double_support": step in (0, 3, 5)}

    def swing(row, state, speed, dx, vy, elapsed):
        landing_x = float(np.clip(0.1 + dx, 0.0, 0.2))
        return [row[0], landing_x], [landing_x, 0.04]

    robot = SimpleNamespace(spec=lambda: spec, reset=reset,
                            get_obs=lambda **_: observation(11), submit=submit)
    gait = SimpleNamespace(estimate=estimate, support_target=lambda *_: [0.25, 0], swing_target=swing)
    context = {}
    exec(compile(examples["realtime_example"], "<Realtime walking example>", "exec"), context)
    context["walk_feedback"](robot, lambda *_: gait)
    feedback = [json.loads(line) for line in (tmp_path / "feedback.jsonl").read_text().splitlines()]
    assert all(row[0, 0] == 0.25 for row in actions)
    assert feedback[0]["phase"] == "transfer" and feedback[0]["commanded_landing_m"] is None
    assert actions[1][0, 1] == pytest.approx(0.075)
    assert actions[2][0, 1] == pytest.approx(0.125)
    assert feedback[6]["completed_transfers"] == 2
    assert feedback[6]["target_speed_m_s"] == pytest.approx(0.17)
    assert feedback[-1]["phase"] == "recover" and feedback[-1]["feedback_gap_steps"] == 4
    assert feedback[-1]["target_speed_m_s"] == 0 and feedback[-1]["commanded_landing_m"] is None
    observations = load_observations(tmp_path / "observations.jsonl")
    initial_state = json.loads((tmp_path / "initial_state.json").read_text())
    archived_spec = json.loads((tmp_path / "spec.json").read_text())
    policy = context["make_walk_policy"](archived_spec, gait)
    offline = replay(policy, observations, initial_state, json.loads(params.read_text()))
    np.testing.assert_array_equal(offline, actions)

    def changed_policy(obs, state, settings):
        return policy(obs, state, {**settings, "velocity_gain_s": 0.6})

    monkeypatch.setitem(sys.modules, "policy_v1", SimpleNamespace(policy=policy))
    monkeypatch.setitem(sys.modules, "policy_v2", SimpleNamespace(policy=changed_policy))
    comparison = []
    report = {"files": {"params": {"path": str(params)}}, "replay": {
        "initial_state": str(tmp_path / "initial_state.json"), "spec": str(tmp_path / "spec.json"),
        "observations": str(tmp_path / "observations.jsonl"),
    }}
    exec(compile(examples["realtime_replay_example"], "<Realtime replay example>", "exec"),
         {"report": report, "print": comparison.append})
    channels = comparison[0]["channels"]
    assert channels["support_hip"]["changed_rows"] == 0
    assert channels["swing_hip"]["clipped_changed_rows"] > 0
    assert resets == [0] and len(actions) == 8


def test_sam3_uses_exact_observation_and_reusable_mask(efe):
    calls = []
    mask = np.zeros((6, 8), np.uint8)
    mask[1:4, 1:4] = 255

    class SamFixture(Handler):
        def do_GET(self):
            self.json(200, {"ok": True, "pid": 1})

        def do_POST(self):
            calls.append(self.path)
            args = json.loads(self.body())
            if self.path == "/image":
                raw = base64.b64decode(args["rgb_b64"])
                image_id = hashlib.sha256(b"6x8:" + raw).hexdigest()
                self.json(200, {"image_id": image_id, "h": 6, "w": 8, "cached": False})
            else:
                self.json(200, {"h": 6, "w": 8, "kind": "text", "masks": [{
                    "score": 0.7, "box": [1, 1, 3, 3], "area": 9, "png_b64": base64.b64encode(png(mask)).decode(),
                }]})

    with listen(SamFixture) as url, efe(sam3_url=url) as (_, robot, tools, _):
        call(tools, "robot_spec")
        first = call(tools, "observe_rgbd")["observation"]
        item = call(tools, "ground_object", {"text": "red region", "geometry": {"kind": "pointcloud"}})
        candidate = item["candidates"][0]
        assert candidate["origin"]["observation"] == first and candidate["geometry"]["count"] == 9
        assert Path(robot.resources.describe(candidate["mask_ref"])["path"]).is_file()
        assert call(tools, "ground_object", {"text": "red region"})["segmentation"]["result_cache_hit"]
        assert call(tools, "ground_object", {"mask_ref": candidate["mask_ref"]})["candidates"][0]["score"] == 0.7
        call(tools, "observe_rgbd")
        invalid = call(tools, "ground_object", {"mask_ref": candidate["mask_ref"], "observation": "latest"}, fails=True)
        assert "same observation" in invalid["error"]
        assert calls == ["/image", "/segment"]
