import io
import json
from pathlib import Path
from threading import Thread
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from PIL import Image
import pytest

from pi_embodied.repl import PythonKernel, repl_handler
from pi_embodied.repl_bridge import CELL_HEADER, CellReceipts
from pi_embodied.resources import Resources
from pi_embodied.servers import Handler, listen
from pi_embodied.wire import Deadline


@pytest.fixture
def session(tmp_path, monkeypatch):
    monkeypatch.setenv("TEST_DEPLOYMENT_KEY", "supervisor-only")
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    resources = Resources(tmp_path / "resources", workspace)
    env = {"PYTHONPATH": str(Path(__file__).resolve().parents[1])}
    workers = []

    def create(*, env_overrides=None, max_images=20, receipts=None):
        kernel = PythonKernel(workspace, {**env, **(env_overrides or {})}, Deadline(time.time() + 15),
                              resources, max_images=max_images, receipts=receipts)
        workers.append(kernel)
        return kernel

    yield create, resources
    for kernel in workers:
        kernel.close()


def test_python_namespace_stdout_stderr_workspace_and_errors(session):
    create, resources = session
    kernel = create()
    with listen(repl_handler(kernel, "local-token")) as url:
        def call(code, token="local-token"):
            request = Request(url + "python", data=json.dumps({"code": code}).encode(),
                              headers={"Authorization": f"Bearer {token}"})
            with urlopen(request, timeout=5) as response:
                return json.load(response)

        with pytest.raises(HTTPError) as denied:
            call("None", "wrong-token")
        assert denied.value.code == 401
        first = call("import os, sys\nfrom pathlib import Path\n"
                     "assert __name__ == '__main__' and vars(sys.modules[__name__]) is globals()\n"
                     "Path('gen.py').write_text('value = 42')\n"
                     "import gen\nprint('hello'); print('stderr here', file=sys.stderr)\n"
                     "assert not os.environ.get('TEST_DEPLOYMENT_KEY')\nx = gen.value\nx + 1")
        assert first["value"]["stdout"] == "hello\n"
        assert first["value"]["stderr"] == "stderr here\n"
        assert first["value"]["result"] == "43"
        assert first["modelText"] == "hello\n\nStandard error\nstderr here\n\n43"
        assert (resources.workspace / "gen.py").is_file()
        error = call("y = x + 1\nprint(y)\nraise RuntimeError('cell error')")
        assert error["value"]["stdout"] == "43\n" and error["isError"]
        assert "RuntimeError: cell error" in error["value"]["error"]
        final = call("x + y")
        assert final["value"]["result"] == "85" and not final["isError"]


def test_python_displays_order_and_selected_action_evidence(session):
    create, resources = session
    with io.BytesIO() as png:
        Image.new("RGB", (1, 1), "green").save(png, "PNG")
        current = resources.save(png.getvalue(), "image/ego", codec="png", observation="observation:sit", camera="ego")

    submissions = []

    class RobotService(Handler):
        def do_POST(self):
            call = json.loads(self.body())
            submissions.append(call)
            assert call["name"] == "repl_action" and call["arguments"]["operation"] == "submit"
            self.json(200, {"value": {"status": "completed", "before": "observation:before-sit",
                                     "after": current["observation"], "ego_image": current,
                                     "feedback": {"pelvis_rise_m": 0.32, "actions_left": 9}},
                            "images": [], "isError": False})

    with listen(RobotService) as address:
        kernel = create(env_overrides={"PI_EMBODIED_TOOLS_URL": address, "PI_EMBODIED_TOOLS_TOKEN": "tool-token"},
                        max_images=3)
        response = kernel.run("from PIL import Image\nImage.new('RGB', (1,1), 'red').save('view.png')\n"
                              "show('view.png')\n"
                              "out = robot.submit('skill', [[0]], cameras=['ego'])\n"
                              "show(out)\n"
                              "Image.new('RGB', (1,1), 'blue').save('view.png')\n"
                              "show('view.png')\nshow(np.zeros((1,1,3), dtype=np.uint8))")
        assert not response["isError"] and len(submissions) == 1
        assert response["value"]["images_omitted"] == 1
        assert response["value"]["action_feedback"] == [{"observation": "observation:sit",
                    "feedback": {"pelvis_rise_m": 0.32, "actions_left": 9}, "display": 2,
                    "resource_id": current["id"], "image_index": 0}]
        assert response["images"][0]["resource_id"] == current["id"]
        assert response["images"][0]["observation_id"] == "observation:sit"
        assert response["images"][0]["camera"] == "ego"
        assert f"Action feedback observation:sit resource_id={current['id']}" in response["modelText"]
        assert "image=1" not in response["modelText"]
        pixels = []
        for picture in response["images"]:
            with Image.open(picture["path"]) as png:
                pixels.append(png.getpixel((0, 0)))
        assert pixels == [(0, 128, 0), (0, 0, 255), (0, 0, 0)]
        next_cell = kernel.run("out.observation")
        assert next_cell["value"]["result"] == repr("observation:sit")
        assert not next_cell["images"] and not next_cell["value"]["action_feedback"]
        repeated = kernel.run("show(out)")
        assert len(repeated["images"]) == len(repeated["value"]["action_feedback"]) == 1
        clipped = kernel.run("show(out)\nfor i in range(3): show(np.full((1,1,3), i, dtype=np.uint8))")
        evidence, = clipped["value"]["action_feedback"]
        assert evidence["image_index"] is None and evidence["resource_id"] == current["id"]
        assert f"Action feedback observation:sit resource_id={current['id']}" in clipped["modelText"]
        assert current["id"] not in {ref["resource_id"] for ref in clipped["images"]}
        assert len(submissions) == 1


def test_python_show_observation_uses_camera_order_and_image_limit(session):
    create, resources = session
    pictures = []
    for camera, color in (("right", "green"), ("left", "blue"), ("center", "red")):
        with io.BytesIO() as png:
            Image.new("RGB", (1, 1), color).save(png, "PNG")
            picture = resources.save(png.getvalue(), f"image/{camera}", codec="png", observation="observation:multi")
        pictures.append({"path": picture["path"], "mimeType": "image/png", "camera": camera})

    requests = []

    class RobotService(Handler):
        def do_POST(self):
            call = json.loads(self.body())
            requests.append(call["arguments"])
            self.json(200, {"value": {"status": "completed", "after": "observation:multi",
                                     "feedback": {"control_steps": 9}},
                            "images": pictures, "isError": False})

    with listen(RobotService) as address:
        kernel = create(env_overrides={"PI_EMBODIED_TOOLS_URL": address, "PI_EMBODIED_TOOLS_TOKEN": "tool-token"},
                        max_images=2)
        response = kernel.run("show(robot.observe(cameras=['right', 'left', 'center']))")
    assert requests == [{"operation": "observe", "arguments": {"cameras": ["right", "left", "center"]}}]
    assert not response["isError"] and response["value"]["action_feedback"] == []
    assert response["value"]["images_omitted"] == 1
    colors = []
    for item in response["images"]:
        with Image.open(item["path"]) as png:
            colors.append(png.getpixel((0, 0)))
    assert colors == [(0, 0, 255), (255, 0, 0)]
    assert [item["camera"] for item in response["images"]] == ["left", "center"]
    assert all(item["observation_id"] == "observation:multi" for item in response["images"])


def test_long_cell_streams_and_errors_have_complete_saved_files(session):
    create, _ = session
    kernel = create()
    text = "prefix" + "X" * 5000 + "suffix"
    result = kernel.run(f"import sys\nlong_text = {text!r}\n"
                        "print(long_text)\nprint(long_text, file=sys.stderr)\nlong_text")
    value = result["value"]
    assert len(value["stdout"]) < len(text) and len(value["result"]) < len(text)
    assert Path(value["output_files"]["stdout"]["path"]).read_text() == text + "\n"
    assert Path(value["output_files"]["stderr"]["path"]).read_text() == text + "\n"
    assert Path(value["output_files"]["result"]["path"]).read_text() == repr(text)
    assert "Read full result at " + value["output_files"]["result"]["path"] in result["modelText"]
    error = kernel.run("raise RuntimeError(long_text)")
    trace = Path(error["value"]["output_files"]["error"]["path"]).read_text()
    assert trace.startswith("Traceback") and trace.endswith(f"RuntimeError: {text}")
    assert error["isError"] and "suffix" in error["modelText"] and len(error["value"]["error"]) < len(text)


def test_omitted_generated_images_are_immutable_reopenable_resources(session, monkeypatch):
    create, _ = session
    kernel = create(max_images=1)
    response = kernel.run("frame = np.zeros((4,4,3), dtype=np.uint8)\nshow(frame)\nframe[:] = 255\nshow(frame)")
    assert response["value"]["images_omitted"] == 1
    earlier, latest = response["value"]["image_refs"]
    assert not earlier["shown"] and latest["shown"] and earlier["resource_id"] != latest["resource_id"]
    assert earlier["resource_id"] in response["modelText"]
    reopened = kernel.run(f"show({earlier['resource_id']!r})")
    assert reopened["images"][0]["resource_id"] == earlier["resource_id"]
    with Image.open(reopened["images"][0]["path"]) as png:
        assert png.getpixel((0, 0)) == (0, 0, 0)
    monkeypatch.setattr("pi_embodied.repl.MAX_IMAGE_BYTES", 2)
    oversized = kernel.run("show(frame)")
    assert not oversized["images"] and oversized["value"]["images_omitted"] == 1
    assert oversized["value"]["image_refs"][0]["resource_id"] == latest["resource_id"]


@pytest.mark.parametrize("crash", [False, True])
def test_all_displays_have_reopenable_references_beyond_128_events(session, crash):
    create, resources = session
    kernel = create(max_images=2)
    with io.BytesIO() as png:
        Image.new("RGB", (1, 1), "red").save(png, "PNG")
        first = resources.save(png.getvalue(), "image/camera", codec="png", observation="obs:first", camera="camera")
    source = f"show({first['id']!r})\nfor i in range(145): show(np.full((2,2,3), i, dtype=np.uint8))"
    response = kernel.run(source + ("\nimport os\nos._exit(1)" if crash else ""))
    assert response["isError"] == crash
    value = response["value"]
    assert value["images_omitted"] == 144 and len(value["image_refs"]) <= 8
    manifest = value["image_manifest"]
    assert manifest["path"] in response["modelText"] and manifest["count"] == 146
    entries = [json.loads(line) for line in Path(manifest["path"]).read_text().splitlines()]
    assert [entry["display"] for entry in entries] == list(range(1, 147))
    assert all(resources.describe(entry["resource_id"])["path"] == entry["path"] for entry in entries)
    assert entries[0]["resource_id"] == first["id"] and entries[0]["observation_id"] == "obs:first"
    assert [entry["resource_id"] for entry in entries[-2:]] == [p["resource_id"] for p in response["images"]]
    assert len({entry["resource_id"] for entry in entries}) == 146
    reopened = kernel.run(f"show({entries[0]['resource_id']!r})\nshow({entries[64]['resource_id']!r})")
    assert [p["resource_id"] for p in reopened["images"]] == [entries[0]["resource_id"], entries[64]["resource_id"]]
    with Image.open(reopened["images"][1]["path"]) as image:
        assert image.getpixel((0, 0)) == (63, 63, 63)


def test_assigned_action_survives_cell_exception_and_merges_per_cell_receipt(session):
    create, _ = session
    receipts = CellReceipts()

    class RobotService(Handler):
        def do_POST(self):
            scope = receipts.find(self.headers.get(CELL_HEADER))
            assert scope is not None
            call = json.loads(self.body())
            assert call["arguments"]["operation"] == "submit"
            saved = scope.begin("robotics_tool", "/submit", "request:armed")
            action = {"request_id": "request:armed", "status": "completed", "after": "observation:armed",
                      "feedback": {"control_steps": 42, "executed_rows": 2}}
            scope.finish(saved, action)
            self.json(200, {"value": action, "images": [], "isError": False})

    with listen(RobotService) as address:
        kernel = create(env_overrides={"PI_EMBODIED_TOOLS_URL": address, "PI_EMBODIED_TOOLS_TOKEN": "tool-token"},
                        receipts=receipts)
        response = kernel.run("receipt = robot.submit('joint_position', [[0]])\nraise IndexError('after motion')")
        assert len(response["value"]["actions"]) == 1
        record = response["value"]["actions"][0]
        assert record["request_id"] == "request:armed" and record["status"] == "completed"
        assert '"control_steps":42' in response["modelText"]
        assert response["modelText"].index("Robot action receipts") < response["modelText"].index("IndexError")
        assert response["isError"] and not kernel.run("receipt.after")["value"]["actions"]


def test_image_count_uses_model_profile(session):
    create, _ = session
    kernel = create(max_images=11)
    response = kernel.run("for i in range(12): show(np.full((1,1,3), i, dtype=np.uint8))")
    assert response["value"]["image_limit"] == 11
    assert len(response["images"]) == 11 and response["value"]["images_omitted"] == 1


def test_timeout_concurrency_and_crash_recover_only_on_next_explicit_cell(session):
    create, resources = session
    kernel = create()
    kernel.run("x = 42")
    results = []
    thread = Thread(target=lambda: results.append(kernel.run("from pathlib import Path\n"
                    "import time\nPath('cell-started').touch()\ny=2\ntime.sleep(30)", timeout_seconds=0.8)))
    thread.start()
    deadline = time.monotonic() + 2
    while not (resources.workspace / "cell-started").is_file() and time.monotonic() < deadline:
        time.sleep(0.01)
    try:
        assert kernel.run("x = 100")["value"]["status"] == "busy"
    finally:
        thread.join(timeout=3)
    assert results[0]["value"]["status"] == "timed_out" and results[0]["value"]["state_preserved"]
    assert kernel.run("x + y")["value"]["result"] == "44"

    crashed = kernel.run("import os\nfrom pathlib import Path\n"
                         "with Path('attempts').open('a') as f: f.write('once\\n')\nos._exit(1)")
    assert crashed["isError"] and not crashed["value"]["state_preserved"]
    recovered = kernel.run("'x' in globals()")
    assert recovered["value"]["result"] == "False" and recovered["value"]["worker_restarted"]
    assert (resources.workspace / "attempts").read_text() == "once\n"


def test_trial_deadline_ends_python_execution(session):
    create, resources = session
    kernel = create()
    assert not kernel.run("from pathlib import Path\nimport time")["isError"]
    kernel.deadline = Deadline(time.time() + 0.25)
    expired = kernel.run("Path('started').touch()\ntime.sleep(30)")
    assert expired["value"]["status"] == "expired" and not expired["value"]["state_preserved"]
    assert (resources.workspace / "started").is_file()
    assert kernel.run("Path('must-not-start').touch()")["value"]["status"] == "expired"
    assert not (resources.workspace / "must-not-start").exists()
