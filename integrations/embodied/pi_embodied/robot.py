"""One EFE connection, public observations and action receipts for a trial."""

from __future__ import annotations

from contextlib import nullcontext
import math
import re
from threading import RLock
import time
from uuid import uuid4

import numpy as np

from .resources import encode, png, sha
from .repl_methods import FIRST_ACTION
from .wire import JSON, RCB1, Endpoint, LostResponse, Response, pack, unpack


OPERATIONS = re.compile(r"/operations/[A-Za-z0-9_-]{1,80}")
OBSERVED = {"/observe", "/submit", "/reset", "/finish"}
STATUS_FIELDS = (
    "episode", "done", "reason", "gave_up", "resets_left", "step", "sim_time_s", "time_s", "time_left_s",
    "control_steps", "control_steps_chunk", "control_steps_watch", "control_steps_total", "executed_rows",
    "steps_left", "control_steps_left", "start_step", "plan_end_step", "planned_steps", "late_steps", "lag_s",
    "running", "stopped", "clipped", "frames_skipped", "degraded", "plan", "operation_id", "ok",
)
CALIBRATION_FIELDS = ("intrinsic_cv", "extrinsic_cv", "cam2world_gl")
SKILL_EGO_PROPRIO = ("pelvis_rise_m", "actions_left")


def public_path(method, path):
    if method == "GET":
        return path in {"/spec", "/status"} or bool(OPERATIONS.fullmatch(path))
    return method == "POST" and path in OBSERVED | {"/kinematics"}


def public_error(status, message):
    return Response(status, JSON, encode({"error": message}))


def has_skill_ego_feedback(spec):
    return (isinstance((spec.get("action_types") or {}).get("skill"), dict)
            and "ego" in (spec.get("cameras") or {})
            and all(name in (spec.get("proprio_layout") or ()) for name in SKILL_EGO_PROPRIO))


def proprio_values(observation):
    meta = observation["meta"].get("proprio") or {}
    layout = observation["spec"].get("proprio_layout") or meta.get("layout") or []
    return layout, meta.get("now") or []


def skill_readings(observation):
    measured = dict(zip(*proprio_values(observation))) if observation else {}
    return {name: measured.get(name) for name in SKILL_EGO_PROPRIO}


def skill_execution(spec, meta, rows):
    """Describe the executed prefix using the original native submission and public receipt."""
    count = meta.get("executed_rows")
    visible = rows[:count].tolist() if type(count) is int and 0 <= count <= len(rows) else None
    result = {"count": count, "rows": visible}
    skills = spec["action_types"]["skill"].get("actions")
    if isinstance(skills, dict):
        names = {}
        for row in visible or []:
            ident = str(int(row[0]))
            if isinstance(label := skills.get(ident), str):
                names[ident] = label.split(";", 1)[0]
        if names:
            result["names"] = names
    if meta.get("clipped"):
        result["submitted_rows_before_clipping"] = result.pop("rows")
        result["clipped"] = meta["clipped"]
    return result


def skill_initial_feedback(spec, meta, parts):
    """Read the public v2.1 recorder's start sample when the receipt identifies a chunk."""
    step, count = meta.get("control_steps"), meta.get("control_steps_chunk")
    _, samples = parts.get("proprio", (None, None))
    layout = spec["proprio_layout"]
    if (type(step) is not int or type(count) is not int or not 0 < count <= step
            or not isinstance(samples, np.ndarray) or samples.ndim != 2
            or len(samples) < 2 or samples.shape[1] != len(layout)):
        return None
    sample = dict(zip(layout, samples[0].tolist()))
    return {"control_steps": step - count, "feedback": {field: sample[field] for field in SKILL_EGO_PROPRIO}}


class Robot:
    def __init__(self, endpoint, deadline, resources, *, mode=None, image_references=False):
        self.endpoint = Endpoint(endpoint, deadline) if endpoint else None
        self.deadline = deadline
        self.resources = resources
        self.mode = mode
        self.image_references = image_references
        self.methods = None
        self.captured_stereo = False
        self.spec = None
        self.state = {}
        self.state_at = None
        self.status_supported = True
        self.episode = 0
        self.observations = {}
        self.actions_lock = RLock()
        self.state_lock = RLock()
        self.controller = None
        self.controller_trace = None
        self.receipt_log = resources.directory / "receipts.jsonl"
        self.observation_log = resources.directory / "observations.jsonl"

    @property
    def version(self):
        protocol = (self.spec or {}).get("protocol", "")
        match = re.fullmatch(r"(?:eai-standard|rcb-limited)/2\.([0-4])", protocol)
        return int(match[1]) if match else None

    @property
    def realtime(self):
        return self.mode == "realtime" or bool((self.spec or {}).get("timing", {}).get("realtime"))

    @property
    def action_types(self):
        return {name: spec for name, spec in (self.spec or {}).get("action_types", {}).items()
                if isinstance(spec, dict) and (type(spec.get("dim")) is int or isinstance(spec.get("layout"), list))}

    @property
    def terminal(self):
        with self.state_lock:
            return self.state.get("gave_up") or (self.state.get("done") and not self.state.get("resets_left"))

    def set_spec(self, reply):
        value, _ = unpack(reply.body)
        if not isinstance(value.get("protocol"), str):
            raise ValueError("Robot /spec is missing its protocol declaration")
        with self.state_lock:
            self.spec = value
        return value

    def inspect(self, refresh=False):
        with self.state_lock:
            cached = self.spec
        if cached is not None and not refresh:
            return cached, True
        if not self.endpoint:
            raise ValueError("No EFE endpoint configured")
        reply = self.endpoint.request("GET", "/spec", timeout=10)
        if reply.status >= 400:
            raise ValueError(f"Robot /spec returned HTTP {reply.status}: {reply.body[:400].decode(errors='replace')}")
        return self.set_spec(reply), False

    def wait_ready(self):
        if not self.endpoint:
            raise ValueError("No EFE endpoint configured")
        while True:
            try:
                reply = self.endpoint.request("GET", "/spec", timeout=10)
                if reply.status == 200:
                    return self.set_spec(reply)
                if reply.status not in {500, 502, 503, 504}:
                    raise RuntimeError(f"EFE startup failed with HTTP {reply.status}")
            except LostResponse:
                pass
            time.sleep(self.deadline.remaining(1))

    def status_snapshot(self, *, refresh=True):
        """Return status, its source and the time it was observed, within the trial deadline."""
        if refresh and self.endpoint and self.version is not None and self.status_supported:
            try:
                reply = self.endpoint.request("GET", "/status", timeout=0.25)
                if reply.status == 200:
                    meta, _ = unpack(reply.body, arrays=False)
                    status = {key: meta[key] for key in STATUS_FIELDS if key in meta}
                    if status:
                        with self.state_lock:
                            self.update_state(status)
                            return status, "public_status", time.time()
                elif reply.status in {404, 405, 501}:
                    self.status_supported = False
            except (LostResponse, OSError, ValueError, KeyError, TypeError, OverflowError):
                pass
        with self.state_lock:
            return dict(self.state), "last_known" if self.state else "unavailable", self.state_at

    def change_controller(self, ident, *, trace=None):
        with self.actions_lock:
            self.controller = ident
            self.controller_trace = trace

    def saved(self, reference=None, *, active_episode=False):
        with self.state_lock:
            if reference in {None, "current", "latest", "first"}:
                candidates = [row for row in self.observations.values() if row["episode"] == self.episode]
                if not candidates:
                    raise ValueError("Capture an observation in the current episode with observe_rgbd")
                return candidates[0] if reference == "first" else candidates[-1]
            result = self.observations.get(reference)
            if result is None:
                raise ValueError(f"Unknown observation {reference!r}")
            if active_episode and result["episode"] != self.episode:
                raise ValueError("The pose observation belongs to a different episode")
            return result

    def camera(self, arguments, prefixes):
        observation = self.saved(arguments.get("observation"))
        choices = sorted({name.split("/", 1)[1] for name in observation["resources"] if name.startswith(prefixes)})
        camera = arguments.get("camera")
        if camera is None and len(choices) == 1:
            camera = choices[0]
        if camera not in choices:
            raise ValueError(f"Choose a camera with the requested channel: {', '.join(choices) or '(none)'}")
        return observation, camera

    def update_state(self, meta, *, reset=False):
        episode = meta.get("episode")
        if type(episode) is not int:
            episode = self.episode + int(reset)
        if episode < self.episode:
            return episode
        if episode != self.episode or reset:
            self.state = {}
            self.state_at = None
        self.episode = episode
        older = any(isinstance(meta.get(key), (int, float)) and isinstance(self.state.get(key), (int, float))
                    and meta[key] < self.state[key] for key in ("step", "control_steps", "sim_time_s"))
        status = {key: meta[key] for key in STATUS_FIELDS if key in meta}
        if not older and status:
            self.state.update(status)
            self.state_at = time.time()
        return episode

    def calibration(self, camera, meta, parts):
        declared = (self.spec or {}).get("cameras", {}).get(camera) or {}
        mounted = declared.get("mount")
        static = mounted if isinstance(mounted, dict) and mounted.get("type") in {"static", "fixed"} else {}
        now = meta.get("cameras", {}).get(camera) or {}
        _, extrinsics = parts.get(f"extrinsic_cv/{camera}", (None, None))
        captured = {}
        if isinstance(extrinsics, np.ndarray) and extrinsics.ndim == 3 and len(extrinsics):
            captured["extrinsic_cv"] = extrinsics[-1].tolist()
        return {key: values[key] for values in (static, declared, captured, now)
                for key in CALIBRATION_FIELDS if values.get(key) is not None}

    def remember(self, request_id, body, meta, parts, episode, *, submission=None):
        ident = "observation:" + uuid4().hex
        camera_names = {name.split("/", 1)[1] for name in parts if "/" in name}
        cameras = {name: self.calibration(name, meta, parts) for name in camera_names}
        observation = {"id": ident, "request_id": request_id, "episode": episode, "captured_at": time.time(),
                       "spec": self.spec, "meta": meta, "resources": {}, "images": [], "calibration": cameras}
        if submission is not None and has_skill_ego_feedback(self.spec or {}):
            try:
                request, sent = unpack(submission)
                if request.get("type") == "skill":
                    rows = sent["actions"][1] if "actions" in sent else np.asarray(request["actions"], dtype=float)
                    observation["executed_skill"] = skill_execution(self.spec, meta, rows)
                    observation["submitted_skill_rows"] = rows.tolist()
                    if self.spec["protocol"] == "eai-standard/2.1":
                        if initial := skill_initial_feedback(self.spec, meta, parts):
                            observation["skill_initial_feedback"] = initial
            except (ValueError, KeyError, TypeError, IndexError, OverflowError):
                pass
        resources = observation["resources"]
        if body.startswith(b"RCB1"):
            resources["raw"] = self.resources.save(body, "native-response", codec="rcb1", observation=ident)
        for channel, (kind, data) in parts.items():
            camera = channel.split("/", 1)[1] if "/" in channel else None
            info = {"observation": ident}
            if camera:
                info.update(camera=camera, calibration=cameras[camera])
            if channel.startswith(("depth/", "last_depth/")):
                info.update(units="m", invalid_values=[0], frame="camera_cv")
            codec = kind if kind in {"mp4", "jpeg", "png", "json"} else None
            resources[channel] = self.resources.save(data, channel, codec=codec, **info)
            if channel.startswith("last/") and isinstance(data, np.ndarray):
                image = self.resources.save(png(data.astype(np.uint8, copy=False)), f"image/{camera}",
                                            codec="png", source=resources[channel]["id"], **info)
                resources[f"image/{camera}"] = image
                picture = {"path": image["path"], "mimeType": "image/png", "camera": camera}
                if self.image_references:
                    picture.update(resource_id=image["id"], observation_id=ident)
                observation["images"].append(picture)
        self.resources.append(self.observation_log, observation)
        self.observations[ident] = observation
        if not self.captured_stereo:
            self.captured_stereo = sum(key.startswith("last/") for key in observation["resources"]) >= 2
        return observation

    def sensors(self, arguments):
        spec = self.spec
        options = {key: arguments[key] for key in ("cameras", "video", "video_fps", "dt", "interpolate", "note", "at")
                   if key in arguments}
        options.setdefault("video", "none")
        depth = arguments.get("depth")
        if "depth" not in arguments:
            depth = "last" if any(isinstance(camera, dict) and camera.get("depth")
                                  for camera in spec.get("cameras", {}).values()) else "none"
        if depth is True or depth == "true":
            depth = "last"
        elif depth is False or depth == "false":
            depth = "none"
        if depth not in ("none", "last", "frames"):
            raise ValueError("depth must be true/last, false/none or frames")
        # Realtime services can use the 2.1 observation format even with a 2.3 clock.
        if self.version <= 1 or self.realtime:
            options["include_depth"] = depth != "none"
        if self.version >= 2:
            options["depth"] = depth
        if "at" in options and not self.realtime:
            raise ValueError("Scheduled start steps require realtime timing")
        return options

    def rows(self, kind, value):
        if kind not in self.action_types:
            raise ValueError(f"Unsupported native action type {kind!r}")
        settings = self.action_types[kind]
        width = settings.get("dim") or len(settings.get("layout", []))
        hint = settings.get("dtype", "float64")
        if isinstance(hint, str):
            hint = hint.split(":", 1)[0].strip()
        try:
            dtype = np.dtype(hint)
        except TypeError:
            if not isinstance(hint, str) or len(hint.split()) < 2:
                raise
            # Some EFE specs describe precision rather than name a wire dtype.
            # The public client sends float64 rows for those actions.
            dtype = np.dtype("float64")
        if dtype.kind not in "fiu" or width < 1:
            raise ValueError("The environment did not declare a numeric action layout")
        array = np.asarray(value)
        if array.ndim not in (1, 2) or array.dtype.kind not in "iuf":
            raise ValueError(f"{kind} expects a numeric row or matrix with {width} columns")
        raw = np.atleast_2d(array.astype(float, copy=False))
        if raw.shape[1] != width or not raw.shape[0] or not np.isfinite(raw).all():
            raise ValueError(f"{kind} expects nonempty finite rows with {width} columns")
        if dtype.kind in "iu":
            limits = np.iinfo(dtype)
            if np.any(raw != np.trunc(raw)) or np.any(raw < limits.min) or np.any(raw > limits.max):
                raise ValueError(f"Rows must be representable as {dtype}")
        elif np.any(np.abs(raw) > np.finfo(dtype).max):
            raise ValueError(f"Rows must be representable as {dtype}")
        return raw.astype(dtype)

    def kinematics(self, operation, arguments):
        spec = (self.spec or {}).get("kinematics") or {}
        if not spec:
            raise ValueError("The environment has no declared kinematics")
        path = spec.get("endpoint", "/kinematics")
        if path != "/kinematics":
            raise ValueError("Unsupported EFE kinematics endpoint")
        reply = self._kinematics_request(encode({"op": operation, **arguments}), JSON, timeout=120)
        value, _ = unpack(reply.body)
        if reply.status >= 400:
            raise ValueError(f"Kinematics HTTP {reply.status}: {value}")
        return value

    def _kinematics_request(self, body, content_type, *, timeout=None):
        """Forward the native payload for both public clients and declared tool calls."""
        return self.endpoint.request("POST", "/kinematics", body, content_type=content_type, timeout=timeout)

    def preview(self, kind, rows, options):
        hz = self.spec.get("control_hz")
        steps = None
        if not self.realtime and isinstance(hz, (int, float)) and hz > 0:
            if kind is None:
                steps = round(options.get("seconds", 0) * hz)
            elif kind == "joint_position" and "ignored" not in self.action_types[kind].get("semantics", "").lower():
                periods = options.get("dt", 1 / hz) * hz
                if math.isclose(periods, round(periods), abs_tol=1e-6):
                    steps = len(rows) * round(periods)
        return {"action_type": kind, "rows": len(rows) if rows is not None else None,
                "status": "estimated" if steps is not None else "unknown", "control_steps": steps,
                "simulated_seconds": steps / hz if steps is not None else None}

    def execute(self, name, ident, kind, rows, options):
        path = "/observe" if kind is None else "/submit"
        meta = dict(options) if kind is None else {"type": kind, **options}
        # Hash the actual native request excluding the changing wall-clock deadline.
        operation_id = sha(encode(ident)) if self.version == 4 else None
        signature = sha(pack(meta, rows))
        if operation_id:
            cap = (self.spec or {}).get("max_call_wall_s")
            wall = min(self.deadline.unix_seconds, time.time() + cap) if cap else self.deadline.unix_seconds
            meta.update(operation_id=operation_id, request_deadline_unix_s=wall)
        binary = kind is not None or self.version <= 1 or self.version == 4
        _, receipt = self.exchange(
            "POST", path, pack(meta, rows) if binary else encode(meta), RCB1 if binary else JSON,
            ident=ident, tool=name, signature=signature, operation_id=operation_id, seconds=meta.get("seconds", 0),
        )
        return receipt

    def exchange(self, method, path, body, content_type, *, ident=None, tool=None, signature=None,
                 operation_id=None, controller=None, seconds=None):
        if not public_path(method, path):
            return public_error(404, "Only public EFE operations are available"), None
        if seconds is None and path in {"/observe", "/submit"}:
            try:
                arguments, _ = unpack(body, arrays=False)
                seconds = arguments.get("seconds", 0)
                operation_id = operation_id or arguments.get("operation_id")
            except (TypeError, ValueError, KeyError):
                seconds = None
        advances = path == "/observe" and (type(seconds) not in (int, float) or not math.isfinite(seconds) or seconds > 0)
        effect = path in {"/submit", "/reset", "/finish"} or advances
        lock = self.actions_lock if effect and (path != "/observe" or not self.realtime) else nullcontext()
        ident = ident or uuid4().hex
        packet = {"request_id": ident, "tool": tool or path, "operation": path,
                  "signature": signature or sha(body or b""), "operation_id": operation_id,
                  "effect": "action" if effect else "observe" if path == "/observe" else "read"}
        with lock:
            trace = (self.controller_trace, body if path == "/submit" else None) if (
                controller is not None and controller == self.controller and self.controller_trace is not None
                and path in OBSERVED
            ) else None
            try:
                if effect and self.methods is not None and not self.methods.delivered:
                    reply = public_error(428, FIRST_ACTION)
                    return reply, self.record(packet, "not_started", reply=reply, error=FIRST_ACTION)
                if effect and self.controller is not None and controller != self.controller:
                    reply = public_error(409, "The active controller owns movement. Stop it to hand control back.")
                    return reply, self.record(packet, "not_started", reply=reply)
                if not self.endpoint:
                    raise ValueError("No EFE endpoint configured")
                if path == "/kinematics":
                    return self._kinematics_request(body, content_type), None
                if path == "/submit" and body is not None:
                    codec = "rcb1" if body.startswith(b"RCB1") else "json"
                    packet["submission"] = self.resources.save(body, "efe-submission", codec=codec)["id"]
                if effect:
                    self.resources.append(self.receipt_log, {**packet, "status": "pending", "at": time.time()})
                reply = self.endpoint.request(method, path, body, content_type=content_type)
            except (LostResponse, TimeoutError) as error:
                state = "unknown" if isinstance(error, LostResponse) and error.sent and effect else "not_started"
                reply = public_error(502, str(error))
                return reply, self.record(packet, state, reply=reply, trace=trace)
            if path == "/spec" and reply.status == 200:
                self.set_spec(reply)
                return reply, None
            if path not in OBSERVED and path != "/status":
                return reply, None
            try:
                meta, parts = unpack(reply.body)
            except (ValueError, TypeError, KeyError, OverflowError):
                state = "unknown" if effect else "failed"
                return reply, self.record(packet, state, reply=reply, error="Invalid EFE response", trace=trace)
            with self.state_lock:
                episode = self.update_state(meta, reset=path == "/reset" and reply.status < 400)
                if path == "/status":
                    return reply, None
                if reply.status >= 400:
                    state = "unknown" if effect and reply.status >= 500 else "not_started"
                    return reply, self.record(packet, state, reply=reply, meta=meta, trace=trace)
                try:
                    observation = self.remember(
                        ident, reply.body, meta, parts, episode, submission=body if path == "/submit" else None,
                    ) if parts or meta.get("proprio") else None
                except (ValueError, TypeError, OSError) as error:
                    return reply, self.record(packet, "unknown" if effect else "failed", reply=reply, meta=meta,
                                              error=f"Could not save observation: {error}", trace=trace)
                state = "scheduled" if self.realtime and path == "/submit" and meta.get("ok", True) else "completed"
                if meta.get("stopped") or meta.get("ok") is False:
                    state = "partial" if observation or meta.get("executed_rows") else "failed"
                return reply, self.record(packet, state, reply=reply, meta=meta, observation=observation, trace=trace)

    def record(self, packet, state, *, reply, meta=None, observation=None, error=None, trace=None):
        native = {key: meta[key] for key in STATUS_FIELDS if key in (meta or {})}
        if reply.status >= 400 and error is None:
            error = (meta or {}).get("error") or (meta or {}).get("reason") or reply.body[:1000].decode(errors="replace")
        document = {**packet, "status": state, "http_status": reply.status, "at": time.time(),
                    "feedback": native, "receipt_index": str(self.receipt_log)}
        if observation:
            document["observation"] = observation["id"]
            document["resources"] = observation["resources"]
            document["images"] = observation["images"]
            if (packet["tool"] == "submit_actions" and observation["meta"].get("type") == "skill"
                    and "image/ego" in observation["resources"] and has_skill_ego_feedback(observation["spec"])):
                native.update(skill_readings(observation))
        if error:
            document["error"] = error
        if document["operation_id"] is None and native.get("operation_id"):
            document["operation_id"] = native["operation_id"]
        self.resources.append(self.receipt_log, document)
        if trace is not None:
            entries, body = trace
            # Keep a reference to existing bytes. Decode and write the controller trace after handoff.
            entries.append((body, document))
        return document
