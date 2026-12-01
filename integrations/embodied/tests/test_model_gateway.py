import base64
from copy import deepcopy
from io import BytesIO
import json
from pathlib import Path
import re
import time
from urllib.request import Request, urlopen

import pytest
from PIL import Image

from pi_embodied import trial as trial_module
from pi_embodied.gateway import MAX_EMPTY_ATTEMPTS, Relay
from pi_embodied.image_budget import image_groups, is_google_image, is_responses_image, limit_images
from pi_embodied.profiles import load_profile
from pi_embodied.repl_methods import MethodRelease, tool_outputs
from pi_embodied.resources import sha
from pi_embodied.servers import Handler, listen
from pi_embodied.trial import ROOT, ModelRequestFailed, run_trial
from pi_embodied.wire import Deadline


PROFILE_FILE = ROOT / "integrations/embodied/models.json"


def test_azure_profile_uses_configured_routes(monkeypatch):
    monkeypatch.setenv("AZURE_OPENAI_BASE_URL", "https://primary.example.invalid/openai/v1/")
    monkeypatch.delenv("AZURE_BASE_URL_1")
    profile = load_profile(PROFILE_FILE, "astra")
    assert profile["url"] == "https://primary.example.invalid/openai/v1"
    assert profile["fallbacks"] == []
    monkeypatch.setenv("AZURE_BASE_URL_1", "https://fallback.example.invalid/openai/v1")
    assert load_profile(PROFILE_FILE, "astra")["fallbacks"] == [
        {"url": "https://fallback.example.invalid/openai/v1", "key_env": "AZURE_API_KEY_1"}
    ]
    monkeypatch.delenv("AZURE_OPENAI_BASE_URL")
    with pytest.raises(ValueError, match="Set AZURE_OPENAI_BASE_URL"):
        load_profile(PROFILE_FILE, "astra")


def google_image(filename):
    return {"fileData": {"mimeType": "image/png", "fileUri": f"gs://fixture/{filename}.png"}}


def responses_image(filename):
    return {"type": "input_image", "image_url": f"https://example.invalid/{filename}.png"}


def count_images(payload, api):
    match = is_google_image if api == "google-generative-ai" else is_responses_image
    return sum(match(part) for parts, _, _ in image_groups(payload, api) for part in parts)


def test_request_budgets_preserve_latest_explicit_image_and_tool_results():
    api = "openai-responses"
    responses = {
        "input": [
            {"role": "user", "content": [responses_image("early"), {"type": "input_text", "text": "initial request"}]},
            {"role": "user", "content": [responses_image("latest")]},
            {"type": "function_call_output", "call_id": "obs", "output": [
                {"type": "input_text", "text": "Observation ID obs"},
                *[responses_image(str(i)) for i in range(49)],
            ]},
        ]
    }
    raw = deepcopy(responses)
    outgoing, before, after = limit_images(responses, api, 50)
    assert responses == raw
    assert (before, after) == (51, 50)
    assert count_images(outgoing, api) == 50
    assert outgoing["input"][0]["content"][0]["type"] == "input_text"
    assert outgoing["input"][1]["content"] == [responses_image("latest")]
    assert outgoing["input"][2] == raw["input"][2]
    assert limit_images(outgoing, api, 50) == (outgoing, 50, 50)

    api = "google-generative-ai"
    google = {"contents": [
        {"role": "user", "parts": [google_image("latest")]},
        {"role": "user", "parts": [
            {"functionResponse": {"name": "capture", "response": {"output": "previous"},
                                  "parts": [google_image("previous")]}},
            {"functionResponse": {"name": "capture", "response": {"output": "current"},
                                  "parts": [google_image(str(i)) for i in range(20)]}},
        ]},
    ]}
    raw = deepcopy(google)
    outgoing, before, after = limit_images(google, api, 20)
    assert google == raw
    assert (before, after) == (22, 20)
    assert count_images(outgoing, api) == 20
    assert outgoing["contents"][0] == raw["contents"][0]
    older, newest = [part["functionResponse"] for part in outgoing["contents"][1]["parts"]]
    assert older == {"name": "capture", "response": {"output": "previous", "omitted_images": 1}}
    assert newest["response"] == {"output": "current", "omitted_images": 1}
    assert newest["parts"] == raw["contents"][1]["parts"][1]["functionResponse"]["parts"][1:]


def event_bytes(events):
    return b"".join(b"data: " + json.dumps(event).encode() + b"\n\n" for event in events)


def responses_stream(number, *, call=None, text=None, reasoning=None):
    if call is not None:
        name, arguments = call
        output = {"type": "function_call", "id": f"fc_{number}", "call_id": f"call_{number}",
                  "name": name, "arguments": json.dumps(arguments), "status": "completed"}
    elif reasoning is not None:
        output = reasoning
    else:
        output = {"type": "message", "id": f"msg_{number}", "status": "completed", "role": "assistant",
                  "content": [{"type": "output_text", "text": text, "annotations": []}]}
    return [
        {"type": "response.output_item.done", "output_index": 0, "item": output},
        {"type": "response.completed", "response": {"id": f"resp_{number}", "status": "completed",
                                                      "output": [output], "usage": {"input_tokens": 23,
                                                                                     "output_tokens": 7,
                                                                                     "total_tokens": 30}}},
    ]


def google_stream(number, *, call=None, text=None):
    if call is not None:
        name, arguments = call
        part = {"functionCall": {"name": name, "args": arguments, "id": f"call_{number}"}}
    else:
        part = {"text": text}
    return [{"candidates": [{"content": {"role": "model", "parts": [part]}, "finishReason": "STOP"}],
             "usageMetadata": {"promptTokenCount": 23, "candidatesTokenCount": 7, "totalTokenCount": 30}}]


def test_native_pi_shares_robot_tools_with_a_python_script(tmp_path, monkeypatch, efe):
    profile = load_profile(PROFILE_FILE, "sol")
    monkeypatch.setenv(profile["key_env"], "dummy-provider-key")
    targets = [0.2, 0.3, 0.4, 0.7]
    packets = []
    class Provider(Handler):
        def do_POST(self):
            packets.append(json.loads(self.body()))
            n = len(packets)
            if n == 1:
                code = "obs = robot.observe(depth=True)\nread_method('measure-a-feature')"
            elif n == 2:
                code = f"""from pi_embodied.client import RobotTools
tools = RobotTools()
assert "pixel_to_world" in {{t["name"] for t in tools.list()}}
args = {{"pixels": [[1, 0]], "observation": obs.observation_id}}
assert tools.call("pixel_to_world", args) == robot.pixel_to_world(**args)
args = {{"action_type": "joint_position", "actions": [{targets!r}]}}
push = tools.call("submit_actions", args, call_id="short-push")
assert not push["isError"] and tools.call("submit_actions", args, call_id="short-push") == push
after = push["value"]["observation"]
assert after != obs.observation_id and robot.pixel_to_world(pixels=[[1,0]], observation=after)["value"]["basis"]["observation"] == after
print("shared observations verified")"""
            else:
                code = None
            events = responses_stream(n, call=("python", {"code": code})) if code else responses_stream(n, text="Done.")
            self.reply(200, event_bytes(events), "text/event-stream")

    with efe() as (fixture, _, _, endpoint), listen(Provider) as upstream:
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        trial = run_trial({
            "endpoint": endpoint, "output": tmp_path / "trial", "workspace": tmp_path / "workspace",
            "cutoff_seconds": 35, "instruction": "Measure before and after a short action.", "mode": "standard",
        }, profile)
        assert [path for path, _, _ in fixture.calls] == ["/spec", "/observe", "/submit", "/status"]
        assert fixture.q == targets

    assert trial["observations"] == 2
    assert trial["public_status_source"] == "public_status"
    assert trial["public_status"]["control_steps"] == 1
    assert len(packets) == 3 and any("shared observations verified" in body for _, body in tool_outputs(packets[-1]))


@pytest.mark.parametrize("submission", [
    "robot.submit('skill', [[4, 0.35]], cameras=['ego'], video='none')",
    "robot.submit_actions(action_type='skill', actions=[[4, 0.35]], cameras=['ego'], video='none')",
])
def test_repl_tool_is_exclusive_and_assigned_action_reaches_next_model_request(tmp_path, monkeypatch, efe, submission):
    profile = load_profile(PROFILE_FILE, "astra")
    monkeypatch.setenv(profile["key_env"], "dummy-provider-key")
    requests = []

    class Provider(Handler):
        def do_POST(self):
            requests.append(json.loads(self.body()))
            n = len(requests)
            if n == 1:
                events = responses_stream(n, call=("python", {"code": "import os\nkernel_pid = os.getpid()\n"
                                                             "print(robot.help('submit_actions')['description'])\n"
                                                             "before = robot.observe(cameras=['ego'])\n"
                                                             "show(before.images[0])\nread_method('seat-and-settle')"}))
            elif n == 2:
                sim.q = [42, 58, -0.4258]
                events = responses_stream(n, call=("python", {
                    "code": "assert os.getpid() == kernel_pid\n"
                            f"assigned = {submission}\nraise ValueError('after-submit probe')"
                }))
            else:
                events = responses_stream(n, text="Finished reviewing the action.")
            self.reply(200, event_bytes(events), "text/event-stream")

    output = tmp_path / "trial"
    with efe(protocol="eai-standard/2.1") as (sim, _, _, endpoint), listen(Provider) as upstream:
        sim.cameras = ["ego"]
        sim.spec.update(cameras={"ego": {"rgb": True}}, default_cameras=sim.cameras,
                        proprio_layout=["actions_used", "actions_left", "pelvis_rise_m"])
        sim.spec["action_types"]["skill"]["actions"] = {"4": "sit down; value is the target height"}
        sim.q = [41, 59, -0.263]
        sim.step = 41
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        run_trial({"endpoint": endpoint, "output": output, "workspace": tmp_path / "workspace",
                   "cutoff_seconds": 40, "instruction": "Inspect the result of the action.", "mode": "standard",
                   "manifest": {"execution_mode": "repl", "general_skills": "on"}}, profile)
        assert [path for path, _, _ in sim.calls] == ["/spec", "/observe", "/submit", "/status"]
    assert len(requests) == 3
    for request in requests:
        tool, = request["tools"]
        assert tool["name"] == "python" and set(tool["parameters"]["properties"]) == {"code"}
    description = requests[0]["tools"][0]["description"]
    assert "robot.brief()" in description and "robot.help(name)" in description and "import rcb_client" not in description
    assert description.count("When the next action depends on the outcome, use measured feedback to choose it "
                             "in the same Python cell. If you need to inspect an image yourself, show the relevant "
                             "view and end the cell. Batch independent actions.") == 1
    assert "# Feedback cell" not in description
    release = MethodRelease(ROOT / "integrations/embodied/skills/general", sim.spec)
    for name, condition in release.index.items():
        assert f"{condition} → {name}" in description
    result, = [item["output"] for item in requests[2]["input"]
               if item.get("type") == "function_call_output" and item["call_id"] == "call_2"]
    text, image = result
    receipt = json.loads((output / "resources/receipts.jsonl").read_text().splitlines()[-1])
    before, after = [json.loads(line) for line in (output / "resources/observations.jsonl").read_text().splitlines()]
    old_text = next(item["output"][0]["text"] for item in requests[1]["input"]
                    if item.get("type") == "function_call_output")
    assert 'robot.submit_actions(action_type="skill"' in old_text and "directly in Pi" not in old_text
    assert before["resources"]["image/ego"]["id"] in old_text and before["id"] in old_text
    assert release.bodies["seat-and-settle"] in old_text
    assert after["resources"]["image/ego"]["id"] in text["text"] and f"observation_id={after['id']}" in text["text"]
    assert "camera=ego" in text["text"]
    assert "ValueError: after-submit probe" in text["text"] and "resource:" in text["text"]
    assert "completed" in text["text"]
    assert receipt["observation"] in text["text"] and "pelvis_rise_m" in text["text"] and "actions_left" in text["text"]
    assert sha(base64.b64decode(image["image_url"].split(",", 1)[1])) == receipt["resources"]["image/ego"]["sha256"]


@pytest.mark.parametrize("model", ["astra", "sol"])
def test_repl_image_batches_in_stock_pi_requests_keep_reopenable_history(tmp_path, monkeypatch, efe, model):
    profile = load_profile(PROFILE_FILE, model)
    monkeypatch.setenv(profile["key_env"], "dummy-provider-key")
    requests = []
    results = []
    sizes = [8, 9, 4, 3]

    class Provider(Handler):
        def do_POST(self):
            body = json.loads(self.body())
            requests.append(body)
            results.append({item["call_id"]: item["output"] for item in body["input"]
                            if item.get("type") == "function_call_output"})
            turn = len(requests)
            if turn <= len(sizes):
                start = sum(sizes[:turn - 1])
                code = f"for color in range({start}, {start + sizes[turn - 1]}):\n    show(np.full((2, 2, 3), color, dtype=np.uint8))"
            elif turn == len(sizes) + 1:
                # Reopen the first image using only the text the model now sees.
                first = results[-1]["call_1"]
                first_text = first if isinstance(first, str) else first[0]["text"]
                ref = re.search(r"resource:[0-9a-f]{64}", first_text).group()
                code = f"show({ref!r})"
            else:
                code = None
            events = responses_stream(turn, call=("python", {"code": code})) if code else responses_stream(turn, text="Done.")
            self.reply(200, event_bytes(events), "text/event-stream")

    output = tmp_path / "trial"
    with efe() as (sim, _, _, endpoint), listen(Provider) as upstream:
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        run_trial({"endpoint": endpoint, "output": output, "workspace": tmp_path / "workspace",
                   "instruction": "Compare saved views.", "cutoff_seconds": 40, "mode": "standard",
                   "manifest": {"execution_mode": "repl"}}, profile)
        assert [path for path, *_ in sim.calls] == ["/spec", "/status"]
    counts = [0, 8, 17, 4, 7, 8] if model == "astra" else [0, 8, 17, 21, 24, 25]
    assert [count_images(body, profile["api"]) for body in requests] == counts
    assert all(body["tools"] == requests[0]["tools"] for body in requests)
    assert [entry["name"] for entry in requests[0]["tools"]] == ["python"]
    for first, following in zip(results[1:], results[2:]):
        # Only crossing the limit may change a previous cell's output.
        if model == "astra" and len(following) == 3:
            continue
        assert all(value == following[call_id] for call_id, value in first.items())
    assert results[-1]["call_5"][1] == results[1]["call_1"][1]
    rows = [json.loads(line) for line in (output / "model-requests.jsonl").read_text().splitlines()]
    assert [(row["images_before"], row["images_sent"]) for row in rows] == list(zip(counts, counts))
    session = next((output / "sessions").glob("*.jsonl"))
    messages = [json.loads(line).get("message", {}) for line in session.read_text().splitlines()]
    raw = [msg for msg in messages if msg.get("toolName") == "python"]
    assert [sum(part["type"] == "image" for part in msg["content"]) for msg in raw] == sizes + [1]
    assert all(msg["details"]["value"]["elapsed_seconds"] >= 0 for msg in raw)


@pytest.mark.parametrize("method", ["submit", "submit_actions"])
def test_repl_partial_cell_labels_match_images_received_by_provider(tmp_path, monkeypatch, efe, method):
    profile = load_profile(PROFILE_FILE, "astra")
    monkeypatch.setenv(profile["key_env"], "dummy-provider-key")
    attachments = []
    for color in ("yellow", "blue"):
        with BytesIO() as png:
            Image.new("RGB", (2, 2), color).save(png, format="PNG")
            attachments.append({"type": "image", "mimeType": "image/png", "data": base64.b64encode(png.getvalue()).decode()})
    # Supply normal user attachments in Pi's initial RPC prompt. The extension and relay use their real paths.
    encode = trial_module.encode

    def encode_with_attachments(value):
        if isinstance(value, dict) and value.get("type") == "prompt":
            value = {**value, "images": attachments}
        return encode(value)

    monkeypatch.setattr(trial_module, "encode", encode_with_attachments)
    requests = []
    program = f"""for n in (252, 253):
    show(np.full((2, 2, 3), n, dtype=np.uint8))
a = robot.{method}(action_type="skill", actions=[[4, 0.35]], cameras=["ego"], video="none")
for n in range(17):
    show(np.full((2, 2, 3), n, dtype=np.uint8))
"""

    class Provider(Handler):
        def do_POST(self):
            body = json.loads(self.body())
            requests.append(body)
            turn = len(requests)
            if turn == 1:
                events = responses_stream(turn, call=("python", {"code": program}))
            elif turn == 2:
                output = next(item["output"] for item in body["input"] if item.get("type") == "function_call_output")
                match = re.search(r"^Saved image (resource:[0-9a-f]{64})", output[0]["text"], re.MULTILINE)
                events = (responses_stream(turn, call=("python", {"code": f"show({match[1]!r})"}))
                          if match else responses_stream(turn, text="No saved image found."))
            else:
                events = responses_stream(turn, text="Done.")
            self.reply(200, event_bytes(events), "text/event-stream")

    output = tmp_path / "trial"
    with efe(protocol="eai-standard/2.1") as (sim, _, _, endpoint), listen(Provider) as upstream:
        sim.cameras = ["ego"]
        sim.spec.update(cameras={"ego": {"rgb": True}}, default_cameras=sim.cameras,
                        proprio_layout=["actions_used", "actions_left", "pelvis_rise_m"])
        sim.q = [42, 58, -0.4258]
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        run_trial({"endpoint": endpoint, "output": output, "workspace": tmp_path / "workspace",
                   "instruction": "Compare these views.", "cutoff_seconds": 40, "mode": "standard",
                   "manifest": {"skill_reading": "off"}}, profile)
        assert [path for path, *_ in sim.calls] == ["/spec", "/submit", "/status"]
    assert [count_images(body, profile["api"]) for body in requests] == [2, 20, 3]
    session = next((output / "sessions").glob("*.jsonl"))
    stored = [json.loads(line).get("message", {}) for line in session.read_text().splitlines()]
    original = next(msg for msg in stored if msg.get("role") == "toolResult" and msg["toolName"] == "python")
    images = original["details"]["images"]
    assert len(images) == 20 and sum(part["type"] == "image" for part in original["content"]) == 20
    parts = next(item["output"] for item in requests[1]["input"] if item.get("call_id") == "call_1" and "output" in item)
    text = parts[0]["text"]
    assert re.findall(r"^Saved image (resource:\w+)", text, re.MULTILINE) == [r["resource_id"] for r in images[:2]]
    assert re.findall(r"^Image (\d+) (resource:\w+)", text, re.MULTILINE) == [
        (str(i), ref["resource_id"]) for i, ref in enumerate(images[2:], 1)]
    assert images[2]["camera"] == "ego"
    feedback = next(line for line in text.splitlines() if line.startswith(("Action feedback ", '{"executed_skill"')))
    assert images[2]["resource_id"] in feedback and images[2]["observation_id"] in feedback
    for part, image in zip(parts[1:], images[2:], strict=True):
        assert base64.b64decode(part["image_url"].split(",", 1)[1]) == Path(image["path"]).read_bytes()
    results = {item["call_id"]: item["output"] for item in requests[2]["input"] if "output" in item}
    old_text = results["call_1"] if isinstance(results["call_1"], str) else results["call_1"][0]["text"]
    assert feedback in old_text and not re.search(r"^Image \d+ ", old_text, re.MULTILINE)
    assert results["call_2"][1]["image_url"].endswith(original["content"][1]["data"])


def test_native_pi_sends_humanclaw_ego_and_feedback_together(tmp_path, monkeypatch, efe):
    profile = load_profile(PROFILE_FILE, "sol")
    monkeypatch.setenv(profile["key_env"], "dummy-provider-key")
    requests = []
    action = {"action_type": "skill", "actions": [[4, 0.35]], "cameras": ["ego"], "video": "none"}

    class Provider(Handler):
        def do_POST(self):
            requests.append(json.loads(self.body()))
            number = len(requests)
            if number == 1:
                code = "read_method('seat-and-settle')"
            elif number == 2:
                code = "before = robot.observe(cameras=['ego'])"
            elif number == 3:
                sim.q = [42, 58, -0.4258]
                code = f"action = robot.call('submit_actions', {action!r})"
            elif number == 4:
                code = """recall = robot.recall_ego(reference=before.observation_id, images="both")
assert recall["value"]["earlier"]["observation"] == before.observation_id
assert recall["value"]["current"]["observation"] == action["value"]["observation"]
assert recall["value"]["actions"][0]["feedback"]["pelvis_rise_m"] == -0.4258
print("linked both views")"""
            else:
                code = None
            if code:
                events = responses_stream(number, call=("python", {"code": code}))
            else:
                events = responses_stream(number, text="Review the new pose.")
            self.reply(200, event_bytes(events), "text/event-stream")

    with efe(protocol="eai-standard/2.1") as (sim, _, _, endpoint), listen(Provider) as upstream:
        sim.cameras = ["ego"]
        sim.spec.update(cameras={"ego": {"rgb": True}}, default_cameras=sim.cameras,
                        proprio_layout=["actions_used", "actions_left", "pelvis_rise_m"])
        sim.spec["action_types"]["skill"]["actions"] = {"4": "sit down; value is the target height"}
        sim.q = [41, 59, -0.263]
        sim.step = 41
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        run_trial({"endpoint": endpoint, "output": tmp_path / "trial", "workspace": tmp_path / "workspace",
                   "cutoff_seconds": 35, "instruction": "Sit and inspect the action result.", "mode": "standard"},
                  profile)
        assert [path for path, _, _ in sim.calls] == ["/spec", "/observe", "/submit", "/status"]

    assert len(requests) == 5
    assert [tool["name"] for tool in requests[0]["tools"]] == ["python"]
    output = next(item["output"] for item in requests[3]["input"]
                  if item.get("type") == "function_call_output" and item["call_id"] == "call_3")
    text, image = output
    summary = json.loads(next(line for line in text["text"].splitlines() if line.startswith('{"executed_skill"')))
    assert next(iter(summary)) == "executed_skill"
    assert summary["executed_skill"] == {"count": 1, "rows": [[4, 0.35]], "names": {"4": "sit down"}}
    assert summary["feedback"] == {
        "pelvis_rise_m": {"previous": -0.263, "current": -0.4258, "delta_cm": -16.28},
        "actions_left": {"previous": 59, "current": 58, "delta": -1},
    }
    assert summary["target_contact"] == "unknown" and "resources" not in summary
    receipts = (tmp_path / "trial/resources/receipts.jsonl").read_text().splitlines()
    receipt = json.loads(receipts[-1])
    assert receipt["feedback"]["pelvis_rise_m"] == -0.4258
    resource = receipt["resources"]["image/ego"]
    assert summary["ego"] == {"observation": receipt["observation"], "path": resource["path"], "resource_id": resource["id"]}
    assert receipt["observation"] == resource["observation"] != summary["previous_ego"]["observation"]
    assert Path(summary["previous_ego"]["path"]).is_file()
    assert image["type"] == "input_image" and sha(base64.b64decode(image["image_url"].split(",", 1)[1])) == resource["sha256"]
    assert any("linked both views" in body for _, body in tool_outputs(requests[4]))


@pytest.mark.parametrize("name", ["sol", "gemini"])
def test_empty_model_responses_are_bounded_and_environment_status_is_sampled(tmp_path, monkeypatch, efe, name):
    profile = load_profile(PROFILE_FILE, name)
    google = name == "gemini"
    monkeypatch.setenv(profile["key_env"], "dummy-provider-key")
    calls = []

    class Provider(Handler):
        def do_POST(self):
            calls.append(json.loads(self.body()))
            if len(calls) == 1:
                stream = google_stream if google else responses_stream
                data = event_bytes(stream(1, call=("python", {"code": "robot.observe(cameras=[]).status"})))
            else:
                sim.step = 12
                if google:
                    data = event_bytes([{"candidates": [{"finishReason": "STOP"}]}])
                else:
                    data = event_bytes([{"type": "response.completed", "response": {"status": "completed", "output": []}}])
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Retry-After", "0")
            self.end_headers()
            self.wfile.write(data)

    with efe() as (sim, _, _, endpoint), listen(Provider) as upstream:
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        output = tmp_path / "trial"
        with pytest.raises(ModelRequestFailed) as failure:
            run_trial({"endpoint": endpoint, "output": output, "workspace": tmp_path / "workspace",
                       "cutoff_seconds": 35, "instruction": "Inspect the scene.", "mode": "standard"}, profile)
        if not google:
            assert "no model content" in str(failure.value)
        assert [path for path, _, _ in sim.calls] == ["/spec", "/observe", "/status"]

    assert len(calls) == MAX_EMPTY_ATTEMPTS + 1
    assert all(call == calls[1] for call in calls[1:])
    attempts = [json.loads(line) for line in (output / "model-requests.jsonl").read_text().splitlines()]
    assert attempts[0]["sent_content"] and all(not row["sent_content"] for row in attempts[1:])
    assert len({row["exchange"] for row in attempts[1:]}) == 1
    assert attempts[-1]["request_failure"]["code"] == "empty_response_limit"
    result = json.loads((output / "harness-result.json").read_text())
    assert result["termination"] == "model_request_failed"
    assert result["public_status_source"] == "public_status"
    assert result["public_status"]["control_steps"] == 12 and not result["public_status"]["done"]


def test_repl_can_launch_recorded_realtime_episode_after_delivery(tmp_path, monkeypatch, efe):
    profile = load_profile(PROFILE_FILE, "sol")
    monkeypatch.setenv(profile["key_env"], "dummy-provider-key")
    requests = []
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    (workspace / "gen.py").write_text(
        'import os\nfrom pathlib import Path\nprint(Path(os.environ["PI_EMBODIED_PARAMS"]).read_text())\n'
    )
    (workspace / "params.json").write_text('{"label": "frozen"}')

    class Provider(Handler):
        def do_POST(self):
            requests.append(json.loads(self.body()))
            number = len(requests)
            if number == 1:
                code = "read_method('adjust-the-step')"
                events = responses_stream(number, call=("python", {"code": code}))
            elif number == 2:
                code = """report = robot.run_episode("gen.py", params="params.json")
example = robot.capabilities()["realtime_example"]
print([line for line in example.splitlines() if any(word in line for word in ('speed_error_m_s =', 'swing_target', 'room_camera'))])"""
                events = responses_stream(number, call=("python", {"code": code}))
            else:
                events = responses_stream(number, text="Feedback example received.")
            self.reply(200, event_bytes(events), "text/event-stream")

    with efe(protocol="eai-standard/2.3", mode="realtime") as (sim, _, _, endpoint), listen(Provider) as upstream:
        sim.spec.update(simulator="humanoidbench", control_dt=0.02)
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        run_trial({"endpoint": endpoint, "output": tmp_path / "trial", "workspace": workspace,
                   "cutoff_seconds": 35, "instruction": "Run a walking controller.", "mode": "realtime"}, profile)
        assert {path for path, _, _ in sim.calls} == {"/spec", "/status"}

    assert len(requests) == 3
    assert "realtime_example" not in json.dumps(requests[0]["input"])
    manifest, = workspace.glob("controller-runs/*/run.json")
    report = json.loads(manifest.read_text())
    assert report["ended_by"] == "process_exit" and report["exit_code"] == 0
    assert '"label": "frozen"' in Path(report["log"]).read_text()
    outputs = [item["output"] for item in requests[2]["input"] if item.get("type") == "function_call_output"]
    output = outputs[-1]
    text = output if isinstance(output, str) else output[0]["text"]
    assert "speed_error_m_s = vx - target_speed" in text
    assert "swing_target" in text and "room_camera" in text


def test_azure_fallback_keeps_same_model_and_route_private_reasoning(tmp_path):
    primary, secondary = [], []
    reason = {"id": "rs_0", "type": "reasoning", "encrypted_content": "primary-specific",
              "summary": [{"type": "summary_text", "text": "visible summary"}]}

    class Primary(Handler):
        def do_POST(self):
            primary.append((self.headers.get("api-key"), json.loads(self.body())))
            if len(primary) == 1:
                self.reply(200, event_bytes(responses_stream(1, reasoning=reason)), "text/event-stream")
            else:
                self.json(429, {"error": {"code": "rate_limit_exceeded", "message": "Fixture capacity"}})

    class Secondary(Handler):
        def do_POST(self):
            secondary.append((self.headers.get("api-key"), json.loads(self.body())))
            self.reply(200, event_bytes(responses_stream(2, text="Done")), "text/event-stream")

    with listen(Primary) as first, listen(Secondary) as second:
        profile = load_profile(PROFILE_FILE, "astra")
        fallback = {**profile["fallbacks"][0], "url": second.rstrip("/")}
        profile.update(url=first.rstrip("/"), fallbacks=[fallback])
        relay = Relay(profile, Deadline(time.time() + 15), tmp_path, environ={
            profile["key_env"]: "dummy-primary",
            fallback["key_env"]: "dummy-secondary",
        })
        with listen(relay.handler("local")) as url:
            user = {"role": "user", "content": [{"type": "input_text", "text": "Original task"}]}
            for messages in ([user], [user, reason]):
                body = json.dumps({"model": profile["model"], "input": messages}).encode()
                with urlopen(Request(url + "v1/responses", data=body, headers={"Authorization": "Bearer local"})) as response:
                    assert b"response.completed" in response.read()

    assert len(primary) == 2 and len(secondary) == 1
    assert primary[-1][0] == "dummy-primary" and secondary[-1][0] == "dummy-secondary"
    assert primary[-1][1]["input"][-1] == reason
    assert secondary[-1][1]["model"] == profile["model"]
    assert secondary[-1][1]["input"] == [user, {
        "role": "assistant", "content": [{"type": "output_text", "text": "visible summary"}]
    }]
    raw_log = (tmp_path / "model-requests.jsonl").read_text()
    assert "dummy-primary" not in raw_log and "dummy-secondary" not in raw_log
    logs = [json.loads(line) for line in raw_log.splitlines()]
    assert [log["upstream_status"] for log in logs] == [200, 429, 200]
    assert [log["opaque_reasoning_removed"] for log in logs] == [0, 0, 1]


@pytest.mark.parametrize("name", ["astra", "sol", "terra", "gemini"])
def test_native_pi_rpc_with_tools_and_real_wire_image_limit(tmp_path, monkeypatch, efe, name):
    profile = load_profile(PROFILE_FILE, name)
    google = profile["api"] == "google-generative-ai"
    key_header = "x-goog-api-key" if google else "api-key"
    render = google_stream if google else responses_stream
    provider_calls = []
    max_images = profile["max_images"]
    targets = [0.2, 0.3, 0.4, 0.7]
    instruction = "Inspect the simulated scene and move to the test pose."
    monkeypatch.setenv(profile["key_env"], "dummy-provider-key")

    class Provider(Handler):
        def do_POST(self):
            provider_calls.append((self.path, self.headers.get(key_header), json.loads(self.body())))
            number = len(provider_calls)
            if number == 1:
                events = render(number, call=("python", {"code": "obs = robot.observe()\nfor image in obs.images: show(image)\nread_method('measure-a-feature')"}))
            elif number == 2:
                events = render(number, call=("python", {"code": f"reply = robot.execute_joint_trajectory(actions={[targets]!r})\nfor image in reply['images']: show(image)"}))
            else:
                events = render(number, text="Trial complete.")
            self.reply(200, event_bytes(events), "text/event-stream")

    with efe(cameras=max_images + 1) as (fixture, _, _, endpoint), listen(Provider) as upstream:
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        output = tmp_path / "trial"
        result = run_trial({
            "endpoint": endpoint, "output": output, "workspace": tmp_path / "workspace",
            "cutoff_seconds": 35, "instruction": instruction, "mode": "standard",
        }, profile)
        assert fixture.q == targets
        assert [path for path, _, _ in fixture.calls].count("/submit") == 1

    assert result["termination"] == "agent_settled"
    assert result["observations"] == 2
    assert len(provider_calls) == 3
    assert all(key == "dummy-provider-key" for _, key, _ in provider_calls)
    initial = provider_calls[0][2]
    if google:
        assert instruction in initial["contents"][0]["parts"][0]["text"]
        assert initial["systemInstruction"]["parts"][0]["text"]
        declared = {entry["name"]: entry for tool in initial["tools"] for entry in tool.get("functionDeclarations", [])}
        assert provider_calls[1][0] == f"/models/{profile['model']}:streamGenerateContent?alt=sse"
        observation = next(part["functionResponse"] for content in provider_calls[1][2]["contents"]
                           for part in content["parts"] if part.get("functionResponse"))
        assert "images omitted" in observation["response"]["output"]
    else:
        assert any(part.get("text") == instruction for message in initial["input"] if message.get("role") == "user"
                   for part in message["content"])
        assert initial.get("instructions") or any(
            message.get("role") in {"system", "developer"} for message in initial["input"]
        )
        declared = {entry["name"]: entry for entry in initial["tools"] if "name" in entry}
        assert provider_calls[1][0] == "/responses"
    assert set(declared) == {"python"}
    assert [count_images(body, profile["api"]) for _, _, body in provider_calls] == [0, max_images, max_images]
    rows = [json.loads(line) for line in (output / "model-requests.jsonl").read_text().splitlines()]
    assert [(row["images_before"], row["images_sent"]) for row in rows] == [
        (0, 0), (max_images, max_images), (max_images, max_images),
    ]
    session = next((output / "sessions").glob("*.jsonl"))
    stored = [json.loads(line).get("message", {}) for line in session.read_text().splitlines()]
    results = [msg for msg in stored if msg.get("toolName") == "python"]
    assert len(results) == 2
    for tool_result in results:
        assert sum(part["type"] == "image" for part in tool_result["content"]) == max_images
        assert tool_result["details"]["value"]["images_omitted"] == 1
    assert list((output / "resources").rglob("*.npy"))
