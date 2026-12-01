"""Optional, trial-owned EFE controllers and episode records."""

from io import BytesIO
import json
from math import isfinite
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
from threading import Lock, Thread
import time
from urllib.request import Request, urlopen
from uuid import uuid4

from PIL import Image

from .actions import supports_recorded_control
from .repl_methods import FIRST_ACTION, MethodRequired
from .resources import clean, encode, sha
from .wire import unpack


def present_text(value):
    return isinstance(value, str) and bool(value.strip())


def finite_number(value):
    try:
        return type(value) in (int, float) and isfinite(value)
    except OverflowError:
        return False


def read_object(data):
    try:
        value = json.loads(data)
    except (ValueError, RecursionError):
        return None
    return value if isinstance(value, dict) else None


def saved_output(directory, name):
    path = directory / name
    try:
        if path.is_file() and path.resolve().is_relative_to(directory.resolve()):
            return path
    except (OSError, RuntimeError):
        pass
    return None


def normalize_progress(value):
    if not isinstance(value, dict):
        return None
    progress = {key: value[key] for key in ("stage", "target_stage") if present_text(value.get(key))}
    if finite_number(value.get("forward_m")) and present_text(value.get("source")):
        progress.update(forward_m=value["forward_m"], source=value["source"])
        progress.update({key: value[key] for key in ("start_step", "end_step") if type(value.get(key)) is int})
        progress.update({key: value[key] for key in ("window", "evidence") if present_text(value.get(key))})

    stages = value.get("stages")
    if isinstance(stages, dict):
        reached = {}
        for name, entry in stages.items():
            if (present_text(name) and isinstance(entry, dict) and type(entry.get("reached")) is bool
                    and present_text(entry.get("source"))):
                reached[name] = {"reached": entry["reached"], "source": entry["source"]}
                if type(entry.get("step")) is int:
                    reached[name]["step"] = entry["step"]
        if reached:
            progress["stages"] = reached

    metrics = value.get("metrics")
    if isinstance(metrics, dict):
        measured = {}
        for name, entry in metrics.items():
            if (not present_text(name) or not isinstance(entry, dict) or not finite_number(entry.get("value"))
                    or not all(present_text(entry.get(key)) for key in ("unit", "source"))):
                continue
            item = {key: entry[key] for key in ("value", "unit", "source")}
            item.update({key: entry[key] for key in ("stage", "window", "evidence") if present_text(entry.get(key))})
            item.update({key: entry[key] for key in ("start_step", "end_step") if type(entry.get(key)) is int})
            measured[name] = item
        if measured:
            progress["metrics"] = measured
    return progress or None


def progress_metrics(progress):
    metrics = dict(progress.get("metrics", {}))
    if "forward_m" in progress and "forward_m" not in metrics:
        fields = ("source", "window", "evidence", "start_step", "end_step")
        metrics["forward_m"] = {
            "value": progress["forward_m"], "unit": "m",
            **{key: progress[key] for key in fields if key in progress},
        }
    return metrics


def metric_basis(metric):
    window = metric.get("window") or (metric.get("start_step"), metric.get("end_step"))
    return metric["unit"], metric["source"], metric.get("stage"), window


def compare_metrics(old, new):
    comparisons = {}
    for name in sorted(old.keys() | new.keys()):
        left, right = old.get(name), new.get(name)
        result = {"before": left, "after": right}
        if left is None or right is None:
            result.update(status="unknown", reason="missing_measurement")
        elif metric_basis(left) != metric_basis(right):
            result.update(status="unknown", reason="different_basis")
        elif left["value"] is None or right["value"] is None:
            result.update(status="unknown", reason="unavailable_measurement")
        else:
            delta = right["value"] - left["value"]
            if finite_number(delta):
                result.update(status="compared", delta=delta)
            else:
                result.update(status="unknown", reason="nonfinite_delta")
        comparisons[name] = result
    return comparisons


def supports_visual_measurements(spec):
    cameras = spec.get("cameras") or {}
    return supports_recorded_control(spec) and any(
        isinstance(camera, dict) and camera.get("rgb") is True for camera in cameras.values()
    )


def visual_measurements(directory):
    if path := saved_output(directory, "measurements.jsonl"):
        return [entry for line in path.read_bytes().splitlines() for entry in json.loads(line)]
    return []


def visual_key(entry):
    return entry["object"], entry["metric"], entry["stage"]


def stage_status(progress, target):
    evidence = progress.get("stages", {}).get(target)
    if evidence is None:
        return {"status": "unknown"}
    return {"status": "reached" if evidence["reached"] else "not_reached",
            **{key: evidence[key] for key in ("source", "step") if key in evidence}}


def file_change(before, after):
    if before is not None and (not isinstance(before, dict) or not present_text(before.get("sha256"))):
        return "unknown"
    if before is None:
        return "unchanged" if after is None else "added"
    if after is None:
        return "removed"
    return "unchanged" if before["sha256"] == after["sha256"] else "changed"


def comparison_availability(run, params, progress):
    if run is None:
        return dict.fromkeys(("parameters", "progress", "visual"), "missing_run_record")
    parameters = "missing_parameter_snapshot" if params is None else (
        "available" if run["files"].get("params") else "no_parameters_declared"
    )
    return {"parameters": parameters, "progress": "available" if progress_metrics(progress) else "missing_measurement",
            "visual": "available" if run.get("measurements") else "missing_measurement"}


def compare_runs(reference, previous, current, old_params, new_params, *, evidence=False):
    before = normalize_progress(previous.get("progress")) or {} if previous else {}
    after = normalize_progress(current.get("progress")) or {}
    availability = {"evidence_availability": {"previous": comparison_availability(previous, old_params, before),
                                              "current": comparison_availability(current, new_params, after)}} if evidence else {}
    if previous is None:
        return {"compare_to": reference, "status": "unknown", "reason": "missing_run_record", **availability}
    target = after.get("target_stage") or before.get("target_stage")
    old_files, new_files = previous["files"], current["files"]
    old_inputs = old_files.get("inputs", {})
    new_inputs = new_files.get("inputs", {})
    files = {key: file_change(old_files.get(key), new_files.get(key)) for key in ("script", "params")}
    files["inputs"] = "unknown"
    if isinstance(old_inputs, dict):
        files["inputs"] = {name: file_change(old_inputs.get(name), new_inputs.get(name))
                           for name in sorted(old_inputs.keys() | new_inputs.keys())}
    changes = "unknown"
    if old_params is not None and new_params is not None:
        changes = {}
        for name in sorted(old_params.keys() | new_params.keys()):
            if name in old_params and name in new_params and encode(old_params[name]) == encode(new_params[name]):
                continue
            changes[name] = {key: value[name] for key, value in (("before", old_params), ("after", new_params))
                             if name in value}
    comparison = {
        "compare_to": reference, "status": "compared", "files": files, "parameter_changes": changes,
        "target_stage": {"name": target, "before": stage_status(before, target), "after": stage_status(after, target)},
        "metrics": compare_metrics(progress_metrics(before), progress_metrics(after)) or "unknown", **availability,
    }
    old_visual = {visual_key(entry): entry for entry in previous.get("measurements", [])}
    new_visual = {visual_key(entry): entry for entry in current.get("measurements", [])}
    if old_visual or new_visual:
        comparison["measurements"] = [
            {"object": obj, "metric": metric, "stage": stage, **entry}
            for (obj, metric, stage), entry in compare_metrics(old_visual, new_visual).items()
        ]
    return comparison


def save_native_trace(directory, entries):
    path = directory / "native_trace.jsonl"
    with path.open("xb") as stream:
        for body, receipt in entries:
            event = {key: receipt[key] for key in
                     ("request_id", "at", "operation", "status", "http_status", "observation", "feedback")
                     if key in receipt}
            if body is not None:
                try:
                    meta, parts = unpack(body)
                    event["submitted"] = {"options": meta, "rows": clean(parts["actions"][1])}
                except (ValueError, KeyError, TypeError, OverflowError):
                    event["submitted"] = None
            stream.write(encode(event) + b"\n")
    return str(path)


class Controllers:
    def __init__(self, robot, workspace, env):
        self.robot, self.workspace, self.env = robot, workspace, env
        self.lock = Lock()
        self.jobs = {}

    @staticmethod
    def kill_group(process, sig):
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            pass

    def watch(self, ident, process):
        process.wait()
        # A controller that detaches children must still release the whole group.
        self.kill_group(process, signal.SIGKILL)
        with self.lock:
            if self.robot.controller == ident:
                self.robot.change_controller(None)

    def start(self, argv, *, episode=None):
        if episode is None and not self.robot.realtime:
            raise ValueError("Background controllers are available for realtime EFE trials")
        self.robot.deadline.remaining()
        if not isinstance(argv, list) or not argv or not all(isinstance(arg, str) for arg in argv):
            raise ValueError("Provide an executable and its arguments")
        with self.lock:
            if self.robot.controller is not None:
                raise ValueError("Stop the active controller before starting another")
            ident = episode["id"] if episode else uuid4().hex
            log = self.workspace / f"controller-{ident}.log"
            self.robot.change_controller(ident, trace=episode["trace"] if episode else None)
            try:
                env = {**self.env, "SIM_URL": self.env["SIM_URL"] + f"/controller/{ident}"}
                baseline = None
                if episode:
                    baseline = self.robot.status_snapshot()
                    env.update(episode["env"])
                with log.open("xb") as stream:
                    snapshot = episode and episode.get("snapshot")
                    launch = {}
                    if snapshot:
                        contents = snapshot.verified_contents()
                        launch = {"snapshot_sha256": snapshot.digest, "argv": argv,
                                  "files": {name: sha(data) for name, data in contents.items()}}
                    process = subprocess.Popen(argv, cwd=self.workspace, env=env, stdin=subprocess.DEVNULL,
                                               stdout=stream, stderr=subprocess.STDOUT, start_new_session=True)
            except BaseException:
                self.robot.change_controller(None)
                raise
            self.jobs[ident] = process, log
            if not episode:
                Thread(target=self.watch, args=(ident, process), daemon=True).start()
        handle = {"controller": ident, "log": str(log), "pid": process.pid}
        if launch:
            handle["launch"] = {**launch, "pid": process.pid, "started_at": time.time()}
        return handle, process, baseline

    def command(self, command, arguments):
        if not isinstance(arguments, dict):
            raise ValueError("Controller arguments must be an object")
        if command in {"start", "run_episode"} and self.robot.methods is not None and not self.robot.methods.delivered:
            raise MethodRequired(FIRST_ACTION)
        if command == "start":
            return self.start(arguments["argv"])[0]
        if command == "run_episode":
            return self.run_episode(arguments)
        if command == "record_measurements":
            return self.record_measurements(arguments)
        if command == "compare_runs":
            return self.compare_saved_runs(arguments["run_id"], arguments["compare_to"],
                                           evidence=arguments.get("comparison_evidence") is True)
        if command == "stop":
            return self.stop(arguments.get("id"))
        if command == "status":
            with self.lock:
                return {"active": self.robot.controller, "controllers": [
                    {"controller": ident, "exit_code": process.poll(), "log": str(log)}
                    for ident, (process, log) in self.jobs.items()
                ]}
        raise ValueError("Unknown controller command")

    def run_episode(self, arguments, *, snapshot=None):
        if self.robot.version is None or not supports_recorded_control(self.robot.spec):
            raise ValueError("Recorded controllers require a declared joint_position layout and proprioception")
        self.robot.deadline.remaining()
        if snapshot:
            root = snapshot.manifest.parent
            script = root / snapshot.script
            sources = {"script": script}
            if snapshot.params:
                sources["params"] = root / snapshot.params
            extra = [root / name for name in snapshot.inputs]
            contents = snapshot.verified_contents()
        else:
            script = self.robot.resources.path(arguments["script"])
            sources = {"script": script}
            if arguments.get("params"):
                sources["params"] = self.robot.resources.path(arguments["params"])
            inputs = arguments.get("inputs", [])
            if not isinstance(inputs, list):
                raise ValueError("Controller inputs must be a list of trial files")
            extra = [self.robot.resources.path(path) for path in inputs]
            paths = [*sources.values(), *extra]
            if len({path.name for path in paths}) != len(paths):
                raise ValueError("Use distinct filenames for the script, parameters and extra inputs")
            contents = {path.name: path.read_bytes() for path in paths}
        reference = arguments.get("compare_to")
        previous, old_params, new_params = None, None, None
        if reference is not None:
            previous, old_params = self.read_comparison_base(reference)
            new_params = clean(read_object(contents[sources["params"].name])) if "params" in sources else {}
        ident = uuid4().hex
        directory = self.workspace / "controller-runs" / ident
        input_directory = directory / "inputs"
        input_directory.mkdir(parents=True)
        saved = {}
        for name, data in contents.items():
            frozen = input_directory / name
            frozen.write_bytes(data)
            saved[name] = {"path": str(frozen), "sha256": sha(data)}

        files = {kind: saved[path.name] for kind, path in sources.items()}
        env = {"PI_EMBODIED_RUN_DIR": str(directory), "PI_EMBODIED_RUN_ID": ident,
               "PYTHONPATH": os.pathsep.join(filter(None, (self.env.get("PYTHONPATH"), str(script.parent))))}
        if "params" in files:
            env["PI_EMBODIED_PARAMS"] = str(sources["params"]) if snapshot else files["params"]["path"]
        if extra:
            files["inputs"] = {path.name: saved[path.name] for path in extra}
            env["PI_EMBODIED_INPUTS"] = str(script.parent if snapshot else input_directory)
        manifest = directory / "run.json"
        (directory / "spec.json").write_bytes(encode(self.robot.spec))
        record = {"controller": ident, "run_id": ident, "files": files, "record": str(manifest),
                  "mode": "realtime" if self.robot.realtime else "standard"}
        manifest.write_bytes(encode(record))
        trace = []
        started = time.monotonic()
        try:
            handle, process, baseline = self.start(
                [sys.executable, str(script) if snapshot else files["script"]["path"]],
                episode={"id": ident, "env": env, "trace": trace, "snapshot": snapshot},
            )
        except (OSError, ValueError, TimeoutError) as error:
            manifest.write_bytes(encode({**record, "ended_by": "not_started", "error": str(error)}))
            raise
        baseline, baseline_source, baseline_at = baseline
        record.update(handle, initial_status=baseline, initial_status_source=baseline_source,
                      initial_status_at=baseline_at)
        last_status = ({}, "unavailable", None)
        ended_by = "process_exit"
        try:
            self.write_run(manifest, record)
            while self.robot.controller == ident:
                sample = self.robot.status_snapshot(refresh=False)
                if (self.robot.realtime or snapshot) and (sample[2] is None or time.time() - sample[2] >= 0.25):
                    # Preserve terminal detection on an idle Realtime clock. Active feedback already carries status.
                    sample = self.robot.status_snapshot()
                if sample[2] is not None and (baseline_at is None or sample[2] >= baseline_at):
                    last_status = sample
                state = last_status[0]
                same_episode = baseline.get("episode") == state.get("episode")
                if state.get("done") and (not baseline.get("done") or not same_episode):
                    ended_by = "episode_end"
                    # Give the child a brief chance to flush measurements from the final feedback.
                    try:
                        process.wait(timeout=0.2)
                    except subprocess.TimeoutExpired:
                        pass
                    break
                try:
                    process.wait(timeout=self.robot.deadline.remaining(0.2))
                    break
                except subprocess.TimeoutExpired:
                    continue
        except TimeoutError:
            ended_by = "deadline"
        finally:
            finished = time.monotonic()
            handle = self.stop(ident, capture_status=True)
            state, source, observed_at = handle.pop("status_snapshot", last_status)
            record.update(handle, ended_by=ended_by, wall_seconds=round(finished - started, 3))
            same_episode = baseline.get("episode") == state.get("episode")
            resets_left = state.get("resets_left")
            step = state.get("control_steps", state.get("step"))
            initial_step = baseline.get("control_steps", baseline.get("step"))
            steps = step if type(step) is int else None
            if same_episode:
                if steps is None or type(initial_step) is not int or baseline.get("done"):
                    steps = None
                else:
                    steps = max(0, steps - initial_step)
            spec = self.robot.spec or {}
            dt = spec.get("control_dt") or (spec.get("timing") or {}).get("control_dt")
            survival = None
            if type(steps) is int and type(dt) in (int, float) and isfinite(dt) and dt > 0:
                survival = round(steps * dt, 6)
            record.update(final_status=state, final_status_source=source, final_status_at=observed_at,
                          executed_steps=steps, survival_seconds=survival,
                          resets_left=resets_left if type(resets_left) is int else None,
                          progress=self.read_progress(directory))
            feedback = saved_output(directory, "feedback.jsonl")
            if feedback:
                record["feedback_trace"] = str(feedback)
            if trace:
                record["native_trace"] = save_native_trace(directory, trace)
            replay = {}
            for name in ("observations.jsonl", "initial_state.json", "spec.json"):
                if path := saved_output(directory, name):
                    replay[path.stem] = str(path)
            if "observations" in replay:
                record["replay"] = replay
            with self.robot.resources.lock:
                if measurements := visual_measurements(directory):
                    record["measurements"] = measurements
                if reference is not None:
                    record["comparison"] = compare_runs(reference, previous, record, old_params, new_params,
                                                        evidence=arguments.get("comparison_evidence") is True)
                self.write_run(manifest, record)
        return record

    @staticmethod
    def write_run(manifest, record):
        staged = manifest.with_suffix(".tmp")
        staged.write_bytes(encode(record))
        staged.replace(manifest)

    @staticmethod
    def read_progress(directory):
        try:
            if path := saved_output(directory, "progress.json"):
                with path.open("rb") as stream:
                    return normalize_progress(read_object(stream.read(64 * 1024 + 1)))
        except (OSError, RuntimeError):
            pass
        return None

    def read_comparison_base(self, reference):
        try:
            if isinstance(reference, str) and re.fullmatch(r"[0-9a-f]{32}", reference):
                reference = f"controller-runs/{reference}/run.json"
            path = self.robot.resources.path(reference)
            previous = read_object(path.read_bytes()) if path.name == "run.json" else None
        except (OSError, ValueError, RuntimeError):
            return None, None
        if previous is None or not isinstance(previous.get("files"), dict):
            return None, None
        with self.robot.resources.lock:
            if measurements := visual_measurements(path.parent):
                previous["measurements"] = measurements
        params = previous["files"].get("params")
        if params is None:
            return previous, {}
        if isinstance(params, dict) and present_text(params.get("path")):
            name = Path(params["path"]).name
            try:
                if snapshot := saved_output(path.parent, f"inputs/{name}"):
                    data = snapshot.read_bytes()
                    if sha(data) == params.get("sha256"):
                        return previous, clean(read_object(data))
            except OSError:
                pass
        return previous, None

    def record_measurements(self, arguments):
        if self.robot.version is None or not supports_visual_measurements(self.robot.spec):
            raise ValueError("Visual measurements require recorded control and a declared RGB camera")
        resources = self.robot.resources
        run_id = arguments["run_id"]
        entries = arguments["measurements"]
        if not isinstance(run_id, str) or not re.fullmatch(r"[0-9a-f]{32}", run_id):
            raise ValueError("Use the run_id returned by run_episode")
        directory = self.workspace / "controller-runs" / run_id
        record, _ = self.read_comparison_base(run_id)
        if not record or directory.is_symlink() or not directory.resolve().is_relative_to(self.workspace):
            raise ValueError("Unknown recorded episode")
        if not isinstance(entries, list) or not entries:
            raise ValueError("Provide a nonempty list of visual measurements")
        required = ("object", "metric", "unit", "source", "stage")
        prepared = []
        for entry in entries:
            if (not isinstance(entry, dict) or not all(present_text(entry.get(key)) for key in required)
                    or "value" not in entry or (entry["value"] is not None and not finite_number(entry["value"]))):
                raise ValueError("A measurement needs object, metric, unit, source, stage and a finite or null value")
            image = entry["image"]
            raw = resources.path(image).read_bytes()
            with Image.open(BytesIO(raw)) as frame:
                if frame.format not in {"PNG", "JPEG"}:
                    raise ValueError("Use a PNG or JPEG image as measurement evidence")
                codec = frame.format.lower()
                frame.verify()
            provenance = resources.describe(image)
            fields = {key: entry[key].strip() for key in required}
            fields.update(value=entry["value"])
            if present_text(entry.get("window")):
                fields["window"] = entry["window"].strip()
            meta = {key: provenance[key] for key in ("observation", "camera") if key in provenance}
            prepared.append((fields, raw, codec, meta))

        with resources.lock:
            measured = [
                {**fields, "image": resources.save(raw, "measurement-image", codec=codec, run_id=run_id, **meta)}
                for fields, raw, codec, meta in prepared
            ]
            resources.append(directory / "measurements.jsonl", measured)
            result = {"run_id": run_id, "measurements": measured}
            if reference := arguments.get("compare_to"):
                result["comparison"] = self.compare_saved_runs(run_id, reference,
                                                               evidence=arguments.get("comparison_evidence") is True)
        return result

    def compare_saved_runs(self, run_id, reference, *, evidence=False):
        with self.robot.resources.lock:
            previous, old_params = self.read_comparison_base(reference)
            current, new_params = self.read_comparison_base(run_id)
            if current is None:
                raise ValueError("Unknown recorded episode")
            return compare_runs(reference, previous, current, old_params, new_params, evidence=evidence)

    def stop(self, ident=None, *, capture_status=False):
        with self.lock:
            ident = ident or self.robot.controller
            if ident is None:
                return {"active": None}
            process, log = self.jobs[ident]
        self.kill_group(process, signal.SIGTERM)
        try:
            process.wait(timeout=1)
        except subprocess.TimeoutExpired:
            self.kill_group(process, signal.SIGKILL)
            process.wait(timeout=2)
        self.kill_group(process, signal.SIGKILL)
        result = {"controller": ident, "exit_code": process.returncode, "log": str(log)}
        with self.lock, self.robot.actions_lock:
            if self.robot.controller == ident:
                if capture_status:
                    result["status_snapshot"] = self.robot.status_snapshot()
                self.robot.change_controller(None)
        return result

    def close(self):
        self.stop()


def request(command, arguments):
    address = os.environ.get("PI_EMBODIED_TOOLS_URL")
    token = os.environ.get("PI_EMBODIED_TOOLS_TOKEN")
    if not address or not token:
        raise ValueError("Run this command inside a Pi Embodied trial")
    outgoing = Request(address + "controller/" + command, data=encode(arguments),
                       headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    with urlopen(outgoing, timeout=10) as reply:
        return reply.read().decode()
