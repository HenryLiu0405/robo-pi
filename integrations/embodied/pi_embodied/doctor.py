"""Check what this machine can run, grouped by what each group unlocks, with a fix for every failure."""

from importlib import metadata
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

from .efe import EFE_COMMIT, HARBOR_VERSION, task_metadata
from .registry import ToolRegistry, stage_tools
from .trial import ROOT


EMBODIED = ROOT / "integrations/embodied"
EXAMPLES = EMBODIED / "examples"
PROFILES = EMBODIED / "models.json"
NODE_MINIMUM = (22, 19, 0)
DEFAULT_AGENT_IMAGE = "pi-embodied:extensions"
OK, FAIL, WARN, SKIP = "ok", "fail", "warn", "skip"
MARKS = {OK: "✓", FAIL: "✗", WARN: "!", SKIP: "○"}


def which(name):
    return shutil.which(name)


def run(command, timeout=10):
    """Return (exit code, stdout), or (None, reason) when the command cannot start or times out."""
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=timeout, cwd=ROOT)
    except (OSError, subprocess.TimeoutExpired) as error:
        return None, str(error)
    return done.returncode, done.stdout.strip()


def home(path):
    text, user = str(path), str(Path.home())
    return "~" + text[len(user):] if text == user or text.startswith(user + os.sep) else text


def mac():
    return sys.platform == "darwin"


def check(ident, label, status, detail, *, cause=None, fix=(), note=None):
    item = {"id": ident, "label": label, "status": status, "detail": detail}
    if cause:
        item["cause"] = cause
    if fix:
        item["fix"] = list(fix)
    if note:
        item["note"] = note
    return item


def python_check():
    detail = ".".join(map(str, sys.version_info[:3])) + " · " + home(sys.executable)
    if sys.version_info >= (3, 12):
        return check("python", "Python 3.12+", OK, detail)
    return check("python", "Python 3.12+", FAIL, detail, cause="pi_embodied needs Python 3.12 or newer.",
                 fix=["brew install python@3.12" if mac() else "uv python install 3.12"])


def package_check():
    source = Path(__file__).resolve().parent.parent
    try:
        metadata.version("pi-embodied-integration")
    except metadata.PackageNotFoundError:
        return check("pi_embodied", "pi_embodied", WARN, f"imported from {home(source)} without an install",
                     cause="Python finds the package only from this directory.",
                     fix=["python -m pip install -e ./integrations/embodied"])
    if source.is_relative_to(ROOT):
        return check("pi_embodied", "pi_embodied", OK, f"editable install · {source.relative_to(ROOT)}")
    return check("pi_embodied", "pi_embodied", OK, f"installed · {home(source)}")


def bundle_check():
    try:
        with TemporaryDirectory() as tmp:
            staged = Path(tmp) / "tools"
            registry = ToolRegistry()
            registry.load(stage_tools([EXAMPLES / "policies"], staged), staged)
    except Exception as error:  # Importing a developer bundle can raise anything.
        return check("example_tools", "Example Tool bundle", FAIL, "does not load", cause=str(error),
                     fix=["python -m pip install -e ./integrations/embodied"])
    names = sorted(registry.entries)
    return check("example_tools", "Example Tool bundle", OK, f"{len(names)} tools load · {' '.join(names)}")


def observation_check():
    try:
        recording = json.loads((EXAMPLES / "observation.json").read_bytes())
        size = f"{len(recording['rgb'][0])}×{len(recording['rgb'])} RGB"
    except (OSError, ValueError, KeyError, IndexError, TypeError) as error:
        return check("observation", "Recorded observation", FAIL, "unreadable", cause=str(error),
                     fix=["git checkout -- integrations/embodied/examples/observation.json"])
    task = recording.get("task", "unknown task").removesuffix("-standard")
    return check("observation", "Recorded observation", OK, f"{task} · {size} · {recording.get('camera', 'camera')}")


def node_check():
    install = "brew install node" if mac() else "Install Node 22.19+ from https://nodejs.org"
    if not which("node"):
        return check("node", "Node 22.19+", FAIL, "not found on PATH", cause="Pi runs on Node.js.", fix=[install])
    code, output = run(["node", "--version"])
    match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", output or "")
    if code != 0 or not match:
        return check("node", "Node 22.19+", FAIL, "node --version failed", cause=output or "no output", fix=[install])
    if tuple(map(int, match.groups())) < NODE_MINIMUM:
        return check("node", "Node 22.19+", FAIL, f"{output} is too old", cause="Pi needs Node 22.19 or newer.",
                     fix=["brew upgrade node" if mac() else install])
    return check("node", "Node 22.19+", OK, output)


def runtime_check():
    """Return the container check and the runtime that answered, if any."""
    note = "Linux GPU worker? Use --environment podman and set EFE_PODMAN_GPUS."
    found = [name for name in ("docker", "podman") if which(name)]
    if not found:
        fix = ["brew install --cask docker", "open -a Docker"] if mac() else ["sudo apt-get install -y podman"]
        return check("container", "Docker or Podman", FAIL, "not found on PATH",
                     cause="Harbor runs each EFE task in a container. Install one, start it, then re-check.",
                     fix=fix, note=note), None
    for name in found:
        version = "{{.ServerVersion}}" if name == "docker" else "{{.Version.Version}}"
        code, output = run([name, "info", "--format", version])
        if code == 0:
            return check("container", "Docker or Podman", OK, f"{name} {output}".strip()), name
    name = found[0]
    fix = ["open -a Docker"] if mac() and name == "docker" else [f"sudo systemctl start {name}"]
    return check("container", "Docker or Podman", FAIL, f"{name} is installed but not running",
                 cause="Start the container engine, then re-check.", fix=fix, note=note), None


def harbor_check():
    fix = ["python -m pip install -e './integrations/embodied[efe]'"]
    try:
        version = metadata.version("harbor")
    except metadata.PackageNotFoundError:
        return check("harbor", "Harbor CLI", FAIL, "not installed · comes with the [efe] extra",
                     cause="Harbor stages and runs each EFE task.", fix=fix)
    if version != HARBOR_VERSION:
        return check("harbor", "Harbor CLI", WARN, f"{version}, expected {HARBOR_VERSION}",
                     cause="The Harbor agent adapter targets one Harbor release.", fix=fix)
    return check("harbor", "Harbor CLI", OK, version)


def efe_check(task=None):
    fix = ["export EFE_ROOT=/absolute/path/to/embodied-first-exam"]
    value = os.environ.get("EFE_ROOT")
    if not value:
        return check("efe_root", "EFE checkout", FAIL, "EFE_ROOT is unset",
                     cause="EFE_ROOT points at your Embodied First Exam checkout, which holds the tasks.", fix=fix)
    root = Path(value).expanduser()
    if not (root / "tasks").is_dir():
        return check("efe_root", "EFE checkout", FAIL, f"{home(root)} has no tasks/ directory",
                     cause="EFE_ROOT must point at an EFE checkout.", fix=fix)
    code, commit = run(["git", "-C", str(root), "rev-parse", "HEAD"])
    if code != 0:
        return check("efe_root", "EFE checkout", WARN, f"{home(root)} · not a git checkout",
                     cause="Manifests record the EFE commit, so use a git checkout.", fix=fix)
    if task:
        try:
            task_metadata(root, task)
        except (ValueError, OSError) as error:
            return check("efe_root", "EFE checkout", FAIL, task, cause=str(error), fix=fix)
    note = None if commit == EFE_COMMIT else f"Regression trials need commit {EFE_COMMIT[:7]}."
    return check("efe_root", "EFE checkout", OK, f"{home(root)} · {commit[:7]}", note=note)


def image_check(runtime):
    tag = os.environ.get("AGENT_IMAGE", DEFAULT_AGENT_IMAGE)
    if runtime is None:
        return check("agent_image", "Agent image", SKIP, f"{tag} · waits for Docker or Podman")
    if run([runtime, "image", "inspect", tag])[0] == 0:
        return check("agent_image", "Agent image", OK, tag)
    image = '"$RUN_ROOT/image"' if os.environ.get("RUN_ROOT") else "runs/image"
    return check("agent_image", "Agent image", FAIL, f"{tag} is not built",
                 cause="Trials run Pi from this image. Build it once per source change.",
                 fix=[f"python -m pi_embodied image-context --tag {tag} --output {image}",
                      f"{runtime} build --tag {tag} --file {image}/Containerfile {image}"])


def model_data_check(node_ready):
    fix = ["npm ci --ignore-scripts", "npm run hydrate:model-data"]
    cause = "The agent image freezes Pi's model catalogue from this checkout."
    if not node_ready:
        return check("model_data", "Model catalogue", SKIP, "waits for Node")
    if not (ROOT / "node_modules").is_dir():
        return check("model_data", "Model catalogue", FAIL, "npm dependencies are not installed", cause=cause, fix=fix)
    if run(["node", "packages/ai/scripts/check-model-data.ts"], timeout=60)[0] == 0:
        return check("model_data", "Model catalogue", OK, "hydrated")
    return check("model_data", "Model catalogue", FAIL, "missing or stale", cause=cause, fix=fix)


def profile_checks(path=PROFILES):
    checks = []
    try:
        profiles = json.loads(path.read_bytes())
        if not isinstance(profiles, dict) or not profiles or not all(isinstance(p, dict) for p in profiles.values()):
            raise ValueError
    except (OSError, ValueError):
        return [check("profiles_file", "Model profiles", FAIL, "Cannot load model profiles",
                      cause="The profiles file must contain a JSON object with one entry per deployment.",
                      fix=["python -m pi_embodied doctor --profiles my-models.json"])]
    for name, profile in profiles.items():
        names = [profile[key] for key in ("url_env", "key_env") if key in profile]
        if not all(isinstance(variable, str) and variable.isidentifier() for variable in names):
            checks.append(check(f"profile:{name}", name, FAIL, "Invalid environment variable name",
                                cause="url_env and key_env must be variable names.",
                                fix=["python -m pi_embodied doctor --profiles my-models.json"]))
            continue
        missing = [variable for variable in names if not os.environ.get(variable)]
        label = f"{name} · {profile.get('model', '?')}"
        note = "public endpoint, easiest start" if "url" in profile else None
        if missing:
            checks.append(check(f"profile:{name}", label, FAIL, "needs " + " + ".join(missing),
                                cause=f"Export {' and '.join(missing)} in this shell. Doctor reads names, never values.",
                                fix=[f"export {variable}=..." for variable in missing], note=note))
        else:
            checks.append(check(f"profile:{name}", label, OK, "ready · " + " + ".join(names), note=note))
    return checks


def terminal_checks():
    term, program = os.environ.get("TERM", ""), os.environ.get("TERM_PROGRAM", "").lower()
    truecolor = os.environ.get("COLORTERM", "").lower() in {"truecolor", "24bit"}
    kitty = (bool(os.environ.get("KITTY_WINDOW_ID") or os.environ.get("GHOSTTY_RESOURCES_DIR")
                  or os.environ.get("WEZTERM_PANE")) or "kitty" in term or program in {"ghostty", "wezterm"})
    iterm = bool(os.environ.get("ITERM_SESSION_ID")) or program == "iterm.app"
    protocol = "kitty" if kitty else "iterm2" if iterm else None
    if truecolor:
        color = check("truecolor", "Truecolor", OK, "24-bit color")
    else:
        color = check("truecolor", "Truecolor", WARN, "256 colors · camera frames show as text",
                      cause="COLORTERM does not announce 24-bit color.", fix=["export COLORTERM=truecolor"])
    if protocol:
        image = check("images", "Image protocol", OK, f"{protocol} · full camera frames")
    else:
        image = check("images", "Image protocol", SKIP,
                      "none · half-block thumbnails" if truecolor else "none · text placeholders",
                      note="Kitty, Ghostty, WezTerm and iTerm2 draw full camera frames.")
    return [color, image]


def host():
    name, system = platform.node(), platform.system()
    if system == "Darwin":
        code, computer = run(["scutil", "--get", "ComputerName"], timeout=3)
        name = computer if code == 0 and computer else name
        system = f"macOS {platform.mac_ver()[0]}"
    return {"name": name, "os": system, "arch": platform.machine()}


def doctor(profiles_path=PROFILES, task=None):
    started = time.monotonic()
    recorded = [python_check(), package_check(), bundle_check(), observation_check()]
    node = node_check()
    container, runtime = runtime_check()
    live = [node, container, harbor_check(), efe_check(task), image_check(runtime), model_data_check(node["status"] == OK)]
    profiles = profile_checks(profiles_path)
    groups = [
        {"id": "recorded", "title": "Recorded", "subtitle": "no simulator, no model",
         "unlocks": "Replay a recorded trial and run your Tool on a recording.", "checks": recorded},
        {"id": "live", "title": "Live EFE trial", "subtitle": "simulator in a container",
         "unlocks": "Run an EFE task through Harbor.", "checks": live},
        {"id": "profiles", "title": "Model profiles", "subtitle": str(PROFILES.relative_to(ROOT)) if profiles_path == PROFILES else home(profiles_path),
         "unlocks": "Let a model drive a live trial.", "checks": profiles},
        {"id": "optional", "title": "Optional", "subtitle": "", "unlocks": "Extra perception services.",
         "checks": [check("sam3", "SAM3 grounding", SKIP, "--sam3-url or --sam3-root; saved masks work without it")]},
        {"id": "terminal", "title": "Terminal", "subtitle": "", "unlocks": "Colors and camera frames in the TUI.",
         "checks": terminal_checks()},
    ]
    return {
        "version": 1,
        "host": host(),
        "elapsed_seconds": round(time.monotonic() - started, 2),
        "groups": groups,
        "summary": {
            "recorded_ready": all(item["status"] == OK for item in recorded),
            "live_blockers": [item["id"] for item in live if item["status"] == FAIL],
            "profiles_ready": [item["id"].split(":", 1)[1] for item in profiles if item["status"] == OK],
        },
    }


def group_status(group):
    checks = group["checks"]
    if group["id"] == "profiles":
        return f"{sum(item['status'] == OK for item in checks)} of {len(checks)} ready"
    if group["id"] in {"optional", "terminal"}:
        return ""
    failed = sum(item["status"] == FAIL for item in checks)
    return f"{failed} blocker{'s' * (failed != 1)}" if failed else "ready"


def next_step(report):
    summary = report["summary"]
    lines = []
    if summary["recorded_ready"]:
        lines.append("You can start now: npm run robo -- replay integrations/embodied/tui/fixtures/trials/c3_3a-retrieve-meat")
    blockers = [item for group in report["groups"] if group["id"] in {"recorded", "live"}
                for item in group["checks"] if item["status"] == FAIL]
    if blockers:
        first = blockers[0]
        lines.append(f"Next blocker: {first['label']} ({first['detail']}). {first.get('cause', '')}".rstrip())
        lines.extend(f"  $ {command}" for command in first.get("fix", []))
    elif not summary["profiles_ready"]:
        lines.append("Next: export the credential for one model profile, for example GEMINI_API_KEY.")
    else:
        lines.append("Ready for live trials with: " + ", ".join(summary["profiles_ready"]))
    return lines


def render_text(report):
    info = report["host"]
    lines = [f"Robo-Pi doctor · {info['name']} · {info['os']} · {info['arch']}", ""]
    for group in report["groups"]:
        title = group["title"].upper() + (f"  {group['subtitle']}" if group["subtitle"] else "")
        status = group_status(group)
        lines.append(title + " " * max(2, 76 - len(title) - len(status)) + status if status else title)
        for item in group["checks"]:
            lines.append(f"  {MARKS[item['status']]} {item['label']:<26} {item['detail']}")
            if item["status"] in {FAIL, WARN}:
                if item.get("cause"):
                    lines.append(f"      {item['cause']}")
                lines.extend(f"      $ {command}" for command in item.get("fix", []))
        lines.append("")
    lines.extend(next_step(report))
    return "\n".join(lines)


def main(as_json=False, profiles_path=PROFILES, task=None):
    report = doctor(profiles_path, task)
    print(json.dumps(report, ensure_ascii=False, indent=2) if as_json else render_text(report))
    return 0
