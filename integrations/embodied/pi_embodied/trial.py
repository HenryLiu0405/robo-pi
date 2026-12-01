"""Run stock Pi RPC and its extensions inside one EFE trial."""

from contextlib import ExitStack
from datetime import datetime
import json
import os
from pathlib import Path
from queue import Empty, Queue
import secrets
import signal
import subprocess
from threading import Thread
import time

from .controller import Controllers
from .external_skills import ExternalSkill, bundle_digest
from .gateway import Relay
from .profiles import configure_pi
from .registry import ToolBundle
from .repl import PythonKernel, repl_handler
from .repl_bridge import CellReceipts
from .repl_methods import REQUIRED, MethodRelease, select_methods, skill_inventory
from .resources import Resources, encode
from .robot import Robot
from .servers import listen, tools_handler
from .snapshot import TRIAL_KINDS, Snapshot
from .tools import Tools
from .wire import Deadline


ROOT = Path(__file__).resolve().parents[3]
DEFAULT_MONITOR = Path("/run/rcb-limits/usage.json")


class ModelRequestFailed(RuntimeError):
    pass


def deadline_for(started_at, cutoff, monitor=DEFAULT_MONITOR):
    end = started_at + cutoff
    if monitor.is_file():
        clock = json.loads(monitor.read_bytes()).get("deadline_utc")
        if clock:
            end = min(end, datetime.fromisoformat(clock.replace("Z", "+00:00")).timestamp())
    return Deadline(end)


def process_environment(source, agent_dir, tools_directory):
    # Only the supervisor reads model keys. Pi, the kernel and the controller share this environment.
    allow = ("HOME", "PATH", "LANG", "LC_ALL", "TMPDIR", "TERM", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE")
    env = {key: os.environ[key] for key in allow if key in os.environ}
    env.update(PI_CODING_AGENT_DIR=str(agent_dir), PYTHONUNBUFFERED="1", PYTHONDONTWRITEBYTECODE="1", NO_COLOR="1")
    env["PYTHONPATH"] = os.pathsep.join((str(tools_directory), str(source / "integrations/embodied")))
    return env


def terminate(process, timeout=2):
    if process.returncode is not None:
        return
    if process.stdin:
        process.stdin.close()
    try:
        process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.terminate()
        try:
            process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=timeout)


def collect_rpc(process, deadline, instruction, events_path):
    pending = Queue()

    def read():
        try:
            for line in process.stdout:
                pending.put(json.loads(line))
        except (ValueError, OSError) as error:
            pending.put(error)
        finally:
            pending.put(None)

    Thread(target=read, daemon=True).start()
    process.stdin.write(encode({"id": "start", "type": "prompt", "message": instruction}) + b"\n")
    process.stdin.flush()
    failure = None
    latest = None
    with events_path.open("ab") as events:
        while True:
            try:
                item = pending.get(timeout=deadline.remaining())
            except Empty as error:
                raise TimeoutError("Trial deadline expired") from error
            if item is None:
                raise RuntimeError("Pi RPC exited before the trial settled. Check pi.stderr.log.")
            if isinstance(item, Exception):
                raise RuntimeError("Invalid Pi RPC stream. Check pi.stderr.log.") from item
            kind = item.get("type")
            if kind == "response" and item.get("id") == "start" and not item.get("success"):
                raise RuntimeError(f"Pi rejected the task prompt: {item.get('error')}")
            if kind == "extension_error":
                raise RuntimeError(f"Pi extension error: {item.get('error')}")
            if kind == "message_end" and item.get("message", {}).get("role") == "assistant":
                message = item["message"]
                failure = (message.get("errorMessage") or message["stopReason"]
                           if message.get("stopReason") in {"error", "aborted"} else None)
                latest = {key: message[key] for key in ("usage", "model", "provider", "stopReason") if key in message}
                events.write(encode({"type": kind, **latest, "error": failure}) + b"\n")
            elif kind in {"tool_execution_start", "tool_execution_end", "agent_settled"}:
                # The native session stores complete messages and images. This index is for trial chronology.
                events.write(encode({key: item[key] for key in
                                    ("type", "toolName", "toolCallId", "isError", "aborted", "outcome") if key in item}) + b"\n")
            if kind == "agent_settled":
                if failure and not item.get("aborted") and latest.get("stopReason") == "error":
                    raise ModelRequestFailed(failure)
                if item.get("aborted") or failure:
                    raise RuntimeError(f"Pi agent failed: {failure or 'aborted'}")
                return latest


def run_trial(settings, profile, *, source=ROOT, node="node", monitor=DEFAULT_MONITOR):
    source = Path(source).resolve()
    trial_kind = settings.get("trial_kind", "evaluation")
    if trial_kind not in TRIAL_KINDS:
        raise ValueError("Expected a regression or evaluation trial")
    manifest = settings.get("manifest", {})
    evaluation = trial_kind == "evaluation"
    general_skills = manifest.get("general_skills", "on") if evaluation else "off"
    execution_mode = "repl" if evaluation else "native"
    if manifest.get("execution_mode", execution_mode) != execution_mode:
        raise ValueError(f"{trial_kind} requires execution_mode={execution_mode}")
    reading = manifest.get("skill_reading", REQUIRED) if evaluation else "off"
    workspace = Path(settings["workspace"]).resolve()
    workspace.mkdir(parents=True, exist_ok=True)
    if "trial_kind" in settings and any(workspace.iterdir()):
        raise ValueError(f"{trial_kind} must start with an empty trial workspace")
    config = Path(settings["output"]).resolve()
    config.mkdir(parents=True, exist_ok=False)
    deadline = deadline_for(settings.get("started_at", time.time()), settings["cutoff_seconds"], monitor)
    resources = Resources(config / "resources", workspace)
    robot = Robot(settings.get("endpoint"), deadline, resources, mode=settings.get("mode"),
                  image_references=execution_mode == "repl")
    agent_dir = config / "pi"
    sessions = config / "sessions"
    env = process_environment(source, agent_dir, Path(settings.get("tools_directory", "/opt/tools")))
    controller = Controllers(robot, workspace, env)
    tool_token, model_token = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
    classification = "controller_regression" if trial_kind == "regression" else "custom_harness"
    result = {"trial_kind": trial_kind, "classification": classification, "trial": settings.get("trial"),
              "task": settings.get("task"), "deadline_utc": deadline.unix_seconds, "general_skills": general_skills,
              "execution_mode": execution_mode, "efe_commit": manifest.get("efe_commit")}
    try:
        tools = Tools(robot, sam3_url=settings.get("sam3_url"), repl=evaluation,
                      official=manifest.get("official_tools", "on"), include=manifest.get("include_tools", ()),
                      exclude=manifest.get("exclude_tools", ()), replace=manifest.get("replace_tools", ()),
                      bundles=[ToolBundle(**item) for item in manifest.get("tool_bundles", ())],
                      bundle_root=settings.get("tool_root"))
        with ExitStack() as stack:
            receipts = CellReceipts() if execution_mode == "repl" else None
            address = stack.enter_context(listen(tools_handler(tools, tool_token, controller, receipts=receipts)))
            env.update(PI_EMBODIED_TOOLS_URL=address, PI_EMBODIED_TOOLS_TOKEN=tool_token, SIM_URL=address + "public")
            if robot.endpoint:
                robot.wait_ready()
                if robot.version is None:
                    raise RuntimeError(f"Unsupported public EFE protocol {robot.spec.get('protocol')!r}")
            stack.callback(controller.close)
            if trial_kind == "regression":
                baseline = settings["snapshot"]
                snapshot = Snapshot.read(baseline["manifest"], baseline["sha256"])
                result["controller_run"] = controller.run_episode({}, snapshot=snapshot)
                result["termination"] = result["controller_run"]["ended_by"]
            else:
                result["tools"] = tools.inventory()
                sessions.mkdir()
                result.update(model=profile["model"], sessions=str(sessions))
                library = source / "integrations/embodied/skills/general"
                external = [ExternalSkill(**item) for item in manifest.get("external_skills", [])]
                if external:
                    for skill in external:
                        if bundle_digest(skill.path(settings.get("skill_root")).parent) != skill.sha256:
                            raise ValueError(f"External skill {skill.name!r} differs from the prepared bundle")
                    result["external_skills"] = manifest["external_skills"]
                explicit = "official_methods" in manifest
                packaged, external = select_methods(library, "off" if explicit else general_skills, external,
                                                    include=manifest.get("official_methods", ()), reading=reading)
                inventory = skill_inventory(packaged, external)
                if "skills" in manifest and inventory != manifest["skills"]:
                    raise ValueError("The image's skill inventory differs from the prepared selection")
                result.update(skill_reading=reading, skills=inventory)
                methods = (MethodRelease(library, robot.spec or {}, external, packaged=packaged,
                                         skill_root=settings.get("skill_root")) if inventory else None)
                env["PI_EMBODIED_NATIVE_TOOLS"] = "1"
                env["PI_EMBODIED_SIM_ORIGIN"] = settings.get("endpoint") or ""
                env["PI_EMBODIED_READY_TOOLS"] = ", ".join(sorted(tools.available()))
                if methods is not None:
                    env["PI_EMBODIED_METHOD_INDEX"] = json.dumps(methods.index, ensure_ascii=False)
                    env["PI_EMBODIED_SKILL_READING"] = reading
                    if reading == REQUIRED:
                        robot.methods = methods
                relay = Relay(profile, deadline, config, methods=methods)
                gateway = stack.enter_context(listen(relay.handler(model_token)))
                configure_pi(profile, agent_dir, gateway, model_token)
                command = [
                    node, "--import", str(source / "packages/coding-agent/src/experimental/source-resolver.ts"),
                    str(source / "packages/coding-agent/src/cli.ts"), "--offline", "--mode", "rpc",
                    "--provider", "embodied", "--model", profile["model"], "--thinking", profile["thinking"],
                    "--session-dir", str(sessions), "--extension", str(source / "integrations/embodied/extension.ts"),
                ]
                kernel = PythonKernel(workspace, env, deadline, resources, max_images=profile["max_images"],
                                      receipts=receipts, methods=methods)
                stack.callback(kernel.close)
                env["PI_EMBODIED_REPL_URL"] = stack.enter_context(listen(repl_handler(kernel, tool_token)))
                command.extend(("--tools", "python", "--no-skills"))
                stderr = stack.enter_context((config / "pi.stderr.log").open("wb"))
                process = subprocess.Popen(command, cwd=workspace, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                           stderr=stderr, start_new_session=True)
                try:
                    result["assistant"] = collect_rpc(process, deadline, settings["instruction"], config / "rpc-events.jsonl")
                    if not relay.log.exists():
                        raise RuntimeError("Pi settled without sending a model request")
                    result["termination"] = "agent_settled"
                finally:
                    controller.close()
                    terminate(process)
                    process.stdout.close()
    except TimeoutError:
        result["termination"] = "episode_timeout"
    except ModelRequestFailed as error:
        result.update(termination="model_request_failed", error=str(error))
        raise
    except BaseException as error:
        result.update(termination="integration_error", error=str(error))
        raise
    finally:
        if "tools" in result:
            # A captured camera pair can make another tool available during the trial.
            by_name = {item["name"]: item for item in [*result["tools"], *tools.inventory()]}
            result["tools"] = [by_name[name] for name in sorted(by_name)]
        status, origin, observed_at = robot.status_snapshot()
        if result.get("termination") == "agent_settled" and (
            status.get("gave_up") or (status.get("done") and not status.get("resets_left"))
        ):
            result["termination"] = status.get("reason") or "environment_done"
        result.update(public_status=status, public_status_source=origin, public_status_at=observed_at,
                      observations=len(robot.observations))
        (config / "harness-result.json").write_bytes(encode(result))
    return result
