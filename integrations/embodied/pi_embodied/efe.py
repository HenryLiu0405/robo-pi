"""Prepare isolated Harbor jobs from a compatible EFE checkout."""

from dataclasses import asdict
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import tomllib
from urllib.parse import urlsplit

from .external_skills import SKILL_MOUNT, stage_skills
from .gateway import LOGIN_ENDPOINTS
from .registry import TOOL_MOUNT, stage_tools
from .repl_methods import REQUIRED, select_methods, skill_inventory
from .resources import encode
from .snapshot import BASELINE, TRIAL_KINDS, Snapshot
from .trial import ROOT


EFE_COMMIT = "1d2b88129a18da4eae5e9867113d02f7462410b0"
HARBOR_VERSION = "0.23.0"
AGENT_IMAGE = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._:/@-]*")


def git(repo, *args):
    return subprocess.check_output(["git", "--no-optional-locks", "-C", str(repo), *args])


def image_context(output, tag, source=ROOT):
    """Freeze the source tree and its native Pi model catalog, leaving local credentials out."""
    source = Path(source).resolve()
    check = source / "packages/ai/scripts/check-model-data.ts"
    subprocess.run(["node", str(check)], check=True)
    output = output.resolve()
    # The source list must be captured before creating any build files.
    paths = git(source, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--",
                "package.json", "package-lock.json", "tsconfig.json", "tsconfig.base.json", "LICENSE",
                "README.md", ".npmrc", "packages", "integrations/embodied").decode().split("\0")
    model_data = source / "packages/ai/src/providers/data"
    paths.extend(str(path.relative_to(source)) for path in model_data.glob("*.json"))
    output.mkdir(parents=True, exist_ok=False)
    target = output / "source"
    digest = sha256()
    for relative in sorted(set(filter(None, paths))):
        entry = source / relative
        if entry.is_symlink() or not entry.is_file() or any(part in {".env", "auth.json"} for part in entry.parts):
            continue
        if entry.name.startswith(".env.") or entry.name.endswith((".key", ".pem")):
            continue
        value = entry.read_bytes()
        digest.update(relative.encode() + b"\x00" + sha256(value).digest())
        destination = target / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(entry, destination)
    source_hash = digest.hexdigest()
    (output / "source.sha256").write_text(source_hash + "\n")
    shutil.copyfile(source / "integrations/embodied/Containerfile", output / "Containerfile")
    manifest = {"tag": tag, "source_commit": git(source, "rev-parse", "HEAD").decode().strip(),
                "source_sha256": source_hash}
    package = target / "integrations/embodied/pi_embodied"
    if (package / "registry.py").is_file():
        manifest["features"] = ["external_skills", "skill_selection", "tool_registry"]
        if (package / "subscription.py").is_file():
            manifest["features"].append("subscription_login")
    elif (package / "external_skills.py").is_file():
        manifest["features"] = ["external_skills"]
    (output / "agent-image.json").write_bytes(encode(manifest))
    return manifest


def podman_task(root, task_id, destination):
    """Run EFE's staging helper in the selected checkout, including its own imports and environment."""
    script = root / "scripts/efe.py"
    if not script.is_file():
        raise ValueError("Podman staging requires scripts/efe.py with podman_copies(task_ids, output)")
    with TemporaryDirectory() as tmp:
        result = Path(tmp) / "copies.json"
        subprocess.run([sys.executable, "-B", "-c",
                        "import json, sys; from pathlib import Path; from efe import podman_copies; "
                        "Path(sys.argv[3]).write_text(json.dumps(podman_copies([sys.argv[1]], sys.argv[2])))",
                        task_id, str(destination), str(result)], cwd=script.parent,
                       env={**os.environ, "EFE_ROOT": str(root)}, check=True)
        return json.loads(result.read_bytes()).get(task_id)


def client_recipe(task, image):
    recipe = task / "environment" / "Dockerfile"
    contents = recipe.read_text()
    # Standard and realtime tasks start with the Python agent image. Keep
    # subsequent COPY --from lines and EFE's own client and metadata intact.
    match = re.search(r"(?m)^FROM\s+([^\s]+)([^\n]*)", contents)
    if not match or not re.search(r"(^|/)python:", match[1]):
        raise ValueError("Expected a Python base image for the EFE agent container")
    recipe.write_text(contents[:match.start(1)] + image + contents[match.end(1):])


def mount_agent_volumes(task, volumes):
    import yaml

    compose = task / "environment" / "docker-compose.yaml"
    document = yaml.safe_load(compose.read_bytes())
    services = document.get("services") if isinstance(document, dict) else None
    if not isinstance(services, dict) or not isinstance(services.get("main"), dict):
        raise ValueError("The EFE compose file must declare a main agent service")
    if volumes:
        services["main"].setdefault("volumes", []).extend(volumes)
        compose.write_text(yaml.safe_dump(document, sort_keys=False))


def sam3_sidecar(task, root, image, gpu):
    import yaml

    root = root.resolve()
    mounts = {
        "sam3-env/lib/python3.12/site-packages": "/opt/sam3-packages",
        "sam3-model-source": "/opt/sam3-source",
        "sam3-service": "/opt/sam3-service",
        "checkpoints": "/opt/sam3-checkpoints",
    }
    for path in mounts:
        if not (root / path).is_dir():
            raise ValueError(f"SAM3 runtime is missing {root / path}")
    if not (root / "checkpoints/sam3.pt").is_file() or not (root / "sam3-service/services/sam3_server.py").is_file():
        raise ValueError("SAM3 runtime needs its service source and checkpoint")
    if not gpu or gpu.endswith("=all"):
        raise ValueError("Set EFE_PODMAN_GPUS to the CDI device assigned to this trial")
    compose = task / "environment" / "docker-compose.yaml"
    document = yaml.safe_load(compose.read_bytes())
    services = document["services"]
    if "sam3" in services:
        raise ValueError("The task already defines a SAM3 service")
    services["sam3"] = {
        "image": image, "entrypoint": ["python", "-u"],
        "command": ["/opt/sam3-service/services/sam3_server.py", "--checkpoint", "/opt/sam3-checkpoints/sam3.pt",
                    "--port", "19303"],
        "volumes": [f"{root / path}:{destination}:ro" for path, destination in mounts.items()],
        "environment": {"PYTHONPATH": "/opt/sam3-packages:/opt/sam3-source", "PYTHONDONTWRITEBYTECODE": "1"},
        "devices": [gpu],
        "security_opt": ["unmask=/proc/*"],
    }
    compose.write_text(yaml.safe_dump(document, sort_keys=False))


def check_protocol(metadata):
    """Some older tasks only advertise the protocol at /spec. Leave those to the runtime."""
    protocol = metadata.get("metadata", {}).get("protocol")
    if protocol is not None and not re.fullmatch(r"(?:eai-standard|rcb-limited)/2\.[0-4]", str(protocol)):
        raise ValueError(
            f"Unsupported EFE protocol {protocol!r}. Supported: eai-standard or rcb-limited 2.0–2.4. "
            f"Use a compatible checkout such as {EFE_COMMIT}."
        )


def task_metadata(efe_root, task_id):
    """Preflight shared by Doctor and staging. Does not execute checkout code."""
    if Path(task_id).name != task_id or not task_id.endswith(("-standard", "-realtime")):
        raise ValueError("Select an exact Standard or Realtime task ID")
    candidates = [suite / task_id for suite in (efe_root / "tasks").iterdir()
                  if (suite / task_id / "task.toml").is_file()]
    if len(candidates) != 1:
        raise ValueError(f"Expected exactly one EFE task named {task_id}")
    original = candidates[0]
    for file in ("DIGEST", "instruction.md", "environment/Dockerfile", "environment/docker-compose.yaml"):
        if not (original / file).is_file():
            raise ValueError(f"EFE task {task_id} is missing {file}")
    stamp = efe_root / "scripts/stamp_mtimes.py"
    if not stamp.is_file():
        raise ValueError("EFE staging requires scripts/stamp_mtimes.py with --full support")
    metadata = tomllib.loads((original / "task.toml").read_text())
    check_protocol(metadata)
    return original, metadata, stamp


def prepare(efe_root, task_id, output, image_manifest, profile, *, environment="podman", sam3_root=None,
            sam3_url=None, transparent_egress=False, trial_kind="evaluation", snapshot_manifest=None,
            general_skills="on", execution_mode=None, skill_dirs=(), skill_reading=REQUIRED,
            include_skills=(), exclude_skills=(), replace_skills=(), tool_dirs=(), official_tools="on",
            include_tools=(), exclude_tools=(), replace_tools=(), tool_hosts=(), publish_to=None):
    if trial_kind not in TRIAL_KINDS or (trial_kind == "regression") != (snapshot_manifest is not None):
        raise ValueError("A snapshot manifest is required only in regression mode")
    evaluation = trial_kind == "evaluation"
    mode = "repl" if evaluation else "native"
    if execution_mode is not None and execution_mode != mode:
        raise ValueError(f"{trial_kind} requires execution_mode={mode}")
    execution_mode = mode
    if not evaluation and (skill_dirs or include_skills or exclude_skills or replace_skills):
        raise ValueError("Skill selection is used by Pi evaluation trials")
    if evaluation and "skill_selection" not in image_manifest.get("features", []):
        raise ValueError("This agent image predates extension skill selection. Build this branch with image-context.")
    if official_tools not in ("off", "on"):
        raise ValueError("official_tools must be on or off")
    if not evaluation and (tool_dirs or include_tools or exclude_tools or replace_tools or tool_hosts):
        raise ValueError("Tool selection is used by Pi evaluation trials")
    if evaluation and "tool_registry" not in image_manifest.get("features", []):
        raise ValueError("Build the extension agent image with tool registry support")
    snapshot = Snapshot.read(snapshot_manifest) if snapshot_manifest is not None else None
    if not snapshot and profile is None:
        raise ValueError("Evaluation requires a model profile")
    if evaluation and profile.get("key_env") in LOGIN_ENDPOINTS and "subscription_login" not in image_manifest["features"]:
        raise ValueError("This image predates subscription login. In Environments, clear Image manifest and choose Prepare environment.")
    efe_root = efe_root.resolve()
    revision = git(efe_root, "rev-parse", "HEAD").decode().strip()
    if not evaluation and revision != EFE_COMMIT:
        raise ValueError(f"EFE must be checked out at {EFE_COMMIT}")
    original, metadata, stamp = task_metadata(efe_root, task_id)
    mode = metadata.get("metadata", {}).get("mode") or task_id.rsplit("-", 1)[1]
    seed = metadata.get("metadata", {}).get("instance_seed")
    if seed is None:
        seed = metadata.get("metadata", {}).get("seeds", {}).get("default")
    if mode == "standard-realtime":
        mode = "realtime"
    if mode not in ("standard", "realtime"):
        raise ValueError(f"Unsupported EFE task timing mode {mode!r}")
    cutoff = metadata.get("agent", {}).get("timeout_sec")
    if type(cutoff) not in (int, float) or not math.isfinite(cutoff) or cutoff <= 0:
        raise ValueError("EFE task.toml must declare a positive agent.timeout_sec")
    image = image_manifest["tag"]
    if not AGENT_IMAGE.fullmatch(image) or not re.fullmatch(r"[a-f0-9]{64}", image_manifest["source_sha256"]):
        raise ValueError("Use an image manifest produced by image-context")
    if sam3_root and (sam3_url or environment != "podman"):
        raise ValueError("Stage a SAM3 sidecar under Podman or specify a SAM3 URL")

    output = output.resolve()
    published = output if publish_to is None else publish_to.resolve()
    if output.exists():
        raise FileExistsError(f"Choose a fresh job directory: {output}")
    if output.is_relative_to(original) or published.is_relative_to(original):
        raise ValueError("Choose a job directory outside the source task")
    library = ROOT / "integrations/embodied/skills/general"
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as temporary:
        staging = Path(temporary) / "job"
        staging.mkdir()
        bundle = staging / "skills"
        official, _ = select_methods(library, general_skills, [], include=include_skills, reading="on_demand")
        reserved = official.keys() | {file.parent.name for file, _ in official.values()}
        staged = stage_skills(skill_dirs, bundle, reserved, replacements=replace_skills) if skill_dirs or replace_skills else []
        packaged, external = select_methods(library, general_skills, staged, include=include_skills,
                                            exclude=exclude_skills, replace=reserved & {s.name for s in staged},
                                            reading=skill_reading if evaluation else "off")
        tool_stage = staging / "tools"
        bundles = stage_tools(tool_dirs, tool_stage) if tool_dirs else []
        for unused in set(staged) - set(external):
            shutil.rmtree(bundle / unused.name)
        if staged and not external:
            bundle.rmdir()
        copied = podman_task(efe_root, task_id, staging / "tasks") if environment == "podman" else None
        task = Path(copied).resolve() if copied else staging / "tasks" / original.parent.name / task_id
        if not task.is_relative_to(staging / "tasks"):
            raise ValueError("EFE Podman staging must return a task copy in the requested directory")
        if not copied:
            shutil.copytree(original, task)
        client_recipe(task, image)
        mounts = []
        if snapshot:
            snapshot.stage(staging / "snapshot")
            mounts.append(("snapshot", BASELINE.parent))
        if external:
            mounts.append(("skills", SKILL_MOUNT))
        if bundles:
            mounts.append(("tools", TOOL_MOUNT))
        mount_agent_volumes(task, [{"type": "bind", "source": str(published / name).replace("$", "$$"),
                                   "target": str(target), "read_only": True} for name, target in mounts])
        if sam3_root:
            sam3_sidecar(task, sam3_root, image, os.environ.get("EFE_PODMAN_GPUS"))
            sam3_url = "http://127.0.0.1:19303"
        subprocess.run([sys.executable, str(stamp), "--full", str(task)], check=True)

        model, credentials, hosts = None, {}, []
        if not snapshot:
            routes = [profile, *profile["fallbacks"]]
            credentials = {item["key_env"]: "${" + item["key_env"] + ":-}" for item in profile["fallbacks"]}
            credentials[profile["key_env"]] = "${" + profile["key_env"] + "}"
            hosts = list(dict.fromkeys(urlsplit(item["url"]).hostname for item in routes))
            model = ("google" if profile["auth"] == "google" else "openai") + "/" + profile["model"]
        manifest = {
            "classification": "controller_regression" if snapshot else "custom_harness", "trial_kind": trial_kind,
            "general_skills": general_skills if trial_kind == "evaluation" else "off",
            "execution_mode": execution_mode,
            "efe_commit": revision, "harbor_version": HARBOR_VERSION,
            "task": task_id, "mode": mode, "seed": seed, "task_digest": (original / "DIGEST").read_text().strip(),
            "cutoff_seconds": cutoff, "prepared_agent": image_manifest, "model": profile if model else None,
            "model_hosts": hosts,
            "sam3_url": sam3_url, "environment": environment,
        }
        if snapshot:
            manifest["snapshot"] = {"sha256": snapshot.digest, "files": snapshot.hashes}
        if evaluation:
            manifest.update(official_tools=official_tools, include_tools=list(include_tools), exclude_tools=list(exclude_tools),
                            replace_tools=list(replace_tools), tool_bundles=[asdict(b) for b in bundles],
                            tool_hosts=list(tool_hosts), skill_reading=skill_reading, official_methods=list(packaged),
                            skills=skill_inventory(packaged, external))
        if external:
            manifest["external_skills"] = [asdict(skill) for skill in external]
        job = {
            "job_name": f"{task_id}-regression" if snapshot else task_id,
            "jobs_dir": str(published / "jobs"), "n_attempts": 1, "n_concurrent_trials": 1,
            "retry": {"max_retries": 0}, "environment": {"type": environment},
            "tasks": [{"path": str(published / task.relative_to(staging))}],
            "agents": [{
                "import_path": "pi_embodied.harbor_agent:PiEmbodiedAgent",
                "model_name": model,
                "extra_allowed_hosts": list(dict.fromkeys([*hosts, *tool_hosts])), "env": credentials,
                "kwargs": {
                    "profile": manifest["model"], "task": task_id, "mode": mode, "cutoff_seconds": cutoff,
                    "source_sha256": image_manifest["source_sha256"], "sam3_url": sam3_url,
                    "transparent_egress": transparent_egress, "manifest": manifest,
                },
            }],
        }
        (staging / "manifest.json").write_bytes(encode(manifest))
        (staging / "job.json").write_bytes(encode(job))
        staging.rename(output)
    return output / "job.json"
