"""Host one persistent Python worker for the lifetime of an evaluation trial."""

from collections import deque
from contextlib import nullcontext
import json
import math
import mmap
from multiprocessing.connection import Connection
import os
from queue import Empty, Full, Queue
import signal
import socket
import subprocess
import sys
from threading import Lock, Thread
import time
from urllib.parse import urlsplit

from PIL import Image

from .resources import clean, encode
from .servers import Handler


MAX_CODE_BYTES = 128 * 1024
MAX_IMAGE_BYTES = 4 * 1024 * 1024
MAX_CELL_IMAGE_BYTES = 16 * 1024 * 1024
MAX_IMAGE_PIXELS = 4096 * 4096
MAX_PACKET_BYTES = 24 * 1024 * 1024
MODEL_ACTIONS = 6
MODEL_OMITTED_IMAGE_REFS = 6
MAX_ACTION_FEEDBACK = 64
BOOT = (
    "import os,sys; "
    "sys.path[:0]=list(filter(None,os.environ.get('PYTHONPATH','').split(os.pathsep))); "
    "from pi_embodied.repl_worker import serve; serve(int(sys.argv[1]), sys.argv[2])"
)


def send(connection, value):
    packet = encode(value)
    if len(packet) > MAX_PACKET_BYTES:
        raise ValueError("Python worker message exceeded its size limit")
    connection.send_bytes(packet)


def receive(connection):
    return json.loads(connection.recv_bytes(MAX_PACKET_BYTES))


def failed(status, message, *, state_preserved=True):
    return {"value": {"status": status, "stdout": "", "stderr": "", "result": None, "error": message,
                      "images_omitted": 0, "action_feedback": [], "state_preserved": state_preserved},
            "images": [], "isError": True, "modelText": f"Python {status}\n\n{message}"}


class PythonKernel:
    def __init__(self, workspace, public_env, deadline, resources, *, max_images, receipts=None, methods=None):
        if type(max_images) is not int or max_images < 0:
            raise ValueError("Python image limit must be a nonnegative integer")
        self.workspace = workspace
        self.env = dict(public_env)
        self.deadline = deadline
        self.resources = resources
        self.receipts = receipts
        self.methods = methods
        self.max_images = max_images
        self._state = Lock()
        self._running = Lock()
        self._closed = False
        self._worker = None
        self._state_lost = False
        self._cell = 0

    def close(self):
        self._dispose(permanent=True)

    def _dispose(self, *, permanent=False):
        with self._state:
            self._closed = self._closed or permanent
            if self._worker is None:
                return
            process, connection, _ = self._worker
            self._worker = None
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass
        try:
            process.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            pass
        # Workers can start subprocesses. Retire the process group even when its leader exited.
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
        finally:
            connection.close()
        try:
            process.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            pass

    @staticmethod
    def _read(connection, pending):
        try:
            while True:
                pending.put_nowait(receive(connection))
        except (EOFError, OSError, ValueError, Full):
            try:
                pending.put_nowait(None)
            except Full:
                pass

    def _start(self):
        host, worker = socket.socketpair()
        try:
            process = subprocess.Popen(
                [sys.executable, "-I", "-B", "-c", BOOT, str(worker.fileno()), str(self.resources.directory)],
                pass_fds=(worker.fileno(),),
                cwd=self.workspace, env=self.env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, start_new_session=True,
            )
            connection = Connection(host.detach())
        finally:
            host.close()
            worker.close()
        pending = Queue(maxsize=2)
        Thread(target=self._read, args=(connection, pending), daemon=True).start()
        self._worker = process, connection, pending
        return self._worker

    def run(self, code, *, timeout_seconds=None, call_id=None):
        if not isinstance(code, str) or not code.strip() or len(code.encode("utf-8")) > MAX_CODE_BYTES:
            raise ValueError(f"Provide a nonempty Python cell up to {MAX_CODE_BYTES} UTF-8 bytes")
        if timeout_seconds is not None and (type(timeout_seconds) not in (int, float)
                                            or not math.isfinite(timeout_seconds) or timeout_seconds <= 0):
            raise ValueError("timeout_seconds must be a positive finite number")
        if not self._running.acquire(blocking=False):
            return failed("busy", "Another Python cell is still running")
        try:
            reply = self._run(code, timeout_seconds)
            if self.methods is not None and (names := reply["value"].get("methods")):
                reply["methodTexts"] = self.methods.blocks(call_id, names)
                if call_id:
                    reply["modelText"] += "\nMethod selection " + call_id.split("|", 1)[0]
            return reply
        finally:
            self._running.release()

    def _run(self, code, timeout_seconds):
        if self._expired():
            self.close()
            return failed("expired", "The trial deadline expired before the cell started", state_preserved=False)
        with self._state:
            if self._closed:
                return failed("unavailable", "The trial's Python worker has ended", state_preserved=False)
            starting = self._worker is None
            try:
                process, connection, pending = self._start() if starting else self._worker
            except OSError as error:
                return failed("unavailable", f"Could not start Python: {error}", state_preserved=False)

        try:
            if starting and pending.get(timeout=self.deadline.remaining(15)) != {"kind": "ready"}:
                return self._worker_lost("Python did not start")
        except (Empty, TimeoutError):
            if self._expired():
                self.close()
                return failed("expired", "The trial deadline expired during Python startup", state_preserved=False)
            return self._worker_lost("Python startup exceeded the available time")
        try:
            limit = self.deadline.remaining(timeout_seconds)
        except TimeoutError:
            self.close()
            return failed("expired", "The trial deadline expired before the cell started", state_preserved=False)

        self._cell += 1
        cell = self._cell
        with self.receipts.capture(cell) if self.receipts is not None else nullcontext() as scope:
            reply = self._execute_cell(cell, scope, code, process, connection, pending, limit)
        return self._finish(cell, scope, reply)

    def _execute_cell(self, cell, scope, code, process, connection, pending, limit):
        start = time.monotonic()
        timed_out = False
        try:
            send(connection, {"kind": "execute", "cell": cell, "code": code,
                              "cell_token": scope.token if scope is not None else None})
            response = pending.get(timeout=max(0, limit - (time.monotonic() - start)))
        except Empty:
            if self._expired():
                self.close()
                return failed("expired", "The trial deadline expired during the cell. A submitted action may have executed.",
                              state_preserved=False)
            timed_out = True
            try:
                process.send_signal(signal.SIGINT)
                response = pending.get(timeout=self.deadline.remaining(0.75))
            except (Empty, OSError, TimeoutError):
                if self._expired():
                    self.close()
                    return failed("expired", "The trial deadline expired during the cell. A submitted action may have executed.",
                                  state_preserved=False)
                return self._worker_lost("Python cell timed out and the worker could not be interrupted", "timed_out")
        except (EOFError, OSError):
            return self._worker_lost("Python exited while the cell was running")
        if not isinstance(response, dict) or response.get("kind") != "result" or response.get("cell") != cell:
            return self._worker_lost("Python exited or returned an invalid cell reply")
        result = {key: response[key] for key in ("stdout", "stderr", "result", "error", "output_files",
                                                 "cell_directory", "tool_text")}
        result["wrapper_actions"] = response["actions"]
        if response.get("methods"):
            result["methods"] = response["methods"]
        if response.get("wrapper_actions_omitted"):
            result["wrapper_actions_omitted"] = response["wrapper_actions_omitted"]
        result["status"] = "error" if result["error"] is not None else "completed"
        result.update(cell=cell, elapsed_seconds=time.monotonic() - start, image_limit=self.max_images,
                      state_preserved=True)
        if self._state_lost:
            result.update(state_preserved=False, worker_restarted=True,
                          state_warning="This explicit cell ran in a new namespace. Earlier variables were lost.")
            self._state_lost = False
        if timed_out:
            result.update(status="timed_out", error="Cell timed out. Variables assigned before interruption remain. "
                          "A submitted action may have executed. Check its receipt or observe before acting.")
        return {"value": result, "images": [], "isError": result["error"] is not None}

    def _finish(self, cell, scope, reply):
        value = reply["value"]
        value.setdefault("cell", cell)
        stream_paths = {"stdout": "stdout.txt", "stderr": "stderr.txt", "result": "result.txt",
                        "error": "traceback.txt", "tool_text": "tool-text.txt"}
        directory = self.resources.directory / "repl-cells" / f"{cell:06d}"
        try:
            reply["images"] = self._displays(directory, value)
        except (OSError, ValueError) as error:
            value["display_errors"] = [str(error)]
        files = value.setdefault("output_files", {})
        for stream, filename in stream_paths.items():
            if stream not in files and (path := directory / filename).is_file():
                # A worker can exit after spilling a stream but before sending its summary.
                files[stream] = {"path": str(path)}
        journal = self.receipts.entries(scope) if scope is not None else []
        wrapped_rows = value.pop("wrapper_actions", [])
        wrapped = {row["request_id"]: row for row in wrapped_rows if row.get("request_id")}
        actions = []
        seen = set()
        for row in journal:
            request_id = row.get("request_id")
            if request_id and request_id in seen:
                continue
            if request_id:
                seen.add(request_id)
            same = wrapped.pop(request_id, {})
            actions.append({**same, **row, "feedback": {**(row.get("feedback") or {}), **(same.get("feedback") or {})}})
        actions.extend(wrapped.values())
        actions.extend(row for row in wrapped_rows if not row.get("request_id"))
        value["actions"] = clean(actions)
        if scope is not None and scope.tool_counts:
            with scope.lock:
                value["robotics_tools"] = {name: dict(counts) for name, counts in scope.tool_counts.items()}
        if scope is not None and scope.omitted:
            value["action_records_omitted"] = scope.omitted
        trace = self.resources.directory / "repl-cells.jsonl"
        try:
            self.resources.append(trace, value)
            value["trace_path"] = str(trace)
        except OSError as error:
            value["trace_error"] = str(error)
        reply["modelText"] = model_text(value)
        return reply

    def _worker_lost(self, message, status="unavailable"):
        self._dispose()
        self._state_lost = True
        return failed(status, f"{message}. The next explicit cell starts in a fresh namespace. "
                      "A submitted action may have executed. Check its receipt or observe before acting.",
                      state_preserved=False)

    def _expired(self):
        try:
            self.deadline.remaining()
        except TimeoutError:
            return True
        return False

    def _displays(self, directory, result):
        result.update(images_omitted=0, image_refs=[], action_feedback=[])
        events = directory / "display-events.jsonl"
        if not events.is_file():
            return []
        manifest = directory / "images.jsonl"
        feedback = deque(maxlen=MAX_ACTION_FEEDBACK)
        errors = deque(maxlen=MODEL_ACTIONS)
        count = feedback_count = 0
        with events.open("rb") as source, manifest.open("wb") as saved:
            for ordinal, line in enumerate(source, 1):
                try:
                    event = json.loads(line)
                    if not isinstance(event, dict) or not isinstance(event.get("image"), dict):
                        raise ValueError("Invalid saved Python display event")
                except ValueError as error:
                    errors.append(str(error))
                    continue
                ref = None
                try:
                    picture, size = self._image(event["image"])
                    ref = picture["resource_id"]
                    saved.write(encode({"display": ordinal, "bytes": size, **picture}) + b"\n")
                    count += 1
                except (ValueError, OSError, Image.DecompressionBombError) as error:
                    errors.append(str(error))
                if "feedback" in event and "observation" in event:
                    feedback_count += 1
                    feedback.append({"display": ordinal, "observation": event["observation"],
                                     "feedback": event["feedback"], "resource_id": ref})
        if errors:
            result["display_errors"] = list(errors)

        # Read newest first to respect both limits. An over-sized recent frame can leave room for an older one.
        selected, omitted = [], []
        remaining_bytes = MAX_CELL_IMAGE_BYTES
        if count:
            result["image_manifest"] = {"path": str(manifest), "count": count}
            with manifest.open("rb") as saved, mmap.mmap(saved.fileno(), 0, access=mmap.ACCESS_READ) as rows:
                end = len(rows) - 1  # Every saved row ends in a newline.
                while end > 0:
                    start = rows.rfind(b"\n", 0, end) + 1
                    record = json.loads(rows[start:end])
                    end = start - 1
                    if (len(selected) < self.max_images and
                            record["bytes"] <= min(remaining_bytes, MAX_IMAGE_BYTES)):
                        selected.append(record)
                        remaining_bytes -= record["bytes"]
                    elif len(omitted) < MODEL_OMITTED_IMAGE_REFS:
                        omitted.append(record)
                    if len(selected) == self.max_images and len(omitted) == MODEL_OMITTED_IMAGE_REFS:
                        break
        selected.reverse()
        indices = {row["display"]: index for index, row in enumerate(selected)}
        result["image_refs"] = [{**row, "shown": row["display"] in indices, "image_index": indices.get(row["display"])}
                                for row in sorted(selected + omitted, key=lambda row: row["display"])]
        result["images_omitted"] = count - len(selected)
        result["action_feedback"] = [{**row, "image_index": indices.get(row["display"])} for row in feedback]
        if feedback_count > len(feedback):
            result["action_feedback_omitted"] = feedback_count - len(feedback)
        return selected

    def _image(self, image):
        generated = image.get("generated_file")
        reference = generated or image.get("reference")
        path = self.resources.path(reference)
        if generated and not path.is_relative_to(self.resources.directory / "repl-cells"):
            raise ValueError("Generated images must be in the Python cell artifact directory")
        with Image.open(path) as picture:
            mime = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}.get(picture.format)
            if mime is None or picture.width * picture.height > MAX_IMAGE_PIXELS:
                raise ValueError("Display a PNG, JPEG or WebP image within the Python image size limit")
        record = self.resources.describe(reference)
        provenance = {key: record.get(key) or image.get(key) for key in ("observation", "camera")}
        if not record:
            fields = {key: value for key, value in provenance.items() if value is not None}
            record = self.resources.save(path.read_bytes(), "python-image", codec=mime.split("/")[-1], **fields)
        return {"path": record["path"], "mimeType": mime, "resource_id": record["id"],
                "observation_id": provenance["observation"], "camera": provenance["camera"]}, record["bytes"]


def model_text(value):
    lines = [] if value["status"] == "completed" else [f"Python cell {value['cell']} {value['status']}"]
    if value.get("state_warning"):
        lines.append(value["state_warning"])
    captures = [row["observation"] for row in value.get("actions", [])
                if row.get("operation") in ("observe", "/observe", "observe_rgbd") and row.get("observation")]
    if captures:
        lines.append("Saved observations " + ", ".join(captures[-MODEL_ACTIONS:]))
    actions = [action for action in value.get("actions", []) if (
        action.get("effect") == "action" or action.get("operation") not in ("observe", "/observe", "observe_rgbd")
        or action.get("error")
    )]
    if actions:
        lines.append(f"Robot action receipts ({len(actions)} total, latest {min(len(actions), MODEL_ACTIONS)})")
        paired = {record["observation"] for record in value.get("action_feedback", [])[-MODEL_ACTIONS:]}
        for action in actions[-MODEL_ACTIONS:]:
            details = {key: action[key] for key in ("request_id", "before", "observation", "status", "error")
                       if action.get(key) is not None}
            feedback = action.get("feedback") or {}
            fields = ("control_steps", "executed_rows", "late_steps", "done", "reason")
            if action.get("observation") not in paired:
                fields += ("pelvis_rise_m", "actions_left")
            for key in fields:
                if key in feedback:
                    details[key] = feedback[key]
            residual = action.get("ee_residual") or {}
            if residual.get("status") == "measured":
                details["ee_residual"] = residual
            lines.append(f"{action.get('operation', 'action')} {encode(details).decode()[:1800]}")
    labels = {"stdout": "Output", "stderr": "Standard error", "result": "Result", "tool_text": "Tool feedback", "error": "Error"}
    for key, label in labels.items():
        if value.get(key):
            output = value[key].rstrip()
            lines.append(output if key in ("stdout", "result") else f"{label}\n{output}")
        if key in value.get("output_files", {}):
            lines.append(f"Read full {label.lower()} at {value['output_files'][key]['path']}")
    if value.get("action_feedback"):
        for record in value["action_feedback"][-MODEL_ACTIONS:]:
            visual = f" resource_id={record['resource_id']}" if record.get("resource_id") else ""
            lines.append(f"Action feedback {record['observation']}{visual} {encode(record['feedback']).decode()[:2000]}")
    for ref in value.get("image_refs", []):
        if not ref["shown"]:
            evidence = " ".join(f"{key}={ref[key]}" for key in ("observation_id", "camera") if ref[key] is not None)
            lines.append(f"Saved image {ref['resource_id']} {evidence}".rstrip())
    if value.get("images_omitted"):
        manifest = value["image_manifest"]
        lines.append(f"{value['images_omitted']} images omitted from this cell's attachments. "
                     f"All {manifest['count']} image references are in {manifest['path']}. "
                     "Use show(ref) to reopen an image, or resize a large image from its saved path.")
    if value.get("display_errors"):
        lines.append(f"Display error {value['display_errors'][-1]}")
    if value.get("trace_path") and (len(actions) > MODEL_ACTIONS or value.get("action_records_omitted")):
        lines.append(f"Saved action records at {value['trace_path']}")
    return "\n\n".join(lines)


def repl_handler(kernel, token):
    class ReplHandler(Handler):
        def do_POST(self):
            try:
                if not self.authorized(token):
                    self.close_connection = True
                    return self.json(401, {"error": "Trial token required"})
                if urlsplit(self.path).path != "/python":
                    self.close_connection = True
                    return self.json(404, {"error": "Unknown trial operation"})
                if int(self.headers.get("Content-Length", "0")) > MAX_CODE_BYTES * 6 + 1024:
                    self.close_connection = True
                    return self.json(413, {"error": "Python cell request exceeds its size limit"})
                arguments = json.loads(self.body())
                if not isinstance(arguments, dict) or arguments.keys() != {"code"}:
                    raise ValueError("Expected a Python code string")
                return self.json(200, kernel.run(arguments["code"], call_id=self.headers.get("X-Pi-Tool-Call")))
            except (ValueError, TypeError, OverflowError) as error:
                self.json(400, {"error": str(error)})
            except (BrokenPipeError, ConnectionResetError):
                pass  # An abandoned HTTP response does not rerun the cell or its public actions.

    return ReplHandler
