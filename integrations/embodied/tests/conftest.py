from contextlib import contextmanager
import json
import struct
import subprocess
import time

import numpy as np
import pytest

from pi_embodied.resources import Resources
from pi_embodied.robot import Robot
from pi_embodied.servers import Handler, listen
from pi_embodied.tools import Tools
from pi_embodied.wire import Deadline


@pytest.fixture(autouse=True)
def example_deployments(monkeypatch):
    monkeypatch.setenv("AZURE_OPENAI_BASE_URL", "https://primary.example.invalid/openai/v1")
    monkeypatch.setenv("AZURE_BASE_URL_1", "https://secondary.example.invalid/openai/v1")
    monkeypatch.setenv("AZURE_BASE_URL_2", "https://tertiary.example.invalid/openai/v1")


def frame(meta, arrays):
    """Independent RCB1 fixture writer."""
    parts, blobs = [], []
    for name, value in arrays.items():
        payload = value.tobytes()
        parts.append({"name": name, "kind": "array", "len": len(payload),
                      "dtype": str(value.dtype), "shape": value.shape})
        blobs.append(payload)
    header = json.dumps({"v": 1, "meta": meta, "parts": parts}).encode()
    return b"RCB1" + struct.pack("<I", len(header)) + header + b"".join(blobs)


class EfeFixture:
    def __init__(self, *, protocol="eai-standard/2.4", mode="standard", cameras=1):
        self.calls = []
        self.q = [0.1, 0.2, 0.3, 0.8]
        self.episode = 0
        self.step = 0
        self.failed_submit = False
        self.done = False
        self.status_available = True
        self.cameras = ["camera" if cameras == 1 else f"camera-{i}" for i in range(cameras)]
        self.calibration_in_frames = False
        self.layout = ["j1", "j2", "j3", "hand_gripper"]
        self.mode = mode
        self.calibration = {
            "intrinsic_cv": [[2, 0, 0], [0, 2, 0], [0, 0, 1]],
            "extrinsic_cv": [[1, 0, 0, -1], [0, 1, 0, 0], [0, 0, 1, 0]],
        }
        self.spec = {
            "protocol": protocol, "control_hz": 10, "max_frames_per_call": 128, "max_chunk_s": 30,
            "cameras": {name: {"rgb": True, "depth": True} for name in self.cameras},
            "default_cameras": self.cameras, "proprio_layout": self.layout,
            "proprio_groups": {"joint_pos": [0, 3], "gripper_cmd": [3, 1]},
            "kinematics": {"endpoint": "/kinematics", "joint_names": self.layout[:3], "ee_frames": ["hand_tcp"]},
            "world": {"quaternion_order": "wxyz"},
            "action_types": {
                "joint_position": {"dim": 4, "dtype": "float64", "layout": self.layout},
                "ee_pose": {"dim": 8, "layout": ["x", "y", "z", "qw", "qx", "qy", "qz", "hand_gripper"]},
                "skill": {"dim": 2, "layout": ["action_id", "value"]},
                "not_yet": ["joint_torque"],
            },
            "timing": {"realtime": mode == "realtime"},
        }

    def observation(self, request, executed_rows=None):
        arrays = {"proprio": np.asarray([self.q], np.float32)}
        for name in request.get("cameras", self.cameras):
            arrays[f"last/{name}"] = np.full((6, 8, 3), [201, 10, 10], np.uint8)
            if self.calibration_in_frames:
                arrays[f"extrinsic_cv/{name}"] = np.asarray([self.calibration["extrinsic_cv"]])
            if request.get("depth") == "last" or request.get("include_depth"):
                depth = np.full((6, 8), 2.0, np.float32)
                depth[0, 0] = 0
                depth[2, 2] = 20
                arrays[f"last_depth/{name}"] = depth
        meta = {
            "control_steps": self.step, "episode": self.episode, "done": self.done,
            "reason": "finished" if self.done else None,
            "resets_left": 0 if self.done else 1,
            "proprio": {"now": self.q},
            "cameras": {} if self.calibration_in_frames else {name: self.calibration for name in self.cameras},
        }
        if "operation_id" in request:
            meta["operation_id"] = request["operation_id"]
        if "type" in request:
            meta["type"] = request["type"]
        if executed_rows is not None:
            meta["executed_rows"] = executed_rows
        return frame(meta, arrays)

    def handler(self):
        state = self

        class Service(Handler):
            protocol_version = "HTTP/1.0"

            def do_GET(self):
                state.calls.append((self.path, None, None))
                if self.path == "/spec":
                    self.json(200, state.spec)
                elif self.path.startswith("/operations/"):
                    self.json(200, {"status": "completed", "operation_id": self.path.rsplit("/", 1)[1]})
                elif self.path == "/status" and state.status_available:
                    self.json(200, {"done": state.done, "episode": state.episode, "control_steps": state.step,
                                    "resets_left": 0 if state.done else 1})
                else:
                    self.json(404, {"error": "No such endpoint"})

            def do_POST(self):
                raw = self.body()
                actions = None
                if raw.startswith(b"RCB1"):
                    length = struct.unpack_from("<I", raw, 4)[0]
                    header = json.loads(raw[8:8 + length])
                    data = header["meta"]
                    if header["parts"]:
                        part = header["parts"][0]
                        actions = np.frombuffer(raw[8 + length:], part["dtype"]).reshape(part["shape"])
                else:
                    data = json.loads(raw)
                state.calls.append((self.path, data, actions))
                if self.path == "/kinematics":
                    if data["op"] == "fk":
                        self.json(200, {"ok": True, "poses": {"hand_tcp": [*data["q"], 1, 0, 0, 0]}})
                    else:
                        self.json(200, {"ok": True, "q": data["targets"]["hand_tcp"][:3],
                                        "error": {"hand_tcp": {"pos_m": 0, "rot_rad": 0}}})
                    return
                if self.path == "/submit":
                    if state.failed_submit:
                        self.json(500, {"error": "connection status after action is unknown"})
                        return
                    if data["type"] == "joint_position":
                        state.q = actions[-1].tolist()
                    if data["type"] == "ee_pose":
                        state.q = actions[-1, [0, 1, 2, 7]].tolist()
                    if state.mode != "realtime":
                        state.step += len(actions)
                if self.path == "/observe":
                    state.step += round(data.get("seconds", 0) * 10)
                if self.path == "/reset":
                    state.episode += 1
                    state.step = 0
                    state.done = False
                if self.path == "/finish":
                    state.done = True
                executed_rows = len(actions) if self.path == "/submit" else None
                self.reply(200, state.observation(data, executed_rows), "application/x-rcb1")

        return Service


@pytest.fixture
def efe(tmp_path):
    @contextmanager
    def start(*, protocol="eai-standard/2.4", mode="standard", cameras=1, sam3_url=None, directory=None, repl=False):
        workspace = directory or tmp_path
        fixture = EfeFixture(protocol=protocol, mode=mode, cameras=cameras)
        with listen(fixture.handler()) as url:
            robot = Robot(url, Deadline(time.time() + 45), Resources(workspace / "records", workspace),
                          mode=mode, image_references=repl)
            yield fixture, robot, Tools(robot, sam3_url=sam3_url, repl=repl), url
    return start


@pytest.fixture
def efe_checkout(tmp_path):
    checkout = tmp_path / "compatible-efe"
    ids = ("suite-test-i00-standard", "suite-test-i00-realtime")
    for task_id, mode in zip(ids, ("standard", "standard-realtime")):
        task = checkout / "tasks/suite" / task_id
        (task / "environment").mkdir(parents=True)
        (task / "task.toml").write_text(f'[agent]\ntimeout_sec = 40\n[metadata]\nmode = "{mode}"\ninstance_seed = 13\n')
        (task / "DIGEST").write_text("fixture\n")
        (task / "instruction.md").write_text("Inspect the contact.")
        (task / "environment/Dockerfile").write_text("FROM python:3.12\n")
        (task / "environment/docker-compose.yaml").write_text("services: {main: {}, sim: {}}\n")
    (checkout / "scripts").mkdir()
    (checkout / "scripts/stamp_mtimes.py").write_text("")
    subprocess.run(["git", "init", "-q", str(checkout)], check=True)
    subprocess.run(["git", "add", "tasks", "scripts"], cwd=checkout, check=True)
    subprocess.run(["git", "-c", "user.name=EFE", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
                    "commit", "-qm", "fixture"], cwd=checkout, check=True)
    image = tmp_path / "agent-image.json"
    image.write_text(json.dumps({"tag": "test", "source_sha256": "a" * 64,
                                 "features": ["external_skills", "skill_selection", "tool_registry"]}))
    return checkout, image, ids
