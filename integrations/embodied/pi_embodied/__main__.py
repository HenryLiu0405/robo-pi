import argparse
from functools import partial
import json
import os
from pathlib import Path
import subprocess
import sysconfig
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
import time

from .controller import request as controller_request
from .doctor import main as doctor
from .efe import image_context, prepare
from .grounding import Sam3
from .inventory import main as inventory
from .local import local
from .profiles import load_profile
from .repl_methods import READING_MODES, REQUIRED
from .report import add_commands, report
from .results import batch_result
from .snapshot import TRIAL_KINDS
from .trial import ROOT, run_trial
from .wire import Deadline


def main():
    parser = argparse.ArgumentParser(description="Run native Pi with robot tools in an EFE trial")
    commands = parser.add_subparsers(dest="command", required=True)
    image = commands.add_parser("image-context", help="Freeze an agent image build context")
    image.add_argument("--source", type=Path, default=ROOT)
    image.add_argument("--output", type=Path, required=True)
    image.add_argument("--tag", required=True)

    stage = argparse.ArgumentParser(add_help=False)
    stage.add_argument("--efe-root", type=Path, required=True)
    stage.add_argument("--output", type=Path, required=True)
    stage.add_argument("--agent-image", type=Path, required=True, help="agent-image.json from image-context")
    stage.add_argument("--profiles", type=Path, default=ROOT / "integrations/embodied/models.json")
    stage.add_argument("--profile")
    stage.add_argument("--trial-kind", choices=TRIAL_KINDS, default="evaluation")
    stage.add_argument("--execution-mode", choices=("repl", "native"),
                       help="Evaluation uses repl. Frozen controller regression uses native.")
    stage.add_argument("--snapshot", type=Path, help="Manifest of the frozen controller files for regression")
    stage.add_argument("--general-skills", choices=("on", "off"), default="on",
                       help="Register the packaged general skills in Pi evaluation")
    stage.add_argument("--skill", dest="skill_dirs", action="append", type=Path, default=[], metavar="DIRECTORY",
                       help="Include a SKILL.md directory and its supporting files (repeatable)")
    stage.add_argument("--skill-reading", choices=READING_MODES, default=REQUIRED)
    stage.add_argument("--include-skill", action="append", default=[], metavar="GROUP_OR_METHOD",
                       help="Add an official group or individual method")
    stage.add_argument("--exclude-skill", action="append", default=[], metavar="GROUP_OR_METHOD",
                       help="Remove a group or named skill from the selection")
    stage.add_argument("--replace-skill", action="append", type=Path, default=[], metavar="DIRECTORY",
                       help="Replace a selected skill with a same-name bundle")
    stage.add_argument("--tool", dest="tool_dirs", action="append", type=Path, default=[], metavar="DIRECTORY",
                       help="Load a Python bundle containing tools.py (repeatable)")
    stage.add_argument("--official-tools", choices=("on", "off"), default="on")
    stage.add_argument("--include-tool", action="append", default=[], metavar="NAME", help="Add an official tool")
    stage.add_argument("--exclude-tool", action="append", default=[], metavar="NAME", help="Remove a selected tool")
    stage.add_argument("--replace-tool", action="append", default=[], metavar="NAME",
                       help="Allow a bundle to replace this selected tool")
    stage.add_argument("--tool-host", action="append", default=[], metavar="HOST",
                       help="Allow the trial to reach a plugin's inference service")
    stage.add_argument("--environment", choices=["docker", "podman"], default="podman")
    stage.add_argument("--sam3-root", type=Path)
    stage.add_argument("--sam3-url")
    stage.add_argument("--transparent-egress", action="store_true")

    single = commands.add_parser("prepare", parents=[stage], help="Stage one EFE task as a Harbor job")
    single.add_argument("--task", required=True)
    batch = commands.add_parser("batch", parents=[stage], help="Stage and run a sequence of EFE tasks")
    batch.add_argument("--task", action="append", required=True, help="Exact task ID (repeatable)")
    batch.add_argument("--prepare-only", action="store_true", help="Write each job without launching Harbor")

    recorded = commands.add_parser("local", help="Run a Python REPL cell on a recorded observation")
    recorded.add_argument("--tool", type=Path, action="append", default=[], metavar="DIRECTORY")
    recorded.add_argument("--observation", type=Path, required=True, help="Recording to mount as observation.json")
    recorded.add_argument("--code", required=True)
    recorded.add_argument("--output", type=Path, help="Keep the workspace, inventory and traces in a new directory")

    run = commands.add_parser("run", help="Run one native Pi session against its trial environment")
    run.add_argument("--source", type=Path, default=ROOT)
    run.add_argument("--settings", type=Path, required=True, help="Private trial settings produced by the Harbor agent")
    run.add_argument("--node", default="node")

    control = commands.add_parser("controller", help="Manage a realtime controller from the trial workspace")
    control.add_argument("action", choices=["start", "status", "stop"])
    control.add_argument("arguments", nargs=argparse.REMAINDER)

    sam = commands.add_parser("check-sam3", help="Wait for a configured SAM3 sidecar during Harbor setup")
    sam.add_argument("url")
    sam.add_argument("--seconds", type=float, default=300)

    check = commands.add_parser("doctor", help="Check what this machine can run and how to fix what is missing")
    check.add_argument("--task", help="Check this task’s declared protocol in EFE_ROOT")
    check.add_argument("--profiles", type=Path, default=ROOT / "integrations/embodied/models.json")
    check.add_argument("--json", action="store_true", help="Print the report as JSON for the Robo-Pi TUI")

    listing = commands.add_parser("inventory", help="List the Skills, Tools and model profiles a run can select")
    listing.add_argument("--json", action="store_true", help="Print the inventory as JSON for the Robo-Pi TUI")
    listing.add_argument("--profiles", type=Path, default=ROOT / "integrations/embodied/models.json")
    listing.add_argument("--general-skills", choices=("on", "off"), default="on")
    listing.add_argument("--skill", dest="skill_dirs", action="append", type=Path, default=[], metavar="DIRECTORY",
                         help="Also list a SKILL.md directory (repeatable)")
    listing.add_argument("--skill-reading", choices=READING_MODES, default=REQUIRED)
    listing.add_argument("--include-skill", action="append", default=[], metavar="GROUP_OR_METHOD")
    listing.add_argument("--exclude-skill", action="append", default=[], metavar="GROUP_OR_METHOD")
    listing.add_argument("--tool", dest="tool_dirs", action="append", type=Path, default=[], metavar="DIRECTORY",
                         help="Also list a Tool bundle containing tools.py (repeatable)")
    listing.add_argument("--official-tools", choices=("on", "off"), default="on")
    listing.add_argument("--include-tool", action="append", default=[], metavar="NAME")
    listing.add_argument("--exclude-tool", action="append", default=[], metavar="NAME")
    add_commands(commands)
    args = parser.parse_args()
    if args.command in ("analyze", "compare"):
        return report(args)
    if args.command == "image-context":
        print(json.dumps(image_context(args.output, args.tag, args.source)))
    elif args.command in ("prepare", "batch"):
        profile = load_profile(args.profiles, args.profile) if args.trial_kind == "evaluation" and args.profile else None
        image_manifest = json.loads(args.agent_image.read_bytes())
        tasks = args.task if args.command == "batch" else [args.task]
        if len(tasks) != len(set(tasks)):
            parser.error("Specify distinct task IDs in a batch")
        stage_job = partial(
            prepare, args.efe_root, image_manifest=image_manifest, profile=profile, environment=args.environment,
            sam3_root=args.sam3_root, sam3_url=args.sam3_url, transparent_egress=args.transparent_egress,
            trial_kind=args.trial_kind, snapshot_manifest=args.snapshot, general_skills=args.general_skills,
            execution_mode=args.execution_mode, skill_dirs=args.skill_dirs, skill_reading=args.skill_reading,
            include_skills=args.include_skill, exclude_skills=args.exclude_skill, replace_skills=args.replace_skill,
            tool_dirs=args.tool_dirs, official_tools=args.official_tools, include_tools=args.include_tool,
            exclude_tools=args.exclude_tool, replace_tools=args.replace_tool, tool_hosts=args.tool_host,
        )
        if args.command == "prepare":
            jobs = [stage_job(args.task, args.output)]
        else:
            output = args.output.resolve()
            if output.exists():
                raise FileExistsError(f"Choose a fresh batch directory: {output}")
            output.parent.mkdir(parents=True, exist_ok=True)
            with TemporaryDirectory(dir=output.parent) as tmp:
                incoming = Path(tmp) / "batch"
                for task in tasks:
                    stage_job(task, incoming / task, publish_to=output / task)
                incoming.rename(output)
            jobs = [output / task / "job.json" for task in tasks]
        for job in jobs:
            print(job, flush=True)
        if args.command == "batch" and not args.prepare_only:
            harbor = Path(sysconfig.get_path("scripts")) / "harbor"
            for job in jobs:
                subprocess.run([str(harbor), "run", "--yes", "--config", str(job)], check=True)
            if batch_result(jobs)["ERROR"]:
                raise SystemExit(1)
    elif args.command == "local":
        raise SystemExit(local(args))
    elif args.command == "run":
        settings = json.loads(args.settings.read_bytes())
        settings.setdefault("endpoint", os.environ.get("SIM_URL", "http://127.0.0.1:8000"))
        print(json.dumps(run_trial(settings, settings["profile"], source=args.source, node=args.node)))
    elif args.command == "doctor":
        raise SystemExit(doctor(args.json, args.profiles, args.task))
    elif args.command == "inventory":
        raise SystemExit(inventory(args))
    elif args.command == "controller":
        arguments = args.arguments[1:] if args.arguments[:1] == ["--"] else args.arguments
        body = {"argv": arguments} if args.action == "start" else {"id": arguments[0]} if arguments else {}
        try:
            print(controller_request(args.action, body))
        except HTTPError as error:
            parser.exit(1, error.read().decode(errors="replace") + "\n")
    else:
        deadline = Deadline(time.time() + args.seconds)
        client = Sam3(args.url, deadline)
        while True:
            try:
                print(json.dumps(client.health()))
                break
            except (ValueError, OSError):
                time.sleep(deadline.remaining(1))


if __name__ == "__main__":
    main()
