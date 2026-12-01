import json
import os

import pytest

from pi_embodied.profiles import load_profile
from pi_embodied.registry import Tool, stage_tools
from pi_embodied.repl import PythonKernel
from pi_embodied.repl_bridge import CellReceipts
from pi_embodied.repl_methods import MethodRelease, tool_outputs
from pi_embodied.repl_robot import ReplRobot
from pi_embodied.servers import Handler, listen, tools_handler
from pi_embodied.tools import Tools
from pi_embodied.trial import ROOT, run_trial
from pi_embodied.wire import unpack
from test_model_gateway import PROFILE_FILE, event_bytes, responses_stream


EMBODIED = ROOT / "integrations/embodied"


@pytest.fixture
def overrides(tmp_path):
    directory = tmp_path / "my-tools"
    directory.mkdir()
    (directory / "helpers.py").write_text("def answer(ctx, args): return {'custom': args['n']}\n")
    (directory / "tools.py").write_text("""from pi_embodied.registry import Tool
from pi_embodied.schemas import obj, NUM, TOOLS
from .helpers import answer

def move(ctx, args):
    return ctx.call("execute_joint_trajectory", {"actions": args["actions"]})["value"]

def register(add):
    add(Tool("fit_geometry", "A project fitter", obj({"n": NUM}, "n"), answer, requires=("solve_ik",), version="v2"))
    add(Tool("submit_actions", "A project move", TOOLS["submit_actions"][1], move))
""")
    return directory


def test_removal_replacement_capabilities_and_actual_dispatch(tmp_path, monkeypatch, efe, overrides):
    root = tmp_path / "mounted"
    bundles = stage_tools([overrides], root)
    replace = ["fit_geometry", "submit_actions"]
    with efe(repl=True) as (sim, backend, _, _):
        backend.wait_ready()
        with pytest.raises(ValueError, match="Duplicate tool"):
            Tools(backend, bundles=bundles, bundle_root=root)
        tools = Tools(backend, repl=True, bundles=bundles, bundle_root=root, exclude=["transform_pose"], replace=replace)
        with listen(tools_handler(tools, "test")) as address:
            monkeypatch.setenv("PI_EMBODIED_TOOLS_URL", address)
            monkeypatch.setenv("PI_EMBODIED_TOOLS_TOKEN", "test")
            robot = ReplRobot()
            declared = {t["name"]: t for t in robot.tools.list()}
            replaced = robot.help("fit_geometry")
            assert replaced["inputSchema"] == declared["fit_geometry"]["inputSchema"]
            assert replaced["source"] == "external:my-tools" and replaced["version"] == "v2"
            assert replaced["sha256"] == bundles[0].sha256
            assert "transform_pose" not in declared and "transform_pose" not in robot.brief()["methods"]
            with pytest.raises(AttributeError):
                robot.help("transform_pose")
            assert robot.call("transform_pose", {})["isError"]
            assert robot.fit_geometry(n=3)["value"] == {"custom": 3}
            assert robot.fit_geometry(n="bad")["isError"]
            backend.methods = MethodRelease(EMBODIED / "skills/general", sim.spec)
            assert robot.submit("joint_position", [0, 0, 0, 0], request_id="a").status == "not_started"
            assert sim.step == 0
            body, = backend.methods.blocks("call", ["measure-a-feature"])
            backend.methods.confirm({"input": [{"type": "function_call_output", "call_id": "call",
                                                "output": "Method selection call\n" + body}]})
            for _ in range(2):
                receipt = robot.submit("joint_position", [0, 0, 0, 0], request_id="a")
                assert receipt.status == "completed"
            assert sim.step == 1
            measured = records(backend.resources.directory / "receipts.jsonl")[-1]
            assert receipt.request_id == measured["request_id"] and receipt.images
            payload, parts = unpack(backend.resources.path(measured["submission"]).read_bytes())
            assert payload["type"] == "joint_position" and parts["actions"][1].tolist() == [[0, 0, 0, 0]]
            del sim.spec["kinematics"]
            assert "fit_geometry" not in robot.brief(refresh=True)["methods"]
            assert robot.call("fit_geometry", {"n": 3})["isError"]
            log = records(backend.resources.directory / "tool-calls.jsonl")
            assert any(e["tool"] == "execute_joint_trajectory" and e["parent_call_id"] == "a.1" for e in log)
            assert any(e["tool"] == "fit_geometry" and e["version"] == "v2" and e.get("output") for e in log)
    (root / "my-tools/helpers.py").write_text("raise RuntimeError('modified')")
    with pytest.raises(ValueError, match="differs from the prepared bundle"):
        Tools(backend, bundles=bundles, bundle_root=root, replace=replace)


def records(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


def test_four_model_outputs_and_one_cell_inference_with_receipt(tmp_path, efe):
    root = tmp_path / "mounted"
    bundles = stage_tools([EMBODIED / "examples/policies"], root)
    with efe(repl=True) as (sim, backend, _, _):
        sim.spec["action_types"]["ee_delta"] = sim.spec["action_types"]["joint_position"]
        backend.wait_ready()
        tools = Tools(backend, repl=True, bundles=bundles, bundle_root=root)
        receipts = CellReceipts()
        with listen(tools_handler(tools, "test", receipts=receipts)) as address:
            env = {"PI_EMBODIED_TOOLS_URL": address, "PI_EMBODIED_TOOLS_TOKEN": "test",
                   "PYTHONPATH": str(EMBODIED), "PATH": os.environ["PATH"]}
            kernel = PythonKernel(tmp_path, env, backend.deadline, backend.resources, max_images=20, receipts=receipts)
            try:
                result = kernel.run("""obs = robot.observe(depth=True)
from PIL import Image
frame = np.asarray(Image.open(obs.images[0]['path']))
p = robot.call("demo_vla", {"rgb": frame.tolist(), "instruction": "approach the bright column"})
args = {"position": [0,0,0], "goal": [0.1,0.2,0.3]}
w = robot.call("demo_wam", {**args, "candidates": [[0,0,0], p["value"]["actions"][0][:3]]})
assert len(w["value"]["predictions"]) == 2
nav = robot.call("demo_vln", {"position": [0,0], "waypoint": [0,0]})
assert nav["value"]["stop"] and nav["value"]["velocity_xy"] == [0, 0]
assert len(robot.call("demo_rl", args)["value"]["actions"][0]) == 4
action = p["value"]
r = robot.submit(action["action_type"], action["actions"], proposal_id=p["call_id"], cameras=[])
print(r.status, r.request_id, r.feedback["control_steps"])
""")
            finally:
                kernel.close()
        assert not result["isError"], result["modelText"]
        assert sim.step == 1 and result["value"]["stdout"].startswith("completed ")
        logs = records(backend.resources.directory / "tool-calls.jsonl")
        inference, = [e for e in logs if e["tool"] == "demo_vla"]
        action, = [e for e in logs if e.get("operation") == "submit"]
        assert inference["source"] == "external:policies" and inference["version"] == bundles[0].sha256
        assert action["cell"] == inference["cell"] == 1 and action["proposal_id"] == inference["call_id"]
        receipt = records(backend.resources.directory / "receipts.jsonl")[-1]
        assert action["request_id"] == receipt["request_id"] and receipt["feedback"]["control_steps"] == 1
        assert set(result["value"]["robotics_tools"]) >= {"demo_wam", "demo_rl", "demo_vln", "demo_vla", "submit_actions"}


def test_empty_selection_starts_stock_pi_python(tmp_path, monkeypatch, efe):
    packets = []
    class Provider(Handler):
        def do_POST(self):
            packets.append(json.loads(self.body()))
            code = ("assert 'read_method' not in globals() and robot.tools.list() == []\n"
                    "assert 'capabilities' not in robot.brief()['methods']\nprint(6 * 7)")
            events = responses_stream(1, call=("python", {"code": code})) if len(packets) == 1 else responses_stream(2, text="Done.")
            self.reply(200, event_bytes(events), "text/event-stream")

    profile = load_profile(PROFILE_FILE, "sol")
    monkeypatch.setenv(profile["key_env"], "test")
    with efe() as (sim, _, _, endpoint), listen(Provider) as upstream:
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        result = run_trial({"manifest": {"skill_reading": "off", "official_tools": "off"}, "endpoint": endpoint,
                            "instruction": "Compute six times seven.", "workspace": tmp_path / "work",
                            "output": tmp_path / "trial", "cutoff_seconds": 35}, profile)
    assert result["skills"] == result["tools"] == []
    assert [p for p, *_ in sim.calls] == ["/spec", "/status"]
    assert all([t["name"] for t in packet["tools"]] == ["python"] for packet in packets)
    assert "read_method" not in packets[0]["tools"][0]["description"] and any("42" in body for _, body in tool_outputs(packets[1]))


def test_local_function_registration(efe):
    with efe(repl=True) as (_, _, service, _):
        def echo(ctx, args):
            return args["message"]
        service.registry.register(Tool("echo", "Return a message.", {"type": "object"}, echo))
        assert service.call("echo", {"message": "recorded"})["value"] == "recorded"
        assert any(entry["source"] == "local" and entry["version"] for entry in service.inventory())
