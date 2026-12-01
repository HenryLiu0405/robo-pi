import json
from pathlib import Path
import subprocess
import sys

import pytest

from pi_embodied.__main__ import main
from pi_embodied.efe import EFE_COMMIT
from pi_embodied.repl_methods import REQUIRED, tool_outputs
from pi_embodied.servers import Handler, listen
from pi_embodied.trial import run_trial
from test_model_gateway import event_bytes, responses_stream


def test_single_and_batch_use_the_same_three_provider_exchanges(efe_checkout, efe, tmp_path, monkeypatch):
    checkout, image, (standard, realtime) = efe_checkout
    common = ["--efe-root", str(checkout), "--environment", "docker", "--agent-image", str(image), "--profile", "astra"]
    single, batch = tmp_path / "single", tmp_path / "batch"
    launched = []
    run = subprocess.run

    def run_or_capture_harbor(command, **kwargs):
        if Path(command[0]).name == "harbor":
            assert command[1:4] == ["run", "--yes", "--config"] and kwargs["check"]
            launched.append(Path(command[4]))
            return subprocess.CompletedProcess(command, 0)
        return run(command, **kwargs)

    monkeypatch.setattr(subprocess, "run", run_or_capture_harbor)
    monkeypatch.setattr(sys, "argv", ["pi_embodied", "prepare", *common, "--output", str(single), "--task", standard])
    main()
    monkeypatch.setattr(sys, "argv", ["pi_embodied", "batch", *common, "--output", str(batch),
                                      "--task", standard, "--task", realtime])
    main()
    assert launched == [batch / task / "job.json" for task in (standard, realtime)]
    assert json.loads((batch / realtime / "manifest.json").read_bytes())["mode"] == "realtime"
    revision = subprocess.check_output(["git", "-C", str(checkout), "rev-parse", "HEAD"], text=True).strip()
    assert revision != EFE_COMMIT
    for directory in (single, batch / standard):
        job = json.loads((directory / "job.json").read_bytes())
        manifest = job["agents"][0]["kwargs"]["manifest"]
        assert manifest == json.loads((single / "manifest.json").read_bytes())
        assert manifest["efe_commit"] == revision and manifest["seed"] == 13
        assert (manifest["execution_mode"], manifest["general_skills"], manifest["skill_reading"],
                manifest["official_tools"]) == ("repl", "on", REQUIRED, "on")
        assert manifest["official_methods"] and all(s["source"] == "official" for s in manifest["skills"])
        task = Path(job["tasks"][0]["path"])
        assert task.is_relative_to(directory) and task.is_dir() and Path(job["jobs_dir"]).parent == directory
        profile = manifest["model"]
        monkeypatch.setenv(profile["key_env"], "test")
        packets, steps = [], []

        class Provider(Handler):
            def do_POST(self):
                packets.append(json.loads(self.body()))
                steps.append(sim.step)
                code = {1: "obs = robot.observe(cameras=[])\nread_method('measure-a-feature')",
                        2: "print(robot.submit('joint_position', [0.1,0.2,0.3,0.8], cameras=[]).status)"}.get(len(packets))
                events = (responses_stream(len(packets), call=("python", {"code": code})) if code else
                          responses_stream(len(packets), text="Done."))
                self.reply(200, event_bytes(events), "text/event-stream")

        with efe() as (sim, _, _, endpoint), listen(Provider) as upstream:
            result = run_trial({"manifest": manifest, "instruction": (task / "instruction.md").read_text(),
                                "endpoint": endpoint, "mode": manifest["mode"], "workspace": directory / "work",
                                "output": directory / "trial", "cutoff_seconds": 40},
                               {**profile, "url": upstream.rstrip("/"), "fallbacks": []})
        assert result["termination"] == "agent_settled" and result["efe_commit"] == revision
        assert result["skills"] == manifest["skills"] and steps == [0, 0, 1]
        assert [[t["name"] for t in packet["tools"]] for packet in packets] == [["python"]] * 3
        assert any("completed" in body for _, body in tool_outputs(packets[2]))
        assert [path for path, *_ in sim.calls] == ["/spec", "/observe", "/submit", "/status"]


def test_incompatible_task_aborts_batch_and_can_be_reprepared(efe_checkout, tmp_path, monkeypatch):
    checkout, image, (standard, realtime) = efe_checkout
    output = tmp_path / "batch"
    command = ["pi_embodied", "batch", "--prepare-only", "--efe-root", str(checkout),
               "--environment", "docker", "--profile", "astra", "--agent-image", str(image),
               "--output", str(output), "--task", standard, "--task", realtime]
    compose = checkout / "tasks/suite" / realtime / "environment/docker-compose.yaml"
    original = compose.read_bytes()
    compose.write_text("services: {sim: {}}\n")
    monkeypatch.setattr(sys, "argv", command)
    with pytest.raises(ValueError, match="main agent service"):
        main()
    assert not output.exists()
    compose.write_bytes(original)
    monkeypatch.setattr(sys, "argv", [*command, "--execution-mode", "native"])
    with pytest.raises(ValueError, match="requires execution_mode=repl"):
        main()
    assert not output.exists()
    monkeypatch.setattr(sys, "argv", [*command, "--skill-reading", "off", "--official-tools", "off"])
    main()
    for task in (standard, realtime):
        manifest = json.loads((output / task / "manifest.json").read_bytes())
        assert manifest["skills"] == manifest["official_methods"] == []
        assert manifest["official_tools"] == "off"
