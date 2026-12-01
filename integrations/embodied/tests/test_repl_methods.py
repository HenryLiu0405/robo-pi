import json
import os
from pathlib import Path
import re

import numpy as np
import pytest

from pi_embodied.controller import Controllers
from pi_embodied.profiles import load_profile
from pi_embodied.repl import PythonKernel
from pi_embodied.repl_bridge import CellReceipts
from pi_embodied.repl_methods import FIRST_ACTION, MethodRelease, tool_outputs
from pi_embodied.servers import Handler, listen, tools_handler
from pi_embodied.trial import ROOT, run_trial
from pi_embodied.wire import JSON, RCB1, pack
from skill_cases_alignment_controls import bindings, configure_capture, pose
from test_model_gateway import PROFILE_FILE, event_bytes, google_stream, responses_stream


EMBODIED = ROOT / "integrations/embodied"
LIBRARY = EMBODIED / "skills/general"


@pytest.mark.parametrize("model", ["astra", "gemini"])
def test_all_method_bodies_reach_next_provider_request_and_gate_first_action(tmp_path, efe, monkeypatch, model):
    profile = load_profile(PROFILE_FILE, model)
    monkeypatch.setenv(profile["key_env"], "test")
    requests, steps = [], []
    google = profile["api"] == "google-generative-ai"

    class Provider(Handler):
        def do_POST(self):
            payload = json.loads(self.body())
            number = len(requests)
            requests.append(payload)
            steps.append(sim.step)
            code = None
            if number < len(names):
                code = f"print('x'*6000)\nread_method({names[number]!r})"
                if number == 0:
                    code += "\na=robot.submit('joint_position',[1,2,3,0],request_id='first')\nprint(a.error)"
                elif number == 1:
                    code += "\na=robot.submit('joint_position',[1,2,3,0],request_id='first')\nprint(a.status)"
            stream = google_stream if google else responses_stream
            events = stream(number, call=("python", {"code": code})) if code else stream(number, text="Done.")
            if number == 0:
                # A second tool call already queued by the same model response must also be refused.
                second = stream(100, call=("python", {"code": "print(robot.submit('joint_position',[4,3,2,1]).error)"}))
                if google:
                    events[0]["candidates"][0]["content"]["parts"].extend(second[0]["candidates"][0]["content"]["parts"])
                else:
                    second[0]["output_index"] = 1
                    events.insert(1, second[0])
                    events[-1]["response"]["output"].extend(second[-1]["response"]["output"])
            self.reply(200, event_bytes(events), "text/event-stream")

    instruction = "Use public measurements to choose the next action."
    output = tmp_path / "trial"
    with efe() as (sim, _, _, endpoint), listen(Provider) as upstream:
        release = MethodRelease(LIBRARY, sim.spec)
        names = list(release.index)
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        run_trial({"endpoint": endpoint, "output": output, "workspace": tmp_path / "work", "cutoff_seconds": 120,
                   "instruction": instruction, "mode": "standard",
                   "manifest": {"execution_mode": "repl", "general_skills": "on"}}, profile)
        assert [path for path, *_ in sim.calls] == ["/spec", "/submit", "/status"]
    assert steps[:3] == [0, 0, 1]
    assert len(requests) == 36
    first = requests[0]
    actual_prompt = (first["contents"][0]["parts"][0]["text"] if google else next(
        part["text"] for item in first["input"] if item.get("role") == "user" for part in item["content"]))
    assert actual_prompt == instruction
    first_results = list(tool_outputs(requests[1]))
    assert len(first_results) == 2 and all(FIRST_ACTION in text for _, text in first_results)
    for name, payload in zip(names, requests[1:]):
        assert any(release.bodies[name] in text for _, text in tool_outputs(payload))
    logs = [json.loads(line) for line in (output / "model-requests.jsonl").read_text().splitlines()]
    assert [r["method"] for entry in logs for r in entry.get("methods_delivered", [])] == names


def test_gate_covers_all_public_effects_and_controller_start(efe, tmp_path):
    with efe(mode="realtime", repl=True) as (sim, robot, tools, _):
        robot.wait_ready()
        robot.methods = MethodRelease(LIBRARY, sim.spec)
        controllers = Controllers(robot, tmp_path, {})
        for cmd in ("run_episode", "start"):
            with pytest.raises(ValueError, match="read_method"):
                controllers.command(cmd, {})
        for path, payload in (("/reset", {}), ("/finish", {}), ("/observe", {"seconds": .1}), ("/submit", {})):
            response, receipt = robot.exchange("POST", path, pack(payload), RCB1)
            assert response.status == 428 and receipt["status"] == "not_started"
        assert tools.call("watch", {"seconds": .1}, "w")["isError"]
        assert [path for path, *_ in sim.calls] == ["/spec"]
        assert robot.exchange("POST", "/observe", b"{}", JSON)[0].status == 200
        assert not tools.call("solve_ik", {"targets": {"hand_tcp": [0,0,1,1,0,0,0]}}, None)["isError"]
        name = "verify-the-lift"
        body, = robot.methods.blocks("initial", [name])
        assert not robot.methods.confirm({"input": [{"role": "user", "content": body}]})
        assert not robot.methods.confirm({"input": [{"type": "function_call_output", "call_id": "initial",
                          "output": "Method selection initial\n" + body[:-8]}]})
        assert not robot.methods.delivered
        assert not list(tmp_path.glob("controller-runs/*"))


@pytest.mark.parametrize("backend", ["ee_pose", "joint_position"])
@pytest.mark.parametrize(("front_px", "next_xy"), [(12, [.198, .15]), (10, [.09, .18])])
def test_released_rail_method_changes_the_native_command(efe, tmp_path, backend, front_px, next_xy):
    with efe(cameras=2, repl=True) as (sim, robot, tools, _):
        if backend == "ee_pose":
            sim.spec["action_types"]["ee_pose"]["frame"] = "absolute world frame"
        else:
            del sim.spec["action_types"]["ee_pose"]
        configure_capture([(front_px, 4), (2, 12), (18, 15)])(sim)
        # Both backends see the identical calibrated scene after the first physical probe.
        capture = sim.observation
        sim.observation = lambda req, n=None: capture({**req, "type": "ee_pose"}, n)
        robot.wait_ready()
        body = MethodRelease(LIBRARY, sim.spec).bodies["slide-on-a-rail"]
        setup = bindings(3, pull_row=pose(), recontact_row=pose(x=.09,y=.18), rail_unit=[1.,0.,0.],
                         mark_to_tcp=[.01,0.,0.], front_before=[.10,.04,1.], frame_before=[.02,.12,1.],
                         wrist_before=[.15,.15,1.], goal_m=.028, noise_m=.005, stop_margin_m=.003, max_step_m=.015)
        # A calibrated planar two-link arm plus a vertical slide; reconstruct XY independently below.
        converter = """def joint_rows_for_pose(row):
    x,y,z = row[:3]
    elbow = np.arccos((x*x+y*y-.32)/.32)
    shoulder = np.arctan2(y,x) - elbow/2
    return [shoulder,elbow,z-.75,row[-1]]
"""
        blocks = re.findall(r"^```python\n(.*?)^```", body, re.MULTILINE | re.DOTALL)
        with listen(tools_handler(tools, "test")) as address:
            env = {"PYTHONPATH": str(EMBODIED), "PI_EMBODIED_TOOLS_URL": address, "PI_EMBODIED_TOOLS_TOKEN": "test"}
            kernel = PythonKernel(tmp_path, env, robot.deadline, robot.resources, max_images=20)
            try:
                reply = kernel.run("\n".join([setup, converter, *blocks]))
            finally:
                kernel.close()
        assert not reply["isError"], reply["modelText"]
        submits = [(meta["type"], rows) for path, meta, rows in sim.calls if path == "/submit"]
        assert len(submits) == 2 and all(kind == backend for kind, _ in submits)
        row, = submits[-1][1]
        if backend == "joint_position":
            a, b, vertical, grip = row
            assert vertical == .25 and grip == .7
            measured = [.4*(np.cos(a)+np.cos(a+b)), .4*(np.sin(a)+np.sin(a+b))]
        else:
            assert len(row) == 8
            measured = row[:2]
        np.testing.assert_allclose(measured, next_xy)


def test_native_bound_observations_and_original_controller(efe, tmp_path):
    client_dir = Path(os.environ.get("PI_TEST_EFE_TOOLS", tmp_path / "public-tools"))
    if "PI_TEST_EFE_TOOLS" not in os.environ:
        client_dir.mkdir()
        (client_dir / "rcb_client.py").write_text("""import os, requests, numpy as np
from pi_embodied.wire import pack, unpack
class Result:
    def __init__(self, meta, parts):
        self.meta = meta
        self.last_depth = {k.split('/',1)[1]: v[1] for k,v in parts.items() if k.startswith('last_depth/')}
class Robot:
    def __init__(self, base=None):
        self.base = base or os.environ['SIM_URL']
        self.spec = requests.get(self.base+'/spec').json()
    def _post(self,path,body):
        r=requests.post(self.base+path,data=body,headers={'Content-Type':'application/x-rcb1'})
        if not r.ok: raise ValueError(r.json()['error'])
        return Result(*unpack(r.content))
    def get_obs(self,depth=False,seconds=0):
        return self._post('/observe',pack({'depth':'last' if depth else 'none','seconds':seconds}))
    def ik(self,targets):
        return requests.post(self.base+'/kinematics',json={'op':'ik','targets':targets}).json()
    def fk(self,q):
        return requests.post(self.base+'/kinematics',json={'op':'fk','q':q}).json()
    def submit(self,kind,rows,cameras=None):
        return self._post('/submit',pack({'type':kind,'cameras':cameras},np.array(rows)))
""")
    with efe(protocol="eai-standard/2.2", repl=True) as (sim, robot, tools, _):
        robot.wait_ready()
        receipts = CellReceipts()
        env = {"PYTHONPATH": os.pathsep.join((str(client_dir), str(EMBODIED))), "PI_EMBODIED_TOOLS_TOKEN": "test",
               "PI_EMBODIED_NATIVE_TOOLS": "1", "PATH": os.environ["PATH"]}
        ctrl = Controllers(robot, tmp_path, env)
        with listen(tools_handler(tools, "test", ctrl, receipts=receipts)) as address:
            env.update(SIM_URL=address+"public", PI_EMBODIED_TOOLS_URL=address)
            kernel = PythonKernel(tmp_path, env, robot.deadline, robot.resources, max_images=20, receipts=receipts)
            try:
                reply = kernel.run("""from rcb_client import Robot, Result
r=Robot()
a=r.get_obs(depth=True)
assert isinstance(a, Result) and a.last_depth['camera'][0,1] == 2
assert 'observation_id' not in a.meta and a.observation_id and a.request_id
""")
                assert not reply["isError"], reply["modelText"]
                sim.calibration["extrinsic_cv"][0][3] = -3
                reply = kernel.run("b=r.get_obs(depth=True)")
                assert not reply["isError"], reply["modelText"]
                count = len(sim.calls)
                reply = kernel.run("""assert a.observation_id != b.observation_id
assert r.tools is robot
points = [r.tools.pixel_to_world(observation=o, camera='camera', pixels=[[1,0]])['value'] for o in (a,b)]
assert [p['basis']['observation'] for p in points] == [a.observation_id,b.observation_id]
assert points[0]['points'] == [[2.,0.,2.]] and points[1]['points'] == [[4.,0.,2.]]
assert a.receipt['observation'] == a.observation_id and a.images and a.status=='completed'
""")
                assert not reply["isError"], reply["modelText"]
                assert len(sim.calls) == count and sim.step == 0
                reply = kernel.run("assert r.ik({'hand_tcp':[1,2,3,1,0,0,0]})['q'] == [1,2,3]\n"
                                   "assert r.fk([1,2,3])['poses']['hand_tcp'][:3] == [1,2,3]")
                assert not reply["isError"], reply["modelText"]
                assert set(reply["value"]["robotics_tools"]) == {"rcb_client.Robot.ik", "rcb_client.Robot.fk"}
                assert sim.step == 0
                count = len(sim.calls)
                robot.methods = MethodRelease(LIBRARY, sim.spec)
                reply = kernel.run("""for effect in (lambda: r.submit('joint_position',[[1,2,3,0]],cameras=[]),
               lambda: r.get_obs(seconds=.1), lambda: robot.run_episode('gen.py')):
    try: effect()
    except (ValueError, OSError) as e: print(e)
    else: raise AssertionError('unexpected first action')
""")
                assert not reply["isError"] and FIRST_ACTION in reply["modelText"]
                assert len(sim.calls) == count and sim.step == 0
                body, = robot.methods.blocks("selected", ["verify-the-lift"])
                robot.methods.confirm({"input": [{"type": "function_call_output", "call_id": "selected",
                                                   "output": "Method selection selected\n" + body}]})
                original = "from rcb_client import Robot\nr=Robot()\nr.submit('joint_position', [[1,2,3,0]], cameras=[])\n"
                script = tmp_path / "gen.py"
                script.write_text(original)
                reply = kernel.run("run=robot.run_episode('gen.py')\nassert run['executed_steps'] == 1,run")
                assert not reply["isError"], reply["modelText"]
                assert script.read_text() == original and sim.step == 1
            finally:
                kernel.close()
                ctrl.close()
