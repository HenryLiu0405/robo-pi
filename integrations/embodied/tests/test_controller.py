import json
import os
from pathlib import Path
import time

import numpy as np
from PIL import Image
import pytest

from pi_embodied.client import RobotTools
from pi_embodied.controller import Controllers
from pi_embodied.replay import compare_actions, compare_recorded_actions, replay
from pi_embodied.resources import sha
from pi_embodied.servers import listen, tools_handler
from pi_embodied.snapshot import Snapshot
from pi_embodied.trial import run_trial


def test_run_episode_records_versions_and_releases_controller(efe, tmp_path, monkeypatch):
    with efe(protocol="eai-standard/2.3", mode="realtime") as (sim, robot, tools, _):
        sim.spec["control_dt"] = 0.02
        sim.episode, sim.step, sim.done = 8, 117, True
        robot.wait_ready()
        script = tmp_path / "gen.py"
        script.write_text(
            """import json
import os
from pathlib import Path
import time
from urllib.request import Request, urlopen

settings = json.loads(Path(os.environ["PI_EMBODIED_PARAMS"]).read_text())
measurement = float((Path(os.environ["PI_EMBODIED_INPUTS"]) / "distance.txt").read_text())
for operation, args in [
    ("reset", {"cameras": []}),
    ("observe", {"seconds": 0.6, "cameras": []}),
    ("finish", {}),
]:
    request = Request(os.environ["SIM_URL"].rstrip("/") + "/" + operation, json.dumps(args).encode(),
                      headers={"Content-Type": "application/json"})
    with urlopen(request) as reply:
        assert reply.status == 200
directory = Path(os.environ["PI_EMBODIED_RUN_DIR"])
progress = {"forward_m": measurement, "source": settings["source"], "start_step": 0, "end_step": 6}
progress.update(settings.get("progress", {}))
(directory / "progress.json").write_text(json.dumps(progress))
(directory / "feedback.jsonl").write_text(json.dumps({"control_steps": 6}) + "\\n")
(directory / "observations.jsonl").write_text(json.dumps({"control_steps": 6}) + "\\n")
(directory / "initial_state.json").write_text("{}")
time.sleep(15)
"""
        )
        params = tmp_path / "params.json"
        settings = {"source": "fixture floor landmarks", "stride": 0.1}
        params.write_text(json.dumps(settings))
        distance = tmp_path / "distance.txt"
        distance.write_text("0.18")
        env = {}
        manager = Controllers(robot, tmp_path, env)
        with listen(tools_handler(tools, "fixture-token", manager)) as server:
            env["SIM_URL"] = server + "public"
            monkeypatch.setenv("PI_EMBODIED_TOOLS_URL", server)
            monkeypatch.setenv("PI_EMBODIED_TOOLS_TOKEN", "fixture-token")
            client = RobotTools(timeout=6)
            try:
                started = time.monotonic()
                finished = client.run_episode(script, params=params, inputs=[distance])
                assert time.monotonic() - started < 5
                assert finished["ended_by"] == "episode_end"
                assert finished["initial_status"]["episode"] == 8 and finished["final_status"]["episode"] == 9
                assert finished["initial_status_source"] == finished["final_status_source"] == "public_status"
                assert finished["initial_status_at"] <= finished["final_status_at"]
                assert finished["executed_steps"] == 6 and finished["survival_seconds"] == 0.12
                assert finished["resets_left"] == finished["final_status"]["resets_left"] == 0
                assert finished["progress"] == {"forward_m": 0.18, "source": "fixture floor landmarks",
                                                "start_step": 0, "end_step": 6}
                assert robot.controller is None
                assert json.loads(Path(finished["record"]).read_text()) == finished
                saved_script = Path(finished["files"]["script"]["path"])
                assert sha(saved_script.read_bytes()) == finished["files"]["script"]["sha256"]
                saved_params = Path(finished["files"]["params"]["path"])
                assert saved_params.read_bytes() == params.read_bytes()
                saved_distance = Path(finished["files"]["inputs"]["distance.txt"]["path"])
                assert saved_distance.read_text() == "0.18"
                assert sha(saved_distance.read_bytes()) == finished["files"]["inputs"]["distance.txt"]["sha256"]
                assert json.loads(Path(finished["feedback_trace"]).read_text()) == {"control_steps": 6}
                assert json.loads(Path(finished["replay"]["observations"]).read_text()) == {"control_steps": 6}
                assert json.loads(Path(finished["replay"]["initial_state"]).read_text()) == {}

                settings["stride"] = 0.15
                settings["progress"] = {
                    "stage": "transfer", "target_stage": "walking",
                    "stages": {"walking": {"reached": False, "source": "feedback.jsonl", "step": 6}},
                    "metrics": {
                        "peak_roll": {"value": 0.22, "unit": "rad", "source": "IMU", "stage": "transfer",
                                      "window": "first six steps", "evidence": "previous/feedback.jsonl"},
                        "lateral": {"value": 0.02, "unit": "m", "source": "fixed camera"},
                    },
                }
                params.write_text(json.dumps(settings))
                distance.write_text("0.29")
                tuned = client.run_episode(script, params=params, inputs=[distance], compare_to=finished["record"])
                assert tuned["ended_by"] == "episode_end" and tuned["progress"]["forward_m"] == 0.29
                assert tuned["files"]["script"]["sha256"] == finished["files"]["script"]["sha256"]
                assert tuned["files"]["params"]["sha256"] != finished["files"]["params"]["sha256"]
                assert json.loads(saved_params.read_bytes())["source"] == "fixture floor landmarks"
                assert saved_distance.read_text() == "0.18"
                comparison = tuned["comparison"]
                assert comparison["compare_to"] == finished["record"]
                assert comparison["files"] == {"script": "unchanged", "params": "changed",
                                                "inputs": {"distance.txt": "changed"}}
                assert comparison["parameter_changes"]["stride"] == {"before": 0.1, "after": 0.15}
                assert comparison["metrics"]["forward_m"]["delta"] == pytest.approx(0.11)
                assert comparison["metrics"]["peak_roll"]["reason"] == "missing_measurement"
                assert comparison["target_stage"]["before"]["status"] == "unknown"
                assert comparison["target_stage"]["after"]["status"] == "not_reached"

                settings["progress"]["stage"] = "walking"
                settings["progress"]["stages"]["walking"]["reached"] = True
                settings["progress"]["metrics"]["peak_roll"].update(value=0.1, evidence="current/feedback.jsonl")
                settings["progress"]["metrics"]["lateral"]["source"] = "leg odometry"
                params.write_text(json.dumps(settings))
                walked = client.run_episode(script, params=params, inputs=[distance], compare_to=Path(tuned["record"]))
                comparison = walked["comparison"]
                assert comparison["files"]["inputs"]["distance.txt"] == "unchanged"
                assert comparison["target_stage"]["name"] == "walking"
                assert comparison["target_stage"]["before"]["status"] == "not_reached"
                assert comparison["target_stage"]["after"]["status"] == "reached"
                assert comparison["metrics"]["peak_roll"]["delta"] == pytest.approx(-0.12)
                assert comparison["metrics"]["forward_m"]["delta"] == 0
                assert comparison["metrics"]["lateral"]["reason"] == "different_basis"

                script.write_text("raise SystemExit(3)\n")
                early = client.run_episode(script, params=params, compare_to=walked["record"])
                assert early["ended_by"] == "process_exit" and early["exit_code"] == 3
                assert early["files"]["script"]["sha256"] != finished["files"]["script"]["sha256"]
                assert early["progress"] is None and early["survival_seconds"] is None
                assert early["comparison"]["files"]["script"] == "changed"
                assert early["comparison"]["files"]["inputs"]["distance.txt"] == "removed"
                assert early["comparison"]["target_stage"]["after"]["status"] == "unknown"
                assert early["comparison"]["metrics"]["peak_roll"]["status"] == "unknown"
                missing = client.run_episode(script, compare_to=tmp_path / "absent" / "run.json")
                assert missing["comparison"]["status"] == "unknown"
                assert json.loads(Path(finished["record"]).read_text()) == finished
                assert robot.controller is None
            finally:
                manager.close()


def test_standard_composes_support_and_operation_then_replays_without_reset(efe, tmp_path, monkeypatch):
    with efe(protocol="eai-standard/2.1") as (sim, robot, tools, _):
        action = sim.spec["action_types"]["joint_position"]
        action.update(lower=[-1] * 4, upper=[1] * 4)
        robot.wait_ready()
        policy_file = tmp_path / "policy.py"
        policy_file.write_text("""from pi_embodied.actions import compose_action

def policy(obs, state, params):
    return compose_action(
        params["action"], obs, [0, 0, 0.3, 0.8],
        (["j1"], lambda sample: [-sample["proprio"]["now"][0]]),
        (["j2"], lambda sample: [params["operation"]]),
    ), state
""")
        script = tmp_path / "gen.py"
        script.write_text("""import json, os
from pathlib import Path
from urllib.request import Request, urlopen
import numpy as np
from pi_embodied.wire import pack, unpack
from policy import policy

def post(path, body):
    request = Request(os.environ["SIM_URL"] + path, body, headers={"Content-Type": "application/x-rcb1"})
    with urlopen(request) as reply:
        return unpack(reply.read())[0]

out = Path(os.environ["PI_EMBODIED_RUN_DIR"])
params = json.loads(Path(os.environ["PI_EMBODIED_PARAMS"]).read_bytes())
obs = post("/observe", pack({"cameras": []}))
(out / "initial_state.json").write_text("{}")
(out / "observations.jsonl").write_text(json.dumps(obs) + "\\n")
row, _ = policy(obs, {}, params)
result = post("/submit", pack({"type": "joint_position", "cameras": []}, row[None]))
(out / "progress.json").write_text(json.dumps({
    "target_stage": "operation",
    "stages": {"operation": {"reached": True, "source": "proprioception"}},
    "metrics": {"operation": {"unit": "rad", "source": "proprioception", "window": "first step",
                              "value": result["proprio"]["now"][1]}},
}))
""")
        params = tmp_path / "params.json"
        params.write_text(json.dumps({"action": action, "operation": 0.25}))
        env = {}
        manager = Controllers(robot, tmp_path, env)
        with listen(tools_handler(tools, "fixture-token", manager)) as server:
            env["SIM_URL"] = server + "public"
            monkeypatch.setenv("PI_EMBODIED_TOOLS_URL", server)
            monkeypatch.setenv("PI_EMBODIED_TOOLS_TOKEN", "fixture-token")
            client = RobotTools(timeout=6)
            first = client.run_episode(script, params=params, inputs=[policy_file])
            assert first["mode"] == "standard" and first["executed_steps"] == 1
            assert first["exit_code"] == 0
            assert first["progress"]["metrics"]["operation"]["value"] == 0.25
            native = [json.loads(row) for row in Path(first["native_trace"]).read_text().splitlines()]
            assert [event["operation"] for event in native] == ["/observe", "/submit"]
            assert native[1]["submitted"]["rows"] == [[-0.1, 0.25, 0.3, 0.8]]
            assert native[1]["feedback"]["executed_rows"] == 1
            assert native[0]["observation"] in robot.observations

            namespace = {}
            exec(Path(first["files"]["inputs"]["policy.py"]["path"]).read_text(), namespace)
            policy = namespace["policy"]
            example = json.loads(Path(first["replay"]["observations"]).read_text())
            updated = {"action": action, "operation": 0.65}
            params.write_text(json.dumps(updated))
            calls = list(sim.calls)
            diff = compare_recorded_actions(first["record"], policy, policy, params=params)
            assert diff["channels"]["j1"]["clipped_changed_rows"] == 0
            assert diff["channels"]["j2"]["clipped_max_abs_delta"] == pytest.approx(0.4)
            perturbed = {**example, "proprio": {"now": [0.3, 0.2, 0.3, 0.8]}}
            sensitivity = compare_actions(replay(policy, [example], {}, updated),
                                          replay(policy, [perturbed], {}, updated), layout=sim.layout, bounds=(-1, 1))
            assert sensitivity["channels"]["j1"]["clipped_max_abs_delta"] == pytest.approx(0.2)
            assert sensitivity["channels"]["j2"]["clipped_changed_rows"] == 0
            assert sim.calls == calls

            sim.q[0] = 0.3
            second = client.run_episode(script, params=params, inputs=[policy_file], compare_to=first["record"])
            assert second["exit_code"] == 0
            assert second["comparison"]["metrics"]["operation"]["delta"] == pytest.approx(0.4)
            submits = [rows for call, _, rows in sim.calls if call == "/submit"]
            assert len(submits) == 2 and not any(call == "/reset" for call, _, _ in sim.calls)
            np.testing.assert_array_equal(submits[-1], [[-0.3, 0.65, 0.3, 0.8]])


def test_regression_launches_verified_snapshot_and_evaluation_rejects_seeded_workspace(efe, tmp_path):
    source = tmp_path / "source"
    source.mkdir()
    files = {
        "gen.py": """import json, os
from pathlib import Path
from urllib.request import Request, urlopen
from policy import value
params = json.loads(Path(os.environ["PI_EMBODIED_PARAMS"]).read_bytes())
assert value == params["value"]
print(Path(__file__).resolve(), flush=True)
with urlopen(Request(os.environ["SIM_URL"] + "/finish", b"{}", {"Content-Type": "application/json"})) as reply:
    assert reply.status == 200
""",
        "policy.py": "value = 42\n",
        "params.json": '{"value":42}',
    }
    hashes = {name: sha(value.encode()) for name, value in files.items()}
    for name, value in files.items():
        (source / name).write_text(value)
    source_manifest = source / "manifest.json"
    source_manifest.write_text(json.dumps({
        "script": "gen.py", "params": "params.json", "inputs": ["policy.py"], "sha256": hashes,
    }))
    snapshot = Snapshot.read(source_manifest)
    staged = tmp_path / "readonly"
    snapshot.stage(staged)
    assert all(not (file.stat().st_mode & 0o222) for file in staged.iterdir())

    workspace = tmp_path / "work"
    options = {"output": tmp_path / "regression", "workspace": workspace, "mode": "standard",
               "cutoff_seconds": 20, "trial_kind": "regression", "manifest": {"general_skills": "on"},
               "snapshot": {"manifest": staged / "manifest.json", "sha256": snapshot.digest}}
    with efe(protocol="eai-standard/2.1") as (sim, _, _, endpoint):
        result = run_trial({**options, "endpoint": endpoint}, None)
        assert result["classification"] == "controller_regression"
        assert result["general_skills"] == "off" and "general_skill_entries" not in result
        run = result["controller_run"]
        assert run["exit_code"] == 0 and run["launch"]["files"] == hashes
        assert run["launch"]["snapshot_sha256"] == snapshot.digest
        assert run["launch"]["argv"][1] == str(staged / "gen.py")
        assert Path(run["log"]).read_text().strip() == str(staged / "gen.py")
        assert result["public_status"]["done"]
        assert [path for path, _, _ in sim.calls].count("/finish") == 1
        assert not (options["output"] / "sessions").exists()
        assert not (options["output"] / "model-requests.jsonl").exists()

        with pytest.raises(ValueError, match="empty trial workspace"):
            run_trial({**options, "trial_kind": "evaluation", "output": tmp_path / "evaluation"}, None)
        assert Path(run["record"]).is_file()

        tampered = staged / "policy.py"
        tampered.chmod(0o644)
        tampered.write_text("value = 0\n")
        with pytest.raises(ValueError, match="hash differs for policy.py"):
            run_trial({**options, "endpoint": endpoint, "workspace": tmp_path / "clean",
                       "output": tmp_path / "invalid"}, None)
        assert [path for path, _, _ in sim.calls].count("/finish") == 1


def test_visual_measurements_record_during_and_after_a_run_without_reset(efe, tmp_path, monkeypatch):
    with efe(protocol="eai-standard/2.1") as (sim, robot, tools, _):
        sim.spec["cameras"] = {"room_camera": {"rgb": True}}
        robot.wait_ready()
        frame = tmp_path / "fixed.png"
        Image.new("RGB", (8, 8), "red").save(frame)
        script = tmp_path / "gen.py"
        item = {"object": "left grip", "metric": "visible holding", "value": 1, "unit": "binary",
                "stage": "after action", "source": "room camera visual inspection", "image": str(frame)}
        script.write_text(
            'import os\nfrom pi_embodied.client import RobotTools\n'
            f'RobotTools().record_measurements(os.environ["PI_EMBODIED_RUN_ID"], [{item!r}])\n'
        )
        env = dict(os.environ)
        manager = Controllers(robot, tmp_path, env)
        with listen(tools_handler(tools, "fixture-token", manager)) as server:
            env.update(SIM_URL=server + "public", PI_EMBODIED_TOOLS_URL=server, PI_EMBODIED_TOOLS_TOKEN="fixture-token")
            monkeypatch.setenv("PI_EMBODIED_TOOLS_URL", server)
            monkeypatch.setenv("PI_EMBODIED_TOOLS_TOKEN", "fixture-token")
            client = RobotTools(timeout=6)
            first = client.run_episode(script)
            assert first["exit_code"] == 0
            assert first["measurements"][0]["image"]["sha256"] == sha(frame.read_bytes())
            script.write_text("pass\n")
            second = client.run_episode(script, compare_to=first["run_id"])
            comparison = second["comparison"]["measurements"]
            assert comparison[0]["reason"] == "missing_measurement"
            calls = list(sim.calls)
            Image.new("RGB", (8, 8), "blue").save(frame)
            items = [{**item, "value": 0}, {**item, "object": "right grip", "value": None}]
            report = client.record_measurements(second["run_id"], items, compare_to=first["run_id"])
            left, right = report["comparison"]["measurements"]
            assert left["delta"] == -1 and right["reason"] == "missing_measurement"
            assert left["before"]["image"]["sha256"] != left["after"]["image"]["sha256"]
            client.record_measurements(second["run_id"], [{**item, "value": None}])
            left, right = client.compare_runs(second["run_id"], compare_to=first["run_id"])["measurements"]
            assert left["reason"] == "unavailable_measurement"
            client.record_measurements(second["run_id"], [{**item, "value": 0, "source": "body camera"}])
            left, right = client.compare_runs(second["run_id"], compare_to=first["run_id"])["measurements"]
            assert left["reason"] == "different_basis"
            assert sim.calls == calls
            assert [call for call, _, _ in sim.calls].count("/status") == 4


def test_status_falls_back_to_timestamped_last_known_feedback(efe):
    with efe() as (sim, robot, tools, _):
        robot.wait_ready()
        assert not tools.call("observe_rgbd", {"cameras": []}, None)["isError"]
        sim.step = 12
        sim.status_available = False
        status, source, observed_at = robot.status_snapshot()
        assert source == "last_known" and status["control_steps"] == 0
        assert observed_at == robot.state_at and observed_at <= time.time()
        before = len(sim.calls)
        assert robot.status_snapshot() == (status, source, observed_at)
        assert len(sim.calls) == before
