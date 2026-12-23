"""Exercise Pi's two ChatGPT wire formats without a browser, network or account."""

from io import BytesIO
import json
import time
from unittest.mock import Mock
from urllib.error import HTTPError

import pytest

from pi_embodied import gateway
from pi_embodied.wire import Deadline


DIRECT = "ROBO_PI_LOGIN_OPENAI_TOKEN"
LEGACY = "ROBO_PI_LOGIN_CODEX_TOKEN"
ACCESS = "test-access-placeholder"
ACCOUNT = "test-account-placeholder"


def profile(key):
    return {
        "api": "openai-responses", "auth": "bearer", "model": "fixture", "key_env": key, "fallbacks": [],
        "url": "https://chatgpt.com/backend-api/codex" if key == LEGACY else "https://api.openai.com/v1",
        "max_output_tokens": 512, "max_images": 1, "request_timeout_seconds": 30,
    }


def relay(key, directory):
    credential = json.dumps({"access": ACCESS, "accountId": ACCOUNT}) if key == LEGACY else ACCESS
    return gateway.Relay(profile(key), Deadline(time.time() + 30), directory, environ={key: credential})


def fake_stream(monkeypatch, event):
    stream = BytesIO(b"data: " + json.dumps(event).encode() + b"\n\n")
    stream.headers = {"Content-Type": "text/event-stream"}
    stream.status = 200
    opener = Mock()
    opener.return_value.open.return_value = stream
    monkeypatch.setattr(gateway, "build_opener", opener)
    return opener


@pytest.mark.parametrize("key", [DIRECT, LEGACY, "MY_API_KEY"])
def test_subscription_request(monkeypatch, tmp_path, key):
    terminal = "response.done" if key == LEGACY else "response.completed"
    opener = fake_stream(monkeypatch, {"type": terminal, "response": {"output": [{"type": "message"}]}})
    handler = Mock()
    system = {"role": "developer", "content": "Original Pi instructions"}
    call = {"type": "function_call_output", "call_id": "id", "output": "a Skill or an observation"}
    relay(key, tmp_path).handle(handler, {
        "model": "fixture", "input": [system, call, {"type": "configuration_update", "reasoning": {"effort": "low"}}],
        "tools": [{"name": "python", "type": "function", "strict": False}],
        "reasoning": {"effort": "medium"}, "prompt_cache_key": "session",
        "prompt_cache_retention": "24h", "prompt_cache_options": {}, "temperature": 1, "max_output_tokens": 1024,
    })
    assert isinstance(opener.call_args.args[0], gateway.NoRedirect)
    request = opener.return_value.open.call_args.args[0]
    assert request.full_url == profile(key)["url"] + "/responses"
    assert request.get_header("Authorization") == f"Bearer {ACCESS}"
    body = json.loads(request.data)
    assert [tool["name"] for tool in body["tools"]] == ["python"]
    if key == "MY_API_KEY":
        assert body["max_output_tokens"] == 512
        assert body["prompt_cache_retention"] == "24h"
        assert body["input"][-1]["type"] == "configuration_update"
        return
    assert body["stream"] and not body["store"]
    assert not {"temperature", "max_output_tokens", "prompt_cache_options", "prompt_cache_retention"} & body.keys()
    assert body["reasoning"]["effort"] == "low"
    assert body["prompt_cache_key"] == "session"
    if key == LEGACY:
        assert request.get_header("Chatgpt-account-id") == ACCOUNT
        assert request.get_header("Openai-beta") == "responses=experimental"
        assert request.get_header("Session-id") == "session"
        assert body["input"] == [call]
        assert body["instructions"] == system["content"]
        assert body["tools"][0]["strict"] is None
    else:
        assert not request.has_header("Chatgpt-account-id")
        assert body["input"] == [system, call]
    assert handler.frame.call_args.args[0]["type"] == "response.completed"


@pytest.mark.parametrize("key", [DIRECT, LEGACY])
def test_reject_retargeting_subscriptions(tmp_path, key):
    fallback = {"url": "https://other.invalid", "key_env": "OTHER"}
    for edit in ({"url": profile(key)["url"] + "/other"}, {"url": "https://other.invalid"},
                 {"auth": "azure"}, {"api": "google-generative-ai"}, {"fallbacks": [fallback]},
                 {"key_env": "OTHER", "fallbacks": [{**fallback, "key_env": key}]}):
        with pytest.raises(ValueError, match="subscription"):
            gateway.Relay({**profile(key), **edit}, Deadline(time.time() + 30), tmp_path,
                          environ={key: ACCESS, "OTHER": "test-other"})


@pytest.mark.parametrize("key", [LEGACY, DIRECT])
@pytest.mark.parametrize("http", [False, True])
def test_redact_login_errors(monkeypatch, tmp_path, key, http):
    detail = {"error": {"code": 401, "message": f"Rejected {ACCESS}" + (f" for {ACCOUNT}" if key == LEGACY else "")}}
    opener = fake_stream(monkeypatch, {"type": "error", **detail})
    if http:
        opener.return_value.open.side_effect = HTTPError(
            "https://api.invalid", 401, "Rejected", {}, BytesIO(json.dumps(detail).encode()),
        )
    handler = Mock()
    model = relay(key, tmp_path)
    model.handle(handler, {"model": "fixture", "input": []})
    assert handler.failure.called or handler.frame.called
    evidence = model.log.read_text() + str(handler.mock_calls)
    assert ACCESS not in evidence and ACCOUNT not in evidence
    assert "[redacted]" in evidence
