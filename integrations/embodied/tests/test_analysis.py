"""Offline report and preflight regressions. No network, simulator or model required."""

import json
from pathlib import Path
import subprocess
import sys

import pytest

from pi_embodied import doctor
from pi_embodied.__main__ import main
from pi_embodied.analysis import analyze, compare, model_metrics, summary
from pi_embodied.efe import check_protocol
from pi_embodied.results import batch_result, trials


FIXTURES = Path(__file__).resolve().parents[1] / "tui/fixtures/trials"
ROOT = Path(__file__).resolve().parents[3]


def dump(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data) + "\n")


def saved(root, score=0, termination="agent_settled", *, seed=0, digest="sha256:task", model="alpha"):
    trial = root / "jobs/reach/reach__a"
    manifest = {"task": "reach", "seed": seed, "task_digest": digest, "model": {"model": model},
                "environment": "docker", "prepared_agent": {"source_commit": "rev"}}
    dump(root / "job.json", {"agents": [{"kwargs": {"manifest": manifest}}]})
    dump(trial / "config.json", {"agent": {"kwargs": {"manifest": manifest}}})
    dump(trial / "agent/pi-embodied/harness-result.json", {"termination": termination, "task": "reach"})
    if score is not None:
        dump(trial / "verifier/reward.txt", score)
    return trial


def read(root):
    return [analyze(t) for t in trials(root)]


def test_setup_failure_does_not_become_a_valid_zero(tmp_path):
    bad = saved(tmp_path / "a", 0, "integration_error")
    saved(tmp_path / "b", 1)
    saved(tmp_path / "c")
    saved(tmp_path / "d", None)
    saved(tmp_path / "e", 0, "model_request_failed")
    dump(saved(tmp_path / "f") / "result.json", {"exception_info": {"exception_type": "SetupException"}})
    dump(saved(tmp_path / "g") / "verifier/reward.json", {"sim_error": 1})
    dump(saved(tmp_path / "h") / "verifier/reward.json", {"no_verdict": 1})
    data = read(tmp_path)
    assert summary(data) == {"total": 8, "valid": 2, "passed": 1, "failed": 1, "success_rate": 0.5,
                             "errors": 4, "unscored": 2}
    assert data[0]["reason"] == "integration_error" and data[0]["reward"] == 0
    assert data[0]["metrics"]["submissions"] is None and data[0]["metrics"]["requests"] is None
    assert read(bad / "agent/pi-embodied") == [data[0]]
    assert batch_result([tmp_path / "a/job.json"])["ERROR"] == 1


def test_batch_checks_the_trial_even_when_harbor_exits_zero(efe_checkout, tmp_path, monkeypatch):
    checkout, image, (task, _) = efe_checkout
    real = subprocess.run

    def launch(command, **opts):
        if Path(command[0]).name != "harbor":
            return real(command, **opts)
        job = Path(command[-1])
        trial = job.parent / "jobs" / task / "trial"
        dump(trial / "agent/pi-embodied/harness-result.json", {"termination": "integration_error"})
        dump(trial / "verifier/reward.txt", 0)
        return subprocess.CompletedProcess(command, 0)

    monkeypatch.setattr(subprocess, "run", launch)
    monkeypatch.setattr(sys, "argv", ["pi_embodied", "batch", "--environment", "docker", "--efe-root",
                                     str(checkout), "--agent-image", str(image), "--output", str(tmp_path / "out"),
                                     "--profile", "astra", "--task", task])
    with pytest.raises(SystemExit) as stopped:
        main()
    assert stopped.value.code == 1


def test_compatible_checkouts_and_early_protocol_check(efe_checkout, tmp_path, monkeypatch):
    checkout, image, (task, _) = efe_checkout
    for value in ("eai-standard/2.0", "eai-standard/2.4", "rcb-limited/2.1", None):
        check_protocol({"metadata": {"protocol": value}})
    path = checkout / "tasks/suite" / task / "task.toml"
    path.write_text(path.read_text() + 'protocol = "eai-standard/3.0"\n')
    monkeypatch.setenv("EFE_ROOT", str(checkout))
    assert doctor.efe_check(task)["status"] == "fail"
    output = tmp_path / "out"
    monkeypatch.setattr(sys, "argv", ["pi_embodied", "prepare", "--environment", "podman", "--efe-root",
                                     str(checkout), "--agent-image", str(image), "--output", str(output),
                                     "--profile", "astra", "--task", task])
    with pytest.raises(ValueError, match="eai-standard/3.0.*1d2b88129"):
        main()
    assert not output.exists()


def test_doctor_custom_profile_without_secrets(monkeypatch, tmp_path, capsys):
    path = tmp_path / "custom models.json"
    dump(path, {"my-model": {"model": "alpha", "url_env": "MY_TEST_URL", "key_env": "MY_TEST_KEY"}})
    monkeypatch.setenv("MY_TEST_URL", "https://private.invalid")
    monkeypatch.setenv("MY_TEST_KEY", "not-for-display")
    monkeypatch.setattr(doctor, "which", lambda name: None)
    monkeypatch.setattr(sys, "argv", ["pi_embodied", "doctor", "--profiles", str(path), "--json"])
    with pytest.raises(SystemExit) as stopped:
        main()
    assert stopped.value.code == 0
    out = capsys.readouterr().out
    assert "private.invalid" not in out and "not-for-display" not in out
    assert json.loads(out)["summary"]["profiles_ready"] == ["my-model"]


def test_tokens_latency_retries_and_pricing():
    a = {"exchange": "one", "model": "a", "elapsed_seconds": 1,
         "usage": {"input_tokens": 20, "input_tokens_details": {"cached_tokens": 8}, "output_tokens": 5}}
    b = {"exchange": "two", "model": "b", "elapsed_seconds": 3,
         "usage": {"promptTokenCount": 80, "cachedContentTokenCount": 12,
                   "candidatesTokenCount": 10, "thoughtsTokenCount": 3}}
    prices = dict.fromkeys(("a", "b"), {"input": 2, "cached_input": 0.5, "output": 5})
    m, _, peaks = model_metrics([a, b], None, prices)
    assert (m["input_tokens"], m["cached_tokens"], m["output_tokens"]) == (100, 20, 18)
    assert m["cache_hit_rate"] == 0.2 and m["estimated_usd"] == pytest.approx(260 / 1_000_000)
    assert m["mean_request_s"] == 2 and peaks["slowest_request_s"]["request"] == 2
    m, _, _ = model_metrics([{"exchange": "one"}, a], None, prices)
    assert m["requests"] == 2 and m["exchanges"] == 1
    assert m["input_tokens"] is m["estimated_usd"] is m["cache_hit_rate"] is None


def test_receipt_correlation_and_scheduled_vs_executed(tmp_path):
    folder = saved(tmp_path)
    resources = folder / "agent/pi-embodied/resources"
    dump(resources / "tool-calls.jsonl", {"tool": "policy", "cell": 2, "call_id": "proposal"})
    dump(resources / "repl-actions.jsonl", {"proposal_id": "proposal", "request_id": "submit"})
    dump(resources / "repl-cells.jsonl", {"cell": 1, "methods": ["reach"]})
    receipts = [{"operation": "/submit", "request_id": "submit", "status": status} for status in ("pending", "scheduled")]
    receipts += [{"operation": "/submit", "request_id": "controller", "status": "completed",
                  "feedback": {"control_steps": 18, "executed_rows": 6}},
                 {"operation": "/observe", "request_id": "camera", "status": "completed", "effect": "action"}]
    (resources / "receipts.jsonl").write_text("".join(json.dumps(r) + "\n" for r in receipts))
    data, = read(tmp_path)
    assert data["metrics"]["submissions"] == 2 and data["metrics"]["scheduled"] == 1
    assert data["metrics"]["control_steps"] == 18 and data["metrics"]["completed"] == 1
    assert data["usage"]["tools_after_read"]["reach"] == {"policy": 1}
    assert data["usage"]["proposals"][0]["status"] == "scheduled"
    assert data["usage"]["proposals"][0]["executed_rows"] is None


def test_match_by_identity_and_report_coverage(tmp_path):
    left, right = tmp_path / "left", tmp_path / "right"
    saved(left / "a")
    saved(right / "a", 1, model="beta")
    saved(left / "b", seed=1)
    saved(right / "b", seed=1, digest="changed")
    saved(left / "c", seed=2)
    saved(right / "c", 0, "integration_error", seed=2)
    saved(left / "d", seed=None)
    for root in (left / "e1", left / "e2", right / "e"):
        saved(root, seed=3)
    result = compare(read(left), read(right))
    assert len(result["matched"]) == 1 and len(result["excluded"]) == 8
    assert result["matched"][0]["differences"]["model"] == ["alpha", "beta"]
    assert result["metrics"]["success_rate"]["delta"] == 1
    assert result["metrics"]["estimated_usd"]["n"] == 0
    assert summary(read(right))["errors"] == 1
    command = [ROOT / "bin/robo-pi", "compare", left, right]
    assert json.loads(subprocess.check_output([*command, "--json"])) == result
    text = subprocess.check_output(command, text=True)
    assert "1 matched" in text and "duplicate key" in text and "alpha → beta" in text


def test_early_error_manifest_fallback_and_usage_evidence(tmp_path):
    early = tmp_path / "early"
    dump(early / "result.json", {"exception_info": {"exception_type": "SetupException"}})
    item, = read(early)
    assert item["reason"] == "SetupException" and not item["valid"]

    trial = saved(tmp_path / "job", None)
    (trial / "config.json").unlink()
    dump(trial / "verifier/reward.json", 1)
    dump(trial / "agent/pi-embodied/model-requests.jsonl",
         {"methods_delivered": [{"method": "align"}], "elapsed_seconds": 1.2, "usage": {
             "input_tokens": 1000, "input_tokens_details": {"cached_tokens": 300}, "output_tokens": 10}})
    prices = tmp_path / "prices.json"
    dump(prices, {"alpha": {"input": 2, "cached_input": 0.5, "output": 5}})
    cmd = [ROOT / "bin/robo-pi", "analyze", trial, "--prices", prices, "--json"]
    item, = json.loads(subprocess.check_output(cmd))["trials"]
    assert item["status"] == "PASSED" and item["seed"] == 0
    assert item["usage"]["skills_delivered"] == ["align"]
    assert item["metrics"]["estimated_usd"] == pytest.approx(0.0016)
    dump(prices, {"alpha": {"input": -1}})
    invalid = subprocess.run(cmd, text=True, capture_output=True)
    assert invalid.returncode > 0 and "nonnegative" in invalid.stderr


def test_fixture_evidence_and_cli(tmp_path):
    # A different checkout in the working directory must not replace the report reader.
    dump(tmp_path / "pi_embodied/__init__.py", {})
    result = subprocess.check_output([ROOT / "bin/robo-pi", "analyze", "demo", "--json"], cwd=tmp_path)
    item = json.loads(result)["trials"][0]
    assert item["status"] == "PASSED" and item["metrics"]["submissions"] == 15
    assert item["metrics"]["control_steps"] == 916 and item["metrics"]["requests"] == 67
    assert item["usage"]["skills_read"] == {"transfer-to-support": 1}
    assert item["usage"]["skills_delivered"] is None
    assert item["usage"]["tool_calls"]["pixel_to_world"] == 31
    assert item["metrics"]["estimated_usd"] is None
    proposal, = read(FIXTURES / "synthetic-proposal-chain")[0]["usage"]["proposals"]
    assert proposal["tool"] == "demo_wam" and proposal["executed_rows"] == 1
    assert read(FIXTURES / "local-demo-rl")[0]["status"] == "UNSCORED"
