import json
import os
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import numpy as np
import pytest

from pi_embodied.client import RobotTools
from pi_embodied.repl import PythonKernel
from pi_embodied.repl_bridge import CELL_HEADER, CellReceipts, cell_scope
from pi_embodied.servers import listen, tools_handler
from pi_embodied.wire import RCB1, pack, unpack


def http(url, *, data=None, headers=None):
    request = Request(url, data=data, headers=headers or {})
    try:
        reply = urlopen(request)
    except HTTPError as error:
        reply = error
    with reply:
        return SimpleNamespace(status_code=reply.status, headers=reply.headers, content=reply.read())


def test_worker_does_not_import_or_patch_the_public_client(efe, tmp_path):
    module = tmp_path / "rcb_client.py"
    module.write_text(
        "requests = original_transport = object()\n"
        "class Robot:\n"
        "    def _post(self): return 'native'\n"
        "original_post = Robot._post\n"
    )
    journal = CellReceipts()
    with efe() as (sim, host, tools, _), listen(tools_handler(tools, "test", receipts=journal)) as address:
        host.wait_ready()
        env = {"PYTHONPATH": os.pathsep.join([str(tmp_path), str(Path(__file__).resolve().parents[1])]),
               "SIM_URL": address + "public", "PI_EMBODIED_TOOLS_URL": address, "PI_EMBODIED_TOOLS_TOKEN": "test"}
        kernel = PythonKernel(tmp_path, env, host.deadline, host.resources, max_images=20, receipts=journal)
        try:
            reply = kernel.run("""import sys
assert "rcb_client" not in sys.modules
import rcb_client
assert rcb_client.requests is rcb_client.original_transport
assert rcb_client.Robot._post is rcb_client.original_post
assert rcb_client.Robot()._post() == "native"
moved = robot.submit_actions(action_type="joint_position", actions=[0.4, 0.3, 0.2, 0.1], cameras=[])
assert not moved["isError"]
raise RuntimeError("after tool submission")""")
        finally:
            kernel.close()
        assert "RuntimeError: after tool submission" in reply["modelText"]
        action, = reply["value"]["actions"]
        assert action["source"] == "robotics_tool" and action["operation"] == "submit_actions"
        assert action["status"] == "completed" and action["feedback"]["control_steps"] == 1
        assert action["observation"] == host.saved()["id"] and action["observation"] in reply["modelText"]
        assert [path for path, _, _ in sim.calls] == ["/spec", "/submit"]


def test_public_requests_are_transparent_and_excluded_from_tool_cell_receipts(efe):
    journal = CellReceipts()
    with efe() as (sim, robot, tools, _), listen(tools_handler(tools, "test", receipts=journal)) as address:
        robot.wait_ready()
        rows = np.array([[0.4, 0.3, 0.2, 0.1]], dtype=np.float64)
        submitted = pack({"type": "joint_position", "cameras": []}, rows)
        with journal.capture() as cell:
            reply = http(address + "public/submit", data=submitted, headers={CELL_HEADER: cell.token, "Content-Type": RCB1})
        saved = robot.saved()
        assert reply.status_code == 200 and "X-Pi-Embodied-Observation" not in reply.headers
        assert reply.content == Path(saved["resources"]["raw"]["path"]).read_bytes()
        assert unpack(reply.content)[0] == saved["meta"]
        assert journal.entries(cell) == []
        assert [path for path, _, _ in sim.calls] == ["/spec", "/submit"]
        np.testing.assert_array_equal(sim.calls[-1][2], rows)


def test_controller_uses_native_bytes_without_later_cell_attribution(efe):
    scope = CellReceipts()
    with efe() as (sim, robot, tools, _), listen(tools_handler(tools, "test", receipts=scope)) as address:
        robot.wait_ready()
        robot.change_controller("controller")
        request = {"cameras": [], "video": "none"}
        with scope.capture() as cell:
            native = http(address + "public/controller/controller/observe", data=pack(request),
                          headers={"Content-Type": RCB1, CELL_HEADER: cell.token})
            assert native.status_code == 200
            assert unpack(native.content)[0]["control_steps"] == 0
        assert not scope.entries(cell)
        assert [path for path, _, _ in sim.calls] == ["/spec", "/observe"]


@pytest.mark.parametrize(("operation", "name", "args"), [
    ("fk", "forward_kinematics", {"q": [0.1, 0.2, 0.3], "links": ["hand_tcp"]}),
    ("ik", "solve_ik", {"targets": {"hand_tcp": [0.1, 0.2, 0.3, 1., 0., 0., 0.]}}),
])
def test_kinematics_through_native_and_tool_share_service_request(efe, monkeypatch, operation, name, args):
    scope = CellReceipts()
    with efe() as (sim, robot, tools, _), listen(tools_handler(tools, "test", receipts=scope)) as address:
        robot.wait_ready()
        monkeypatch.setenv("PI_EMBODIED_TOOLS_URL", address)
        monkeypatch.setenv("PI_EMBODIED_TOOLS_TOKEN", "test")
        payload = {"op": operation, **args}
        with scope.capture() as cell, cell_scope(cell.token):
            native = http(address + "public/kinematics",
                          data=json.dumps(payload).encode(),
                          headers={"Content-Type": "application/json", CELL_HEADER: cell.token})
            tool = RobotTools().call(name, args)
        assert not tool["isError"]
        assert json.loads(native.content) == {key: value for key, value in tool["value"].items() if key != "result_ref"}
        assert sim.calls[-2:] == [("/kinematics", payload, None)] * 2
        assert not scope.entries(cell)
