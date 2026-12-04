import json
import subprocess
import sys

import pytest

from pi_embodied import inventory
from pi_embodied.repl_methods import packaged_method_files
from pi_embodied.schemas import TOOLS


EXAMPLES = inventory.EMBODIED / "examples"


def methods(report):
    return {method["name"]: method for group in report["skills"]["groups"] for method in group["methods"]}


def test_lists_every_packaged_method_with_its_group_and_provenance():
    report = inventory.inventory()
    catalog = packaged_method_files(inventory.LIBRARY)
    assert methods(report).keys() == catalog.keys()
    assert len(report["skills"]["groups"]) == 8
    grasp = next(group for group in report["skills"]["groups"] if group["name"] == "grasp-transport")
    assert grasp["description"].startswith("Choose or change a grasp")
    lift = methods(report)["verify-the-lift"]
    assert lift["number"] == "06"
    assert lift["title"] == "Distinguish an empty grasp from slip"
    assert lift["when"] == "The gripper closed and attachment is still unclear."
    assert lift["path"] == "integrations/embodied/skills/general/grasp-transport/06-verify-the-lift.md"
    assert lift["selected"] is True
    assert report["skills"]["snapshot"]["repository"] == "HumanCLAW"
    assert report["skills"]["snapshot"]["methods"] == 35
    assert report["skills"]["bundles"] == []


def test_skill_selection_comes_from_select_methods():
    pytest.importorskip("yaml")
    report = inventory.inventory(skill_dirs=[EXAMPLES / "reach-feedback"], exclude_skills=["grasp-transport"],
                                 include_skills=[])
    chosen = methods(report)
    assert not chosen["verify-the-lift"]["selected"]
    assert chosen["search-and-reacquire"]["selected"]
    [bundle] = report["skills"]["bundles"]
    assert bundle["name"] == "reach-feedback"
    assert bundle["path"] == "integrations/embodied/examples/reach-feedback"
    assert bundle["selected"] and bundle["readable"]
    off = inventory.inventory(general_skills="off", include_skills=["handover"])
    assert [name for name, method in methods(off).items() if method["selected"]] == ["handover"]


def test_an_invalid_selection_is_reported_not_raised():
    report = inventory.inventory(general_skills="off")
    assert "needs at least one readable skill" in report["skills"]["error"]
    assert not any(method["selected"] for method in methods(report).values())


def test_tools_list_official_and_example_bundles():
    report = inventory.inventory(exclude_tools=["watch"])
    items = {item["name"]: item for item in report["tools"]["items"]}
    assert set(TOOLS) | {"demo_vla", "demo_wam", "demo_vln", "demo_rl"} == items.keys()
    spec = items["solve_ik"]
    assert spec["source"] == "official" and spec["requires"] == ["solve_ik"] and spec["selected"]
    assert spec["input_schema"]["type"] == "object"
    assert spec["version"] == report["tools"]["official_version"]
    assert not items["watch"]["selected"]
    demo = items["demo_rl"]
    assert demo["source"] == "external:policies"
    assert demo["bundle"] == "integrations/embodied/examples/policies"
    assert demo["example"] and not demo["selected"]
    assert set(demo["input_schema"]["required"]) == {"position", "goal"}
    assert len(demo["version"]) == 64


def test_a_passed_tool_bundle_is_selected_and_a_broken_one_is_reported(tmp_path):
    broken = tmp_path / "broken"
    broken.mkdir()
    (broken / "tools.py").write_text("raise RuntimeError('model weights missing')\n")
    report = inventory.tools([EXAMPLES / "policies", broken], official="off", include=["robot_spec"])
    items = {item["name"]: item for item in report["items"]}
    assert items["demo_rl"]["selected"] and not items["demo_rl"]["example"]
    assert items["robot_spec"]["selected"] and not items["observe_rgbd"]["selected"]
    assert report["errors"] == [{"bundle": str(broken.resolve()), "error": "model weights missing"}]
    with pytest.raises(ValueError):
        inventory.tools(official="off", include=["not_a_tool"])


def test_profiles_report_readiness_by_variable_name_never_values(tmp_path, monkeypatch):
    profiles = tmp_path / "models.json"
    profiles.write_text(json.dumps({
        "public": {"model": "m1", "api": "google-generative-ai", "url": "https://example.invalid/v1",
                   "key_env": "ROBO_INV_KEY"},
        "routed": {"model": "m2", "url_env": "ROBO_INV_URL", "key_env": "ROBO_INV_KEY",
                   "fallbacks": [{"url_env": "ROBO_INV_URL_2", "key_env": "ROBO_INV_KEY_2"}]},
    }))
    monkeypatch.setenv("ROBO_INV_URL", "https://secret.example.invalid")
    monkeypatch.setenv("ROBO_INV_KEY", "sk-do-not-print")
    monkeypatch.delenv("ROBO_INV_URL_2", raising=False)
    monkeypatch.delenv("ROBO_INV_KEY_2", raising=False)
    public, routed = inventory.profiles(profiles)["items"]
    assert public["ready"] and public["url"] == "https://example.invalid/v1"
    assert routed["ready"] and routed["missing"] == [] and routed["fallbacks"] == 1
    assert [(item["name"], item["role"], item["set"]) for item in routed["env"]] == [
        ("ROBO_INV_URL", "url", True), ("ROBO_INV_KEY", "key", True),
        ("ROBO_INV_URL_2", "fallback url", False), ("ROBO_INV_KEY_2", "fallback key", False)]
    monkeypatch.delenv("ROBO_INV_KEY")
    report = inventory.profiles(profiles)
    assert report["items"][1]["missing"] == ["ROBO_INV_KEY"]
    text = json.dumps(report)
    assert "sk-do-not-print" not in text and "secret.example.invalid" not in text


def test_cli_prints_json_and_text():
    root = inventory.EMBODIED
    done = subprocess.run([sys.executable, "-m", "pi_embodied", "inventory", "--json"], cwd=root,
                          capture_output=True, text=True, check=True)
    report = json.loads(done.stdout)
    assert set(report) == {"version", "skills", "tools", "profiles"} and report["version"] == 1
    text = subprocess.run([sys.executable, "-m", "pi_embodied", "inventory"], cwd=root, capture_output=True,
                          text=True, check=True).stdout
    assert text.startswith("SKILLS  35 methods in 8 groups")
    assert "MODEL PROFILES" in text
