"""List or dispatch the frozen Pi Embodied v0.5 main evaluation from the worker."""

import argparse
import csv
from importlib import metadata
import json
from pathlib import Path
import subprocess
import sys
import sysconfig

import performance

HERE = Path(__file__).resolve().parent
RUNTIME = "f4d8fcb8a047f12bd8f5005a8f33526289a7a4cd"
EFE = "1d2b88129a18da4eae5e9867113d02f7462410b0"
PROFILES = ("astra", "sol", "terra", "gemini")


def stage_and_run(args, trial, released_profile, directory):
    command = [
        sys.executable, "-m", "pi_embodied", "prepare",
        "--efe-root", str(args.efe_root), "--agent-image", str(args.agent_image),
        "--task", trial["task_id"], "--profile", trial["profile"],
        "--trial-kind", "evaluation", "--execution-mode", "repl", "--general-skills", "on",
        "--output", str(directory / "job"),
    ]
    if args.profiles:
        command.extend(["--profiles", str(args.profiles)])
    if args.transparent_egress:
        command.append("--transparent-egress")

    with (directory / "launcher.log").open("w") as log:
        subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, check=True)
        staged = json.loads((directory / "job" / "manifest.json").read_bytes())
        expected = {
            "task": trial["task_id"], "mode": trial["mode"], "seed": int(trial["seed"]),
            "cutoff_seconds": int(trial["cutoff_seconds"]), "task_digest": trial["task_digest"],
            "trial_kind": "evaluation", "execution_mode": "repl", "general_skills": "on",
            "sam3_url": None,
        }
        for field, value in expected.items():
            if staged[field] != value:
                raise ValueError(f"Staged {field} differs from the main evaluation")
        fixed = {"thinking": "medium", "request_timeout_seconds": 600, **released_profile}
        for field, value in fixed.items():
            if field not in {"url", "key_env", "fallbacks"} and staged["model"][field] != value:
                raise ValueError(f"Profile {trial['profile']} changes the released {field}")
        if not args.prepare_only:
            harbor = Path(sysconfig.get_path("scripts")) / "harbor"
            subprocess.run([str(harbor), "run", "--yes", "--config", str(directory / "job" / "job.json")],
                           stdout=log, stderr=subprocess.STDOUT, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list", help="Print the 720 indexed trials as CSV")
    performance.add_suite_args(commands.add_parser("report", help="Backfill six metrics from archived trials"))
    run = commands.add_parser("run", help="Prepare and run trials, serially or one per array worker")
    run.add_argument("--efe-root", type=Path, required=True, help="Pinned EFE checkout")
    run.add_argument("--agent-image", type=Path, required=True, help="Released agent-image.json")
    run.add_argument("--output", type=Path, required=True, help="Shared batch directory")
    run.add_argument("--index", type=int, help="Zero-based index from list (default: all trials)")
    run.add_argument("--attempt", type=int, default=1, help="New attempt number for a single infrastructure rerun")
    run.add_argument("--prepare-only", action="store_true", help="Write jobs under preflight/ and stop before Harbor")
    run.add_argument("--transparent-egress", action="store_true", help="Use the worker's configured transparent egress")
    run.add_argument("--profiles", type=Path, help="Site model routes with the released inference settings")
    args = parser.parse_args()
    if args.command == "report":
        performance.report_main(args, parser)
        return 0

    with (HERE / "tasks.csv").open(newline="") as stream:
        tasks = list(csv.DictReader(stream))
    if len(tasks) != 180 or len({task["task_id"] for task in tasks}) != len(tasks):
        parser.error("Expected 180 distinct task IDs in tasks.csv")
    trials = [{"index": i * len(PROFILES) + j, "profile": profile, **task}
              for i, task in enumerate(tasks) for j, profile in enumerate(PROFILES)]
    if args.command == "list":
        writer = csv.DictWriter(sys.stdout, fieldnames=list(trials[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(trials)
        return 0

    if args.index is not None:
        if not 0 <= args.index < len(trials):
            parser.error(f"--index must be between 0 and {len(trials) - 1}")
        trials = [trials[args.index]]
    if args.attempt < 1 or (args.attempt != 1 and args.index is None):
        parser.error("Use a positive --attempt and select one --index for a rerun")
    image = json.loads(args.agent_image.read_bytes())
    if image.get("source_commit") != RUNTIME:
        parser.error(f"Build the agent image from runtime commit {RUNTIME}")
    revision = subprocess.check_output(["git", "-C", str(args.efe_root), "rev-parse", "HEAD"], text=True).strip()
    if revision != EFE:
        parser.error(f"Use the EFE checkout at {EFE}")
    if not args.prepare_only:
        try:
            version = metadata.version("harbor")
        except metadata.PackageNotFoundError:
            version = "missing"
        if version != "0.23.0":
            parser.error(f"Install harbor==0.23.0 in this Python environment (found {version})")

    profiles = json.loads((HERE.parents[1] / "models.json").read_bytes())
    root = args.output.resolve() / ("preflight" if args.prepare_only else "trials")
    errors = 0
    for trial in trials:
        directory = root / trial["profile"] / trial["task_id"] / f"attempt-{args.attempt}"
        try:
            directory.mkdir(parents=True, exist_ok=False)
        except FileExistsError:
            print(f"Index {trial['index']} already has {directory}. Preserving this attempt.", file=sys.stderr)
            errors += 1
            continue
        print(f"Index {trial['index']} -> {directory}", flush=True)
        try:
            stage_and_run(args, trial, profiles[trial["profile"]], directory)
        except (OSError, KeyError, ValueError, subprocess.CalledProcessError) as exc:
            with (directory / "launcher.log").open("a") as log:
                print(exc, file=log)
            print(f"Index {trial['index']}: {exc}. See {directory}/launcher.log", file=sys.stderr)
            errors += 1
    return int(errors > 0)


if __name__ == "__main__":
    sys.exit(main())
