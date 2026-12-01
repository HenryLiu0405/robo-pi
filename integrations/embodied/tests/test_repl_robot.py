from dataclasses import FrozenInstanceError
import json
from pathlib import Path

import numpy as np
import pytest

from conftest import frame
from pi_embodied.controller import Controllers
from pi_embodied.repl_robot import ReplRobot
from pi_embodied.servers import listen, tools_handler
from pi_embodied.tools import Tools
from pi_embodied.wire import unpack


def local_client(monkeypatch, address):
    monkeypatch.setenv("PI_EMBODIED_TOOLS_URL", address)
    monkeypatch.setenv("PI_EMBODIED_TOOLS_TOKEN", "test")


@pytest.mark.parametrize("mode", ["standard", "realtime", "skill_only"])
def test_help_and_spec_expose_the_current_python_entry_points(efe, monkeypatch, mode):
    with efe(protocol="eai-standard/2.3", mode="realtime" if mode == "realtime" else "standard") as (
        sim, backend, native, _
    ), listen(tools_handler(Tools(backend, repl=True), "test")) as address:
        local_client(monkeypatch, address)
        sim.spec["simulator"] = "humanoidbench"
        if mode == "skill_only":
            sim.spec.update(cameras={"ego": {"rgb": True}}, proprio_layout=["pelvis_rise_m", "actions_left"],
                            action_types={"skill": sim.spec["action_types"]["skill"]})
        robot = ReplRobot()
        spec_help = robot.help("robot_spec")["description"]
        submit_help = robot.help("submit_actions")
        result = robot.robot_spec()
        returned = {entry["name"]: entry["description"] for entry in result["tools"]}
        assert spec_help == robot.robot_spec.__doc__ == returned["robot_spec"]
        assert submit_help["description"] == robot.submit_actions.__doc__ == returned["submit_actions"]
        native_help = {entry["name"]: entry for entry in native.definitions()}
        assert result["value"]["spec"] == robot.capabilities()["spec"] == sim.spec
        for stale in ("Bash", "rcb_client.Robot()", "RobotTools()", "directly in Pi"):
            assert stale not in json.dumps(result)

        if mode == "skill_only":
            assert "robot.run_episode" not in spec_help and "run_episode" not in robot.brief()["methods"]
            assert 'robot.submit_actions(action_type="skill", actions=rows, cameras=["ego"], video="none")' in submit_help["description"]
            assert "robot.recall_ego(" in result["value"]["skill_feedback_hint"]
            assert "directly in Pi" in native_help["submit_actions"]["description"]
        else:
            assert 'robot.run_episode("gen.py", params="params.json")' in spec_help
            assert "run_episode" in robot.brief()["methods"] and "robot.record_measurements" in spec_help
            assert "robot.run_episode(" in result["value"]["episode_replay_example"]
            assert "rcb_client.Robot()" in native_help["robot_spec"]["description"]
            if mode == "realtime":
                assert "realtime_example" in spec_help
                assert "robot.submit(" in submit_help["inputSchema"]["properties"]["at"]["description"]
                assert "r.submit(" in native_help["submit_actions"]["inputSchema"]["properties"]["at"]["description"]
            else:
                assert "episode_example" in spec_help
                assert submit_help["inputSchema"] == native_help["submit_actions"]["inputSchema"]
        assert [path for path, *_ in sim.calls] == ["/spec"]


def test_declared_methods_bind_saved_frames_and_refresh_without_affecting_steps(efe, monkeypatch):
    with efe() as (sim, _, tools, _), listen(tools_handler(tools, "test")) as address:
        local_client(monkeypatch, address)
        facade = ReplRobot()
        initial = facade.tools.list()
        assert "forward_kinematics" not in {entry["name"] for entry in initial}
        # Access by name also works before the first spec has been read.
        assert callable(facade.forward_kinematics)
        brief = facade.brief()
        assert set(brief) == {"cameras", "action_types", "methods", "units"}
        assert brief["cameras"] == ["camera"] and "not_yet" not in brief["action_types"]
        assert set(brief["methods"]) == {name for name in dir(facade) if not name.startswith("_")}
        assert set(tools.available()) <= set(brief["methods"])
        for declaration in tools.definitions():
            assert callable(getattr(facade, declaration["name"]))
            assert facade.help(declaration["name"])["inputSchema"] == declaration["inputSchema"]
        assert "cameras" in facade.help("observe")["options"]
        assert [path for path, *_ in sim.calls] == ["/spec"]
        obs = facade.observe(depth=True)
        newer = facade.observe(depth=True)
        assert newer.observation_id != obs.observation_id
        args = {"observation": obs.observation_id, "camera": "camera", "pixels": [[1, 0]]}
        expected = facade.tools.call("pixel_to_world", args)
        actual = facade.pixel_to_world(**{**args, "observation": obs})
        assert actual == expected and actual["value"]["basis"]["observation"] == obs.observation_id
        invalid = facade.submit_actions(action_type="joint_position", actions=4)
        assert invalid["isError"] and invalid == facade.tools.call("submit_actions", {"action_type": "joint_position", "actions": 4})
        sim.spec.pop("kinematics")
        assert "forward_kinematics" not in facade.brief(refresh=True)["methods"]
        assert not hasattr(facade, "forward_kinematics")
        with pytest.raises(AttributeError):
            facade.help("forward_kinematics")
        assert [path for path, *_ in sim.calls] == ["/spec", "/observe", "/observe", "/spec"]


def test_named_action_retains_commands_and_logs_the_submitted_row(efe, monkeypatch):
    facade = ReplRobot()
    with efe() as (sim, robot, tools, _), listen(tools_handler(tools, "test")) as address:
        local_client(monkeypatch, address)
        sim.spec["proprio_layout"] = ["cmd_arm", "cmd_base", "hybrid_mode_cmd", "cmd_grip"]
        sim.q = [0.4, 0.7, 1.0, -1.0]
        sim.spec["action_types"]["joint_position"] = {
            "layout": ["arm", "base", "hybrid_mode", "grip"], "kinds": ["absolute", "delta", "mode", "grip"],
        }
        assert not sim.calls
        capabilities = facade.capabilities()
        assert "submit_named" in capabilities["repl_methods"] and "repl_action" not in capabilities["supported_tools"]
        initial = facade.observe(depth=False)
        assert initial.before is None and initial.after
        before_calls = len(sim.calls)
        invalid = facade.submit_named({"hidden": 1})
        assert invalid.status == "not_started" and invalid.after is None and len(sim.calls) == before_calls

        result = facade.submit_named({"grip": 0.5}, request_id="grip", cameras=[], depth=False)
        assert result.before == initial.after and result.after != result.before and result.status == "completed"
        assert result.before_episode == result.after_episode == 0
        assert sim.calls[-1][1]["interpolate"] == "hold"
        np.testing.assert_array_equal(sim.calls[-1][2], [[0.4, 0, 1, 0.5]])
        assert facade.submit_named({"grip": 0.5}, request_id="grip", cameras=[], depth=False) == result
        assert len(sim.calls) == before_calls + 1
        with pytest.raises(FrozenInstanceError):
            result.after = initial.after

        entries = [json.loads(line) for line in (robot.resources.directory / "repl-actions.jsonl").read_text().splitlines()]
        assert entries[-1]["commands"] == {"grip": 0.5}
        assert entries[-1]["after"] == result.after and entries[-1]["feedback"]["control_steps"] == 1
        np.testing.assert_array_equal(robot.resources.array(entries[-1]["submitted_rows"]), [[0.4, 0, 1, 0.5]])

        sim.failed_submit = True
        unknown = facade.submit("joint_position", [0, 0, 1, 0.5], request_id="failed", cameras=[])
        assert unknown.status == "unknown" and unknown.before == result.after and unknown.after is None
        assert facade.submit("joint_position", [0, 0, 1, 0.5], request_id="failed", cameras=[]) == unknown
        sim.failed_submit = False
        reset = facade.reset()
        assert reset.before == result.after and reset.after != result.after
        assert (reset.before_episode, reset.after_episode) == (0, 1)
        old = facade.call("read_proprioception", {"observation": result.after})
        assert old["value"]["observation"] == result.after


def test_skill_display_binds_current_ego_and_body_changes_once(efe, monkeypatch):
    displayed = []
    with efe(protocol="eai-standard/2.1") as (sim, _, tools, _), listen(tools_handler(tools, "test")) as address:
        local_client(monkeypatch, address)
        sim.spec["cameras"] = {"ego": {"rgb": True}}
        sim.spec["proprio_layout"] = ["pelvis_rise_m", "actions_left"]
        sim.spec["action_types"]["skill"].update(units="one row = one control step", actions={"4": "sit down; height in m"})
        sim.q = [0.25, 10]
        facade = ReplRobot(display=displayed.append)
        assert "skill_feedback_hint" not in facade.capabilities()
        initial = facade.observe(cameras=["ego"])
        assert not displayed
        sim.q = [0.09, 9]
        result = facade.submit("skill", [4, 0.45], request_id="sit")
        assert result.before == initial.after and result.ego_image["observation"] == result.after
        assert result.feedback["pelvis_rise_m"] == {"previous": 0.25, "current": 0.09, "delta_cm": -16.0}
        assert result.feedback["actions_left"]["delta"] == -1
        assert len(result.images) == 1 and result.images[0]["path"] == result.ego_image["path"]
        assert [path for path, _, _ in sim.calls] == ["/spec", "/observe", "/submit"]
        assert sim.calls[-1][1]["cameras"] == ["ego"]
        assert facade.submit("skill", [4, 0.45], request_id="sit") == result
        assert displayed == [result]


def test_ee_feedback_measures_terminal_targets_and_keeps_plan_status_separate(efe, monkeypatch):
    with efe() as (sim, _, tools, _), listen(tools_handler(tools, "test")) as address:
        local_client(monkeypatch, address)
        facade = ReplRobot()
        sim.spec["proprio_layout"] = ["left_tcp_x", "left_tcp_y", "left_tcp_z", "left_gripper_cmd"]
        sim.spec["proprio_groups"]["tcp_pose"] = [0, 3, "measured left TCP in the world frame"]
        sim.spec["action_types"]["ee_pose"].update(
            frame="the world frame of spec.world", layout=[f"left_{key}" for key in sim.spec["action_types"]["ee_pose"]["layout"]],
        )
        original = sim.observation
        last_reported = 1

        def measured(request, executed_rows=None):
            meta, parts = unpack(original(request, executed_rows))
            if request.get("type") == "ee_pose":
                meta["proprio"]["now"] = [0.2, 0.2, 0.3, 0.5]
                meta["plan"] = [{"row": last_reported, "left_arm": "no solution within 1 cm (model error 0.032 m)",
                                 "left_ee_error_m": 0.46}]
            return frame(meta, {name: array for name, (_, array) in parts.items()})

        monkeypatch.setattr(sim, "observation", measured)
        initial = facade.observe(depth=True)
        a = facade.call("pixel_to_world", {"observation": initial.after, "pixels": [[1, 0]]})
        b = facade.call("pixel_to_world", {"observation": initial.after, "pixels": [[2, 0]]})
        assert facade.relate(a, b)["offset_m"] == [1, 0, 0]
        action = facade.submit("ee_pose", [[0.1, 0, 0.1, 1, 0, 0, 0, 0.5], [0.5, 0.2, 0.4, 1, 0, 0, 0, 0.5]])
        measured = action.ee_residual
        assert measured["row"] == 1 and measured["observation"] == action.after
        np.testing.assert_allclose(measured["arms"]["left"]["target_minus_measured_m"], [0.3, 0, 0.1])
        assert measured["arms"]["left"]["norm_m"] == pytest.approx(np.sqrt(0.1))
        assert action.reported_plan_residual["status"] == "reported"
        assert action.reported_plan_residual["rows"][0]["errors_m"]["left_ee_error_m"] == 0.46
        later = facade.call("pixel_to_world", {"observation": action.after, "pixels": [[2, 0]]})
        assert facade.relate(a, later)["reason"] == "different_observations"
        last_reported = 0
        sparse = facade.submit("ee_pose", [[0.1, 0, 0.1, 1, 0, 0, 0, 0.5], [0.5, 0.2, 0.4, 1, 0, 0, 0, 0.5]])
        assert sparse.status == "completed", sparse.error
        assert sparse.ee_residual == {"status": "unknown", "reason": "missing_terminal_ee_target"}
        assert sparse.reported_plan_residual["rows"][0]["row"] == 0


def test_comparison_preserves_missing_measured_evidence(efe, monkeypatch):
    class Controller:
        def command(self, name, arguments):
            if name == "compare_runs":
                return {"compare_to": arguments["compare_to"], "status": "compared", "parameter_changes": {"gain": {"after": 2}}}
            return {"operation": name, **arguments}

    with efe() as (_, _, tools, _), listen(tools_handler(tools, "test", Controller())) as address:
        local_client(monkeypatch, address)
        facade = ReplRobot()
        assert facade.run_episode("gen.py", params="params.json")["operation"] == "run_episode"
        assert facade.record_measurements("run", [{"image": "ego.png"}])["operation"] == "record_measurements"
        comparison = facade.compare_runs("new", compare_to="old")
        assert comparison["parameter_changes"] == {"gain": {"after": 2}}
        assert comparison["metrics"] == comparison["measurements"] == "unknown"


def test_recorded_repl_regression_compares_parameters_and_measurements_independently(efe, monkeypatch, tmp_path):
    script = tmp_path / "gen.py"
    script.write_text('''import json
import os
from pathlib import Path

params = json.loads(Path(os.environ["PI_EMBODIED_PARAMS"]).read_text())
if "measured" in params:
    progress = {"metrics": {"forward": {"value": params["measured"], "unit": "m", "source": "floor marks",
                                         "stage": "walk", "evidence": "terminal frame"}}}
    (Path(os.environ["PI_EMBODIED_RUN_DIR"]) / "progress.json").write_text(json.dumps(progress))
''')
    params = tmp_path / "params.json"
    with efe() as (sim, robot, tools, _):
        robot.wait_ready()
        env = {}
        controller = Controllers(robot, tmp_path, env)
        with listen(tools_handler(tools, "test", controller)) as address:
            local_client(monkeypatch, address)
            env["SIM_URL"] = address + "public"
            facade = ReplRobot(timeout=6)
            params.write_text('{"gain": 1, "measured": 0.25}')
            baseline = facade.run_episode(script, params=params)
            params.write_text('{"gain": 2}')
            missing = facade.run_episode(script, params=params, compare_to=baseline["run_id"])
            summary = missing["comparison_summary"]
            assert summary["parameters"]["changes"]["gain"] == {"before": 1, "after": 2}
            assert summary["parameters"]["availability"] == {"previous": "available", "current": "available"}
            assert summary["progress"]["availability"]["current"] == "missing_measurement"
            assert summary["progress"]["measurements"][0] == {
                "metric": "forward", "status": "unknown", "reason": "missing_measurement", "missing": ["current"],
                "previous": {"value": 0.25, "unit": "m", "source": "floor marks", "stage": "walk", "evidence": "terminal frame"},
            }
            assert missing["comparison"]["metrics"]["forward"]["after"] is None
            assert Path(missing["record"]).is_file()

            Path(baseline["files"]["params"]["path"]).unlink()
            params.write_text('{"gain": 3, "measured": 0.4}')
            retried = facade.run_episode(script, params=params, compare_to=baseline["run_id"])
            summary = retried["comparison_summary"]
            assert summary["parameters"] == {"status": "unknown", "availability": {
                "previous": "missing_parameter_snapshot", "current": "available",
            }}
            assert summary["progress"]["measurements"][0]["delta"] == pytest.approx(0.15)
            assert facade.compare_runs(retried["run_id"], compare_to=baseline["run_id"])["comparison_summary"] == summary
            assert not any(path == "/reset" for path, _, _ in sim.calls)
