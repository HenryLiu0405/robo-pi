"""Read completed Harbor trials and local recordings without importing the agent or running Tools."""

from collections import Counter
from dataclasses import dataclass
import json
import math
from pathlib import Path


def number(value):
    return value if type(value) in (int, float) and math.isfinite(value) else None


def read_object(path):
    try:
        data = json.loads(path.read_bytes())
    except (OSError, ValueError):
        return {}
    if path.name == "reward.json" and number(data) is not None:
        return {"reward": data}
    return data if isinstance(data, dict) else {}


def rows(path):
    if not path.is_file():
        return
    with path.open("rb") as file:
        for line in file:
            try:
                row = json.loads(line)
            except ValueError:  # A live or interrupted writer can leave an incomplete final row.
                continue
            if isinstance(row, dict):
                yield row


@dataclass(frozen=True)
class Trial:
    root: Path
    evidence: Path

    @property
    def verifier(self):
        return self.root / "verifier"

    def manifest(self):
        # A copied trial retains its configuration even when its original job directory is gone.
        config = read_object(self.root / "config.json")
        if not config:
            config = read_object(self.root / "result.json").get("config") or {}
        manifest = ((config.get("agent") or {}).get("kwargs") or {}).get("manifest")
        if manifest:
            return manifest
        for directory in (self.root, *list(self.root.parents)[:3]):
            manifest = read_object(directory / "manifest.json")
            if manifest.get("task"):
                return manifest
            job = read_object(directory / "job.json")
            for agent in job.get("agents") or []:
                manifest = (agent.get("kwargs") or {}).get("manifest")
                if manifest:
                    return manifest
        return {}


def trials(directory):
    """Find trials, including failures before the agent starts. Never walk a staged task or image."""
    root = Path(directory).resolve()
    if not root.is_dir():
        raise ValueError(f"Not a directory: {directory}")

    def visit(path):
        evidence = path / "agent/pi-embodied"
        result = read_object(path / "result.json")
        if (evidence.is_dir() or (path / "verifier").is_dir() or (path / "exception.txt").is_file()
                or result.get("trial_name") or result.get("exception_info")):
            if (path / "harness-result.json").is_file():
                evidence = path
            yield Trial(path, evidence)
            return
        if any((path / name).exists() for name in ("harness-result.json", "resources/repl-cells.jsonl",
                                                   "tools.json", "sessions", "model-requests.jsonl")):
            harbor = path.name == "pi-embodied" and path.parent.name == "agent"
            yield Trial(path.parent.parent if harbor else path, path)
            return
        if (path / "agent-image.json").is_file():
            return
        if (path / "job.json").is_file():
            if (path / "jobs").is_dir():
                yield from visit(path / "jobs")
            return
        for child in sorted(path.iterdir()):
            if child.name.startswith(".") or child.name in {
                "node_modules", "workspace", "tasks", "resources", "artifacts", "image", "embodied-first-exam"
            }:
                continue
            if not child.is_symlink() and child.is_dir():
                yield from visit(child)

    yield from visit(root)


def outcome(trial, harness, grade):
    """Keep the raw verifier score even when the run cannot be used for success-rate statistics."""
    result = read_object(trial.root / "result.json")
    score_file = trial.verifier / "reward.txt"
    if score_file.is_file():
        try:
            reward = number(float(score_file.read_text().strip()))
        except (OSError, ValueError):
            reward = None
    else:
        reward = number(grade["reward"] if grade.get("reward") is not None else grade.get("success"))
    termination = harness.get("termination")
    exception = result.get("exception_info")
    cause = None
    if termination in ("integration_error", "model_request_failed"):
        cause = termination
    elif exception or (trial.root / "exception.txt").is_file():
        cause = (exception.get("exception_type") if isinstance(exception, dict) else None) or "harbor_exception"
    else:
        cause = next((key for key in ("infra_error", "grader_error", "sim_error", "instance_mismatch")
                      if grade.get(key) in (1, True)), None)
    if cause:
        status = "ERROR"
    elif grade.get("no_verdict") or grade.get("missing_log") or grade.get("finalized") == 0 or reward is None:
        status, cause = "UNSCORED", "no_verdict" if reward is not None else "missing_or_invalid_reward"
    else:
        status = "PASSED" if reward >= 1 else "FAILED"
    return {"status": status, "reward": reward, "reason": cause, "termination": termination,
            "valid": status in ("PASSED", "FAILED")}


def batch_result(jobs):
    """A successful Harbor subprocess can still contain a failed agent launch."""
    counts = Counter()
    for job in jobs:
        found = list(trials(job.parent))
        if not found:
            counts["UNSCORED"] += 1
            print(f"{job.parent.name}  UNSCORED  no trial output")
        for trial in found:
            item = outcome(trial, read_object(trial.evidence / "harness-result.json"),
                           read_object(trial.verifier / "reward.json"))
            counts[item["status"]] += 1
            print(f"{trial.root.name}  {item['status']}  {item['reason'] or ''}".rstrip())
    print(f"Scored: {counts['PASSED'] + counts['FAILED']}  Passed: {counts['PASSED']}  "
          f"Failed: {counts['FAILED']}  Errors: {counts['ERROR']}  Unscored: {counts['UNSCORED']}")
    return counts
