"""Evaluate Python cells and collect the selected displays in one namespace."""

import ast
from collections import deque
import codeop
import json
from contextlib import redirect_stderr, redirect_stdout
from io import TextIOBase
import linecache
from multiprocessing.connection import Connection
import os
from pathlib import Path
import signal
import sys
import traceback
from types import ModuleType

import numpy as np
from PIL import Image

from .repl import MAX_ACTION_FEEDBACK, MAX_IMAGE_PIXELS, receive, send
from .repl_bridge import FEEDBACK_FIELDS, cell_scope
from .repl_native import bind_public_client
from .repl_robot import ActionResult, ReplRobot
from .resources import clean, encode


OUTPUT_LIMIT = 2000
RESULT_LIMIT = 1500


class Capture(TextIOBase):
    def __init__(self, path):
        self.path = path
        self.parts = []
        self.written = 0
        self.file = None

    def write(self, text):
        remaining = OUTPUT_LIMIT - self.written
        if self.file is None and len(text) > remaining:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.file = self.path.open("x", encoding="utf-8", errors="backslashreplace")
            self.file.writelines(self.parts)
        if self.file is not None:
            self.file.write(text)
            self.file.flush()
        if remaining > 0:
            self.parts.append(text[:remaining])
        self.written += len(text)
        return len(text)

    def finish(self):
        if self.file is not None:
            self.file.close()
        return safe_text("".join(self.parts)), output_ref(self.path, self.written) if self.file is not None else None


class Displays:
    def __init__(self, directory, roots):
        self.directory = directory
        self.roots = roots
        self.image_count = 0
        self.paired_observations = set()
        self.actions = deque(maxlen=MAX_ACTION_FEEDBACK)
        self.actions_omitted = 0

    def record(self, action):
        if action.operation != "observe":
            receipt = action.receipt
            feedback = {key: action.feedback[key] for key in FEEDBACK_FIELDS if key in action.feedback}
            self.actions_omitted += int(len(self.actions) == self.actions.maxlen)
            self.actions.append({"source": "robotics_tool", "operation": action.operation,
                                 "request_id": action.request_id, "observation": action.after, "before": action.before,
                                 "status": action.status, "feedback": clean(feedback), "at": receipt.get("at"),
                                 "error": str(action.error)[:1000] if action.error else None,
                                 "ee_residual": clean(action.ee_residual)})
        if action.ego_image is not None:
            self.show(action)

    def show(self, image, *, observation=None):
        event = {}
        if isinstance(image, ActionResult):
            action = image
            if action.ego_image is None:
                for view in action.images:
                    self.show(view, observation=action.after)
                return
            if action.after in self.paired_observations:
                return
            if action.after is not None:
                self.paired_observations.add(action.after)
            feedback = clean(action.feedback)
            if len(encode(feedback)) > 2048:
                # Keep the small measured readings even for a long batch of skill rows.
                feedback.pop("executed_skill", None)
                feedback["note"] = "Full executed rows are in the action receipt."
            event.update(observation=action.after, feedback=feedback)
            image = action.ego_image
            observation = action.after
        if image is not None:
            provenance = {"observation": observation}
            if isinstance(image, dict):
                provenance.update(observation=image.get("observation_id") or image.get("observation") or observation,
                                  camera=image.get("camera"))
            event["image"] = {**self.image(image), **{k: v for k, v in provenance.items() if v is not None}}
            self.image_count += 1
        if event:
            self.directory.mkdir(parents=True, exist_ok=True)
            # Closing each append leaves completed displays available even if the worker exits in this cell.
            with (self.directory / "display-events.jsonl").open("ab") as events:
                events.write(encode(event) + b"\n")

    def image(self, image):
        if isinstance(image, dict):
            image = image.get("resource_id") or image.get("reference") or image.get("id") or image.get("path")
            if not isinstance(image, str):
                raise ValueError("Pass an image resource with id, reference or path")
        if isinstance(image, (str, os.PathLike)):
            ref = os.fsdecode(image)
            if ref.startswith("resource:"):
                return {"reference": ref}
            path = Path(ref).resolve()
            if not any(path.is_relative_to(root) for root in self.roots):
                raise ValueError("Show an image resource or an image file in the trial workspace")
            with Image.open(path) as picture:
                if picture.width * picture.height > MAX_IMAGE_PIXELS:
                    raise ValueError("Image dimensions exceed the Python display limit")
                return self.image(picture)
        if isinstance(image, np.ndarray):
            if image.ndim not in (2, 3) or (image.ndim == 3 and image.shape[2] not in (3, 4)):
                raise ValueError("An image array must have shape H×W, H×W×3 or H×W×4")
            if not image.size or image.shape[0] * image.shape[1] > MAX_IMAGE_PIXELS:
                raise ValueError("Image dimensions exceed the Python display limit")
            if image.dtype.kind == "b":
                image = image.astype(np.uint8) * 255
            elif image.dtype.kind == "f":
                image = np.nan_to_num(image)
                if image.min() >= 0 and image.max() <= 1:
                    image = image * 255
            elif image.dtype.kind not in "ui":
                raise TypeError("An image array needs boolean or real numeric pixels")
            image = Image.fromarray(np.clip(image, 0, 255).astype(np.uint8, copy=False))
        if not isinstance(image, Image.Image):
            raise TypeError("show expects a NumPy image, PIL image, image resource, or action result")
        if not image.width or not image.height or image.width * image.height > MAX_IMAGE_PIXELS:
            raise ValueError("Image dimensions exceed the Python display limit")
        if image.mode not in ("L", "RGB", "RGBA"):
            image = image.convert("RGB")
        self.directory.mkdir(parents=True, exist_ok=True)
        path = self.directory / f"image-{self.image_count + 1:06d}.png"
        image.save(path, format="PNG")
        return {"generated_file": str(path)}


class Worker:
    def __init__(self, resources_directory):
        self.displays = None
        self.tool_text = None
        self.roots = (Path.cwd(), Path(resources_directory).resolve())
        main = ModuleType("__main__")
        sys.modules[main.__name__] = main
        self.namespace = vars(main)
        robot = ReplRobot(display=self.record_action, tool_feedback=self.record_tool_text, show_image=self.show)
        self.namespace.update(np=np, show=self.show, robot=robot)
        if os.environ.get("PI_EMBODIED_NATIVE_TOOLS") == "1":
            bind_public_client(robot)
        self.method_names = json.loads(os.environ.get("PI_EMBODIED_METHOD_INDEX", "{}"))
        if self.method_names:
            self.namespace["read_method"] = self.read_method
        self.compiler = codeop.Compile()
        self.cell_files = []

    def read_method(self, name):
        """Return a complete selected method to Pi as an independent block when the cell ends."""
        if name not in self.method_names:
            raise ValueError("Choose a method name from the python tool description")
        if name not in self.selected_methods:
            self.selected_methods.append(name)

    def show(self, image):
        if self.displays is None:
            raise RuntimeError("Display images while a Python cell is running")
        self.displays.show(image)

    def record_action(self, action):
        if self.displays is not None:
            self.displays.record(action)

    def record_tool_text(self, text):
        if self.tool_text is not None:
            self.tool_text.write(text + "\n")

    def run(self, cell, code):
        self.selected_methods = []
        filename = f"<python cell {cell}>"
        linecache.cache[filename] = (len(code), None, code.splitlines(keepends=True), filename)
        self.cell_files.append(filename)
        if len(self.cell_files) > 32:
            linecache.cache.pop(self.cell_files.pop(0), None)
        directory = self.roots[1] / "repl-cells" / f"{cell:06d}"
        stdout, stderr = (Capture(directory / f"{stream}.txt") for stream in ("stdout", "stderr"))
        tool_text = self.tool_text = Capture(directory / "tool-text.txt")
        displays = self.displays = Displays(directory, self.roots)
        files = {}
        result, error = None, None
        with redirect_stdout(stdout), redirect_stderr(stderr):
            try:
                signal.signal(signal.SIGINT, signal.default_int_handler)
                tree = ast.parse(code, filename, "exec")
                tail = ast.Expression(tree.body.pop().value) if tree.body and isinstance(tree.body[-1], ast.Expr) else None
                exec(self.compiler(tree, filename, "exec"), self.namespace)
                if tail is not None:
                    value = eval(self.compiler(tail, filename, "eval"), self.namespace)
                    if value is not None:
                        self.namespace["_"] = value
                        result, files["result"] = clipped(repr(value), directory / "result.txt")
            except BaseException as exc:
                full_error = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)).rstrip()
                error, files["error"] = clipped(full_error, directory / "traceback.txt", tail=True)
            finally:
                signal.signal(signal.SIGINT, signal.SIG_IGN)
                self.displays = None
                self.tool_text = None
        out, files["stdout"] = stdout.finish()
        err, files["stderr"] = stderr.finish()
        tool_summary, files["tool_text"] = tool_text.finish()
        return {"kind": "result", "cell": cell, "stdout": out, "stderr": err, "tool_text": tool_summary,
                "result": result, "error": error, "actions": list(displays.actions), "methods": self.selected_methods,
                "wrapper_actions_omitted": displays.actions_omitted,
                "output_files": {key: ref for key, ref in files.items() if ref is not None},
                "cell_directory": str(directory) if directory.exists() else None}


def safe_text(text):
    return text.encode("utf-8", errors="backslashreplace").decode("utf-8")


def output_ref(path, size):
    return {"path": str(path), "characters": size}


def clipped(text, path, *, tail=False):
    if len(text) <= RESULT_LIMIT:
        return safe_text(text), None
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", errors="backslashreplace")
    return safe_text(text[-RESULT_LIMIT:] if tail else text[:RESULT_LIMIT]), output_ref(path, len(text))


def serve(fd, resources_directory):
    os.set_inheritable(fd, False)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    worker = Worker(resources_directory)
    sys.path.insert(0, os.getcwd())
    with Connection(fd) as connection:
        try:
            send(connection, {"kind": "ready"})
            while True:
                message = receive(connection)
                if message["kind"] != "execute":
                    return
                with cell_scope(message.get("cell_token")):
                    result = worker.run(message["cell"], message["code"])
                send(connection, result)
        except (EOFError, OSError):
            return
