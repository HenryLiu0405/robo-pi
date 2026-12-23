"""Local CLI → Harbor authorization checks. No provider or simulator is contacted."""

import asyncio
import json
from pathlib import Path
import socket
import subprocess
from tempfile import TemporaryDirectory
import time

import pytest

from pi_embodied import gateway, subscription
from pi_embodied.efe import prepare
from pi_embodied.profiles import load_profile
from pi_embodied.trial import ROOT, process_environment
from pi_embodied.wire import Deadline


@pytest.mark.parametrize("provider", ["openai", "openai-codex"])
def test_authorize_subscription_at_trial_start_only(tmp_path, monkeypatch, provider):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("PI_CODING_AGENT_DIR", raising=False)
    store = tmp_path / ".pi/agent/auth.json"
    store.parent.mkdir(parents=True)
    oauth = {"type": "oauth", "access": "fixture-grant", "refresh": "fixture-refresh",
             "clientId": "fixture-client", "accountId": "fixture-account", "expires": (time.time() + 3600) * 1000}
    store.write_text(json.dumps({provider: oauth}))
    store.chmod(0o600)
    result = subprocess.run([str(ROOT / "bin/robo-pi"), "login", "--use-pi", "--model", "sample-model"],
                            cwd=tmp_path, capture_output=True, text=True, check=True)
    assert "fixture-" not in result.stdout + result.stderr
    profiles = tmp_path / ".robo-pi/models.json"
    profile = load_profile(profiles, "pi-chatgpt")
    key = profile["key_env"]
    assert key in gateway.LOGIN_ENDPOINTS
    monkeypatch.setenv(key, "pi-chatgpt")
    calls = []

    async def execute(*, command, env):
        calls.append(command)
        assert "fixture-" not in command
        assert "fixture-refresh" not in str(env)
        assert key not in process_environment(ROOT, tmp_path, tmp_path)
        if provider == "openai":
            assert env[key] == oauth["access"]
        else:
            assert json.loads(env[key]) == {"access": oauth["access"], "accountId": oauth["accountId"]}

    asyncio.run(subscription.run_subscription(execute, "launch trial", {}, profile, "pi-chatgpt", 60))
    assert calls == ["launch trial"]
    assert not (tmp_path / ".robo-pi/auth.json").exists()
    assert all("fixture-" not in file.read_text() for file in profiles.parent.glob("*.json"))
    with pytest.raises(ValueError, match="subscription"):
        subscription.resolve_grant({**profile, "url": "https://other.invalid"}, "pi-chatgpt")
    with pytest.raises(RuntimeError, match="Reconnect"):
        subscription.resolve_grant(profile, "unrelated")
    with pytest.raises(ValueError, match="Prepare environment"):
        prepare(tmp_path, "fixture", tmp_path / "out", {"features": ["skill_selection", "tool_registry"]}, profile)


def test_renewal_reaches_gateway_before_next_request(tmp_path, monkeypatch):
    # Substitute a pathname for the Linux-only abstract socket when running on macOS.
    key = "ROBO_PI_LOGIN_OPENAI_TOKEN"
    profile = {"key_env": key, "api": "openai-responses", "auth": "bearer", "url": gateway.LOGIN_ENDPOINTS[key],
               "fallbacks": [], "request_timeout_seconds": 10}
    values = iter([("first", time.time() + 10), ("second", time.time() + 3600)])
    monkeypatch.setattr(subscription, "resolve_grant", lambda *_: next(values))
    captured = []
    class Opener:
        def open(self, request, timeout):
            captured.append(request.get_header("Authorization"))

    monkeypatch.setattr(gateway, "build_opener", lambda _: Opener())

    async def run():
        received = asyncio.Event()
        # Short path for macOS AF_UNIX.
        with TemporaryDirectory(dir="/tmp") as directory, subscription.renewal_receiver(str(Path(directory) / "login")) as receiver:
            relay = gateway.Relay(profile, Deadline(time.time() + 30), tmp_path, environ={key: "first"})
            relay.renewals = receiver
            relay.open_request(relay.routes[0], {})

            async def execute(*, command, env):
                if command == "trial":
                    assert env[key] == "first"
                    await asyncio.wait_for(received.wait(), timeout=5)
                    relay.open_request(relay.routes[0], {})
                    return
                assert "second" not in command
                with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sender:
                    sender.sendto(env["ROBO_PI_ACCESS_TOKEN"].encode(), receiver.getsockname())
                received.set()

            await subscription.run_subscription(execute, "trial", {}, profile, "pi-chatgpt", 120)

    asyncio.run(run())
    assert captured == ["Bearer first", "Bearer second"]
