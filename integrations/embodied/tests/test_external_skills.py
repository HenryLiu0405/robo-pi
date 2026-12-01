from dataclasses import asdict
import json
import os
from pathlib import Path
import sys

import pytest
import yaml

from pi_embodied import efe as preparation, external_skills
from pi_embodied.__main__ import main
from pi_embodied.external_skills import bundle_digest, stage_skills
from pi_embodied.profiles import load_profile
from pi_embodied.repl_methods import MethodRelease, select_methods, tool_outputs
from pi_embodied.servers import Handler, listen
from pi_embodied.trial import run_trial
from test_model_gateway import PROFILE_FILE, event_bytes, responses_stream


@pytest.fixture
def skill(tmp_path):
    source = tmp_path / "developer checkout" / "check-contact"
    (source / "scripts").mkdir(parents=True)
    (source / "references").mkdir()
    (source / "SKILL.md").write_text(
        "---\nname: check-contact\ndescription: >-\n  Check contact with the saved view.\n---\n"
        "Unique contact instructions.\n```python\nrobot.brief()\n```\n"
    )
    (source / "references/units.txt").write_text("verified millimetres")
    helper = source / "scripts/measure.py"
    helper.write_text("#!/usr/bin/env python3\nfrom pathlib import Path\n"
                      "print((Path(__file__).resolve().parents[1] / 'references/units.txt').read_text())\n")
    helper.chmod(0o750)
    return source


def test_prepare_repeated_skills_mounts_snapshot_only_in_agent(tmp_path, monkeypatch, skill, efe_checkout):
    checkout, image, (task_id, _) = efe_checkout
    output = tmp_path / "job with spaces"
    extra = tmp_path / "manual"
    extra.mkdir()
    (extra / "SKILL.md").write_text("---\nname: manual\ndescription: Use when asked.\ndisable-model-invocation: true\n---\nMore.")
    command = ["pi_embodied", "prepare", "--environment", "docker", "--task", task_id, "--efe-root", str(checkout),
               "--profile", "astra", "--agent-image", str(image), "--general-skills", "on", "--output", str(output)]
    monkeypatch.setattr(sys, "argv", [*command, "--skill", str(skill), "--skill", str(skill)])
    with pytest.raises(ValueError, match="Duplicate.*check-contact"):
        main()
    assert not output.exists()
    monkeypatch.setattr(sys, "argv", [*command, "--general-skills", "off", "--skill-reading", "required_before_first_action"])
    with pytest.raises(ValueError, match="at least one readable"):
        main()
    assert not output.exists()
    original_entry = (extra / "SKILL.md").read_text()
    (extra / "SKILL.md").write_text(original_entry.replace("name: manual", "name: verify-the-lift"))
    monkeypatch.setattr(sys, "argv", [*command, "--skill", str(extra)])
    with pytest.raises(ValueError, match="Duplicate.*verify-the-lift"):
        main()
    assert not output.exists()
    (extra / "SKILL.md").write_text(original_entry)
    monkeypatch.setattr(sys, "argv", [*command, "--skill", str(extra), "--skill", str(skill)])
    main()
    records = json.loads((output / "manifest.json").read_bytes())["external_skills"]
    assert [(r["name"], r["disable_model_invocation"]) for r in records] == [("check-contact", False), ("manual", True)]
    assert records[0]["description"] == "Check contact with the saved view."
    job = json.loads((output / "job.json").read_bytes())
    assert job["agents"][0]["kwargs"]["manifest"]["external_skills"] == records
    compose = yaml.safe_load((Path(job["tasks"][0]["path"]) / "environment/docker-compose.yaml").read_bytes())
    assert compose["services"]["main"]["volumes"] == [{"type": "bind", "source": str(output / "skills"),
                                                       "target": str(external_skills.SKILL_MOUNT), "read_only": True}]
    assert compose["services"]["sim"] == {}
    staged = output / "skills/check-contact"
    assert records[0]["sha256"] == bundle_digest(staged) == bundle_digest(skill)
    (skill / "references/units.txt").write_text("changed by the author")
    assert bundle_digest(staged) == records[0]["sha256"] != bundle_digest(skill)


def test_staging_rejects_collisions_and_external_links(tmp_path, skill):
    with pytest.raises(ValueError, match="Duplicate.*check-contact"):
        stage_skills([skill], tmp_path / "duplicate", {"check-contact"})
    private = tmp_path / "outside"
    private.write_text("outside the bundle")
    (skill / "linked").symlink_to(private)
    with pytest.raises(ValueError, match="inside its own directory"):
        stage_skills([skill], tmp_path / "external-link", ())


def test_external_frontmatter_matches_pi_yaml_for_optional_skills(tmp_path, skill):
    mount = tmp_path / "mounted"
    entry = skill / "SKILL.md"
    entry.write_text("---\nname: on\ndescription: Read the active state.\ndisable-model-invocation: yes\n---\nBody.")
    original = os.umask(0o077)
    try:
        selected, = stage_skills([skill], mount, ())
    finally:
        os.umask(original)
    assert selected.name == "on" and not selected.disable_model_invocation
    assert mount.stat().st_mode & 0o777 == 0o755
    entry.write_text("---\nname: a\nname: b\ndescription: Bad duplicate.\n---\nBody.")
    with pytest.raises(ValueError, match="one scalar value for 'name'"):
        stage_skills([skill], tmp_path / "invalid", ())


def test_old_image_and_changed_bundle_are_detected_before_model_use(tmp_path, monkeypatch, skill):
    with pytest.raises(ValueError, match="agent image predates extension"):
        preparation.prepare(tmp_path, "example-standard", tmp_path / "job", {}, {}, skill_dirs=[skill])
    mount = tmp_path / "mounted"
    monkeypatch.setattr(external_skills, "SKILL_MOUNT", mount)
    selected, = stage_skills([skill], mount, ())
    (selected.entry.parent / "scripts/measure.py").write_text("print('changed')")
    output = tmp_path / "result"
    with pytest.raises(ValueError, match="check-contact.*differs from the prepared bundle"):
        run_trial({"workspace": tmp_path / "work", "output": output, "cutoff_seconds": 30,
                   "manifest": {"external_skills": [asdict(selected)]}}, {"model": "unused"})
    assert not (output / "model-requests.jsonl").exists()


@pytest.mark.parametrize(("reading", "packaged"), [
    ("required_before_first_action", "off"), ("required_before_first_action", "on"), ("on_demand", "on"),
])
def test_external_skill_reaches_pi_and_executes_its_helper(tmp_path, monkeypatch, efe, skill, reading, packaged):
    mount = tmp_path / "mounted skills"
    monkeypatch.setattr(external_skills, "SKILL_MOUNT", mount)
    manual = tmp_path / "manual"
    manual.mkdir()
    (manual / "SKILL.md").write_text("---\nname: manual\ndescription: User-invoked skill only.\ndisable-model-invocation: true\n---\nBody.")
    skills = stage_skills([skill, manual], mount, ())
    selected = next(entry for entry in skills if entry.name == "check-contact")
    helper = selected.entry.parent / "scripts/measure.py"
    submit = "print(robot.submit('joint_position', [1,2,3,0]).status)"
    follow_up = f"import runpy\nrunpy.run_path({str(helper)!r})\n{submit}"
    calls = [("python", {"code": submit + "\nread_method('check-contact')"}), ("python", {"code": follow_up})]
    requests, steps = [], []

    class Provider(Handler):
        def do_POST(self):
            number = len(requests)
            requests.append(json.loads(self.body()))
            steps.append(sim.step)
            events = responses_stream(number, call=calls[number]) if number < len(calls) else responses_stream(number, text="Done.")
            self.reply(200, event_bytes(events), "text/event-stream")

    profile = load_profile(PROFILE_FILE, "astra")
    monkeypatch.setenv(profile["key_env"], "test")
    record = [asdict(entry) for entry in skills]
    manifest = {"skill_reading": reading, "general_skills": packaged, "external_skills": record}
    with efe() as (sim, _, _, endpoint), listen(Provider) as upstream:
        profile.update(url=upstream.rstrip("/"), fallbacks=[])
        result = run_trial({"endpoint": endpoint, "output": tmp_path / "result", "workspace": tmp_path / "work",
                            "manifest": manifest, "cutoff_seconds": 45, "instruction": "Inspect the contact."}, profile)
    assert result["termination"] == "agent_settled" and result["external_skills"] == record
    assert len(requests) == 3
    first = json.dumps(requests[0])
    assert "Check contact with the saved view." in first and "Unique contact instructions." not in first
    assert "User-invoked skill only." not in first
    assert any("Unique contact instructions." in body and "robot.brief()" in body for _, body in tool_outputs(requests[1]))
    assert any("verified millimetres" in body for _, body in tool_outputs(requests[2]))
    assert steps == ([0, 1, 2] if reading == "on_demand" else [0, 0, 1])
    assert ("Before the first movement" in first) == (reading != "on_demand")
    assert any(str(helper.parent.parent) in body for _, body in tool_outputs(requests[1]))
    assert all([t["name"] for t in packet["tools"]] == ["python"] for packet in requests)


def test_group_and_method_selection_with_explicit_replacement(tmp_path, monkeypatch, skill, efe_checkout):
    library = PROFILE_FILE.parent / "skills/general"
    entry = skill / "SKILL.md"
    entry.write_text(entry.read_text().replace("name: check-contact", "name: measure-a-feature"))
    mount = tmp_path / "skills"
    monkeypatch.setattr(external_skills, "SKILL_MOUNT", mount)
    selected = stage_skills([], mount, {"measure-a-feature"}, replacements=[skill])
    official, external = select_methods(library, "off", selected, include=["perception-localization"],
                                        exclude=["update-the-frame"], replace=["measure-a-feature"])
    release = MethodRelease(library, {}, external, packaged=official)
    assert release.index.keys() == {"measure-a-feature", "search-and-reacquire", "instance-assignment"}
    assert "Unique contact instructions." in release.bodies["measure-a-feature"]
    with pytest.raises(KeyError):
        release.blocks("removed", ["update-the-frame"])
    assert select_methods(library, "on", external, replace=["measure-a-feature"], reading="off") == ({}, [])

    checkout, image, (task, _) = efe_checkout
    out = tmp_path / "custom-job"
    monkeypatch.setattr(sys, "argv", ["pi_embodied", "prepare", "--environment", "docker", "--efe-root", str(checkout),
                                     "--profile", "astra", "--task", task, "--output", str(out), "--agent-image", str(image),
                                     "--general-skills", "off", "--include-skill", "perception-localization",
                                     "--replace-skill", str(skill), "--exclude-skill", "update-the-frame"])
    main()
    manifest = json.loads((out / "manifest.json").read_bytes())
    assert {s["name"] for s in manifest["skills"]} == release.index.keys()
    assert manifest["external_skills"] == [asdict(item) for item in selected]
    assert "measure-a-feature" not in manifest["official_methods"]
    assert (out / "skills/measure-a-feature/SKILL.md").read_bytes() == entry.read_bytes()
