import json
import subprocess
import sys

import pytest

from pi_embodied import doctor


@pytest.fixture
def offline(monkeypatch):
    """A machine with Python only: no node, no container engine, no EFE checkout, no credentials."""
    monkeypatch.setattr(doctor, "which", lambda name: None)
    monkeypatch.setattr(doctor, "run", lambda command, timeout=10: (None, "not run in tests"))
    for name in ("EFE_ROOT", "AGENT_IMAGE", "COLORTERM", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR", "WEZTERM_PANE",
                 "ITERM_SESSION_ID", "TERM_PROGRAM"):
        monkeypatch.delenv(name, raising=False)


def test_groups_follow_what_they_unlock(offline):
    report = doctor.doctor()
    assert [group["id"] for group in report["groups"]] == ["recorded", "live", "profiles", "optional", "terminal"]
    checks = {item["id"]: item for group in report["groups"] for item in group["checks"]}
    for ident in ("python", "pi_embodied", "example_tools", "observation", "node", "container", "harbor",
                  "efe_root", "agent_image", "model_data", "sam3", "truecolor", "images"):
        assert ident in checks
    assert checks["example_tools"]["status"] == doctor.OK
    assert checks["observation"]["status"] == doctor.OK
    assert checks["agent_image"]["status"] == doctor.SKIP
    assert set(report) == {"version", "host", "elapsed_seconds", "groups", "summary"}


def test_every_failure_has_a_cause_and_a_fix(offline):
    report = doctor.doctor()
    failures = [item for group in report["groups"] for item in group["checks"] if item["status"] == doctor.FAIL]
    assert {"node", "container", "efe_root"} <= {item["id"] for item in failures}
    for item in failures:
        assert item.get("cause"), item
        assert item.get("fix"), item
    assert report["summary"]["live_blockers"][:2] == ["node", "container"]


def test_profiles_report_variable_names_never_values(tmp_path, monkeypatch):
    profiles = tmp_path / "models.json"
    profiles.write_text(json.dumps({
        "public": {"model": "m1", "url": "https://example.invalid/v1"},
        "keyed": {"model": "m2", "url_env": "ROBO_TEST_URL", "key_env": "ROBO_TEST_KEY"},
    }))
    monkeypatch.setenv("ROBO_TEST_URL", "https://secret.example.invalid")
    monkeypatch.delenv("ROBO_TEST_KEY", raising=False)
    public, keyed = doctor.profile_checks(profiles)
    assert public["status"] == doctor.OK
    assert keyed["status"] == doctor.FAIL
    assert keyed["detail"] == "needs ROBO_TEST_KEY"
    assert keyed["fix"] == ["export ROBO_TEST_KEY=..."]
    monkeypatch.setenv("ROBO_TEST_KEY", "sk-do-not-print")
    keyed = doctor.profile_checks(profiles)[1]
    assert keyed["status"] == doctor.OK
    assert "sk-do-not-print" not in json.dumps(keyed)
    assert "secret.example.invalid" not in json.dumps(keyed)


def test_terminal_row_names_the_image_protocol(monkeypatch):
    for name in ("KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR", "WEZTERM_PANE", "ITERM_SESSION_ID"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("TERM", "xterm-256color")
    monkeypatch.setenv("TERM_PROGRAM", "ghostty")
    monkeypatch.setenv("COLORTERM", "truecolor")
    color, image = doctor.terminal_checks()
    assert color["status"] == doctor.OK
    assert (image["status"], image["detail"]) == (doctor.OK, "kitty · full camera frames")
    monkeypatch.setenv("TERM_PROGRAM", "Apple_Terminal")
    monkeypatch.delenv("COLORTERM")
    color, image = doctor.terminal_checks()
    assert color["status"] == doctor.WARN
    assert image["detail"] == "none · text placeholders"


def test_plain_text_names_the_next_step(offline):
    text = doctor.render_text(doctor.doctor())
    assert text.startswith("Robo-Pi doctor · ")
    assert "RECORDED  no simulator, no model" in text
    assert "You can start now: npm run robo -- replay integrations/embodied/tui/fixtures/trials/c3_3a-retrieve-meat" in text
    assert "Next blocker: Node 22.19+" in text


def test_command_line_prints_json():
    done = subprocess.run([sys.executable, "-m", "pi_embodied", "doctor", "--json"], capture_output=True, text=True,
                          timeout=120, check=True)
    report = json.loads(done.stdout)
    assert report["version"] == 1
    assert report["groups"][0]["id"] == "recorded"
