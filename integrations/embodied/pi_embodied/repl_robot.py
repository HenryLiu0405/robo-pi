"""Trial-local robotics actions and evidence for a persistent Python session."""

from dataclasses import dataclass, field
from inspect import signature
import math

import numpy as np

from .actions import supports_recorded_control
from .client import RobotTools
from .controller import supports_visual_measurements


def comparison_summary(comparison):
    """Summarize comparable evidence without changing the full controller record."""
    availability = comparison.get("evidence_availability", {})
    changes = comparison.get("parameter_changes")
    result = {"compare_to": comparison.get("compare_to"), "target_stage": comparison.get("target_stage")}
    result["parameters"] = {"status": "compared" if isinstance(changes, dict) else "unknown",
                            "availability": {side: availability.get(side, {}).get("parameters", "unknown")
                                             for side in ("previous", "current")}}
    if isinstance(changes, dict):
        result["parameters"]["changes"] = changes
    evidence_fields = ("value", "unit", "source", "stage", "window", "start_step", "end_step", "evidence")
    for channel, entries in (("progress", comparison.get("metrics")), ("visual", comparison.get("measurements"))):
        measured = []
        if isinstance(entries, dict):
            entries = [{"metric": name, **entry} for name, entry in entries.items()]
        for entry in entries if isinstance(entries, list) else []:
            item = {key: entry[key] for key in ("object", "metric", "stage", "status", "reason", "delta") if key in entry}
            missing = []
            for side, key in (("previous", "before"), ("current", "after")):
                sample = entry.get(key)
                if sample is None:
                    missing.append(side)
                    continue
                item[side] = {name: sample[name] for name in evidence_fields if name in sample}
                if isinstance(image := sample.get("image"), dict):
                    item[side]["image"] = {name: image[name] for name in ("id", "path", "observation", "camera")
                                            if name in image}
            if missing:
                item["missing"] = missing
            measured.append(item)
        result[channel] = {"status": "compared" if any(item["status"] == "compared" for item in measured) else "unknown",
                           "availability": {side: availability.get(side, {}).get(channel, "unknown")
                                            for side in ("previous", "current")}, "measurements": measured}
    return result


@dataclass(frozen=True)
class ActionResult:
    """IDs and evidence recorded at submission time, including an uncertain or rejected action."""

    operation: str
    status: str
    request_id: str | None
    before: str | None
    after: str | None
    before_episode: int | None
    after_episode: int | None
    feedback: dict
    ee_residual: dict
    receipt: dict = field(repr=False)
    ego_image: dict | None = field(repr=False)
    images: tuple = field(repr=False)

    @property
    def observation(self):
        return self.after

    @property
    def observation_id(self):
        """The saved observation produced by this request."""
        return self.after

    @property
    def error(self):
        return self.receipt.get("error")

    @property
    def reported_plan_residual(self):
        """Expose the native plan's reported residuals and status separately."""
        plan = self.receipt.get("feedback", {}).get("plan")
        if self.status not in {"completed", "partial"} or not isinstance(plan, list):
            return {"status": "unknown", "reason": "no_measured_submit_plan"}
        errors = []
        for entry in plan:
            if not isinstance(entry, dict):
                continue
            residuals = {key: value for key, value in entry.items()
                         if (key == "ee_error_m" or key.endswith("_ee_error_m"))
                         and type(value) in (int, float) and math.isfinite(value) and value >= 0}
            arm_status = {key: value for key, value in entry.items() if key.endswith("_arm") and isinstance(value, str)}
            if residuals or arm_status:
                errors.append({"row": entry.get("row"), "errors_m": residuals, "arm_status": arm_status})
        if not errors:
            return {"status": "unknown", "reason": "no_measured_submit_plan"}
        return {"status": "reported", "source": "public_submit_plan", "observation": self.after, "rows": errors}


class ReplRobot:
    """Work with the current trial without opening a connection at kernel startup."""

    def __init__(self, *, timeout=None, display=None, tool_feedback=None, show_image=None):
        self._timeout = timeout
        self._tools = None
        self._display = display
        self._tool_feedback = tool_feedback
        self._show_image = show_image
        self._displayed = set()
        self._declarations = None
        self._spec = None

    @property
    def tools(self):
        if self._tools is None:
            self._tools = RobotTools(timeout=self._timeout)
        return self._tools

    def call(self, name, arguments=None, *, call_id=None):
        """Use an existing robotics or geometry tool with its complete reply."""
        if isinstance(arguments, dict):
            arguments = dict(arguments)
            for field in ("observation", "current", "reference"):
                reference = arguments.get(field)
                if reference is not None and hasattr(reference, "observation_id"):
                    arguments[field] = self.observation_id(reference)
        result = self.tools.call(name, arguments, call_id=call_id)
        if "tools" in result:
            self._declarations = {entry["name"]: entry for entry in result["tools"]}
        if name == "robot_spec" and not result["isError"] and isinstance(result["value"], dict):
            self._spec = result["value"].get("spec")
        if result.get("modelText"):
            if self._tool_feedback is not None:
                self._tool_feedback(result["modelText"])
            if self._show_image is not None:
                for picture in result["images"]:
                    self._show_image(picture)
        return result

    def _discover(self, *, refresh=False):
        if self._declarations is None or refresh:
            self._declarations = {entry["name"]: entry for entry in self.tools.list()}
        return self._declarations

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        declarations = self._discover()
        if name not in declarations and self._spec is None and "robot_spec" in declarations:
            self._discover_spec()
            declarations = self._discover()
        if name not in declarations and name not in self._discover(refresh=True):
            raise AttributeError(f"No public robot method named {name!r} in this session")

        def invoke(**arguments):
            return self.call(name, arguments)

        invoke.__name__ = name
        invoke.__doc__ = self._declarations[name]["description"]
        return invoke

    def __dir__(self):
        return sorted({name for name in super().__dir__() if name.startswith("_")} | set(self.brief()["methods"]))

    def _discover_spec(self, *, refresh=False):
        declarations = self._discover(refresh=refresh)
        if "robot_spec" in declarations and (self._spec is None or refresh):
            self.call("robot_spec", {"refresh": True} if refresh else None)
        return self._spec or {}

    def _repl_methods(self, spec):
        methods = {"call": "Use a declared tool against a saved observation.",
                   "bound_result": "Use the feedback, images and observation from an existing action tool reply.",
                   "relate": "Compare two measured 3D points in the same observation and frame."}
        declared = {name for name, entry in self._discover().items() if entry.get("declared_by_environment", True)}
        if "robot_spec" in declared:
            methods["capabilities"] = "Read the full protocol and its capability examples."
        if "observe_rgbd" in declared:
            methods["observe"] = "Capture and bind a saved observation."
        if "submit_actions" in declared:
            methods.update(submit="Send native action rows and return their measured feedback.",
                           submit_named="Update declared channels and keep the remaining held targets and modes.")
        if "observe_rgbd" in declared and (spec.get("budget") or {}).get("reset", 0) > 0:
            methods["reset"] = "Request a native reset and bind its observation."
        if supports_recorded_control(spec):
            methods.update(run_episode="Archive one native controller run.",
                           compare_runs="Compare parameter changes and measured evidence separately.")
            if supports_visual_measurements(spec):
                methods["record_measurements"] = "Attach measurements with image evidence to a run."
        return methods

    @staticmethod
    def _action_units(spec):
        units = {}
        for name, action in (spec.get("action_types") or {}).items():
            if not isinstance(action, dict):
                continue
            unit = action.get("units")
            if isinstance(unit, list) and all(isinstance(item, str) for item in unit):
                unit = list(dict.fromkeys(unit))
            if unit:
                units[name] = unit
        return units

    def brief(self, *, refresh=False):
        """List current cameras, action types, Python methods and declared units."""
        spec = self._discover_spec(refresh=refresh)
        world = spec.get("world") or {}
        return {
            "cameras": sorted(spec.get("cameras") or []),
            "action_types": [name for name, action in (spec.get("action_types") or {}).items()
                             if isinstance(action, dict)],
            "methods": sorted(set(self._discover()) | self._repl_methods(spec).keys()
                              | {"brief", "help", "observation_id"}),
            "units": {**({"world": world["units"]} if isinstance(world, dict) and "units" in world else {}),
                      **self._action_units(spec)},
        }

    def help(self, name):
        """Read one declared method's arguments and its public frame conventions."""
        spec = self._discover_spec()
        declared = self._discover()
        if name not in self.brief()["methods"]:
            declared = self._discover(refresh=True)
        if name in declared:
            help_entry = dict(declared[name])
        else:
            if name not in self.brief()["methods"]:
                raise AttributeError(f"No public robot method named {name!r} in this session")
            method = getattr(self, name)
            help_entry = {"name": name, "signature": str(signature(method)), "description": method.__doc__}
            source = {"observe": "observe_rgbd", "submit": "submit_actions", "submit_named": "submit_actions"}.get(name)
            if source in declared:
                properties = declared[source]["inputSchema"].get("properties", {})
                explicit = {"actions", "action_type"} if name == "submit_named" else set()
                help_entry["options"] = {key: schema for key, schema in properties.items() if key not in explicit}
        world = spec.get("world") or {}
        if isinstance(world, dict):
            help_entry["world"] = {key: world[key] for key in ("frame", "units", "quaternion_order") if key in world}
        motion = {kind: action["frame"] for kind, action in (spec.get("action_types") or {}).items()
                  if isinstance(action, dict) and action.get("frame")}
        if motion:
            help_entry["action_frames"] = motion
        return help_entry

    @staticmethod
    def observation_id(result):
        """Return the saved observation ID from a robot.observe() or action result."""
        ident = getattr(result, "observation_id", None)
        if not isinstance(ident, str):
            raise ValueError("This response has no saved observation")
        return ident

    def capabilities(self, *, refresh=False):
        """Read the published robot spec, supported tools, and any capability examples."""
        result = self.call("robot_spec", {"refresh": True} if refresh else None)
        if result["isError"]:
            raise ValueError(result["value"]["error"])
        value = {key: item for key, item in result["value"].items()
                 if key not in {"skill_feedback_hint", "realtime_run_command"}}
        spec = value["spec"]
        value["repl_methods"] = self._repl_methods(spec)
        value["action_result_fields"] = ["before", "after", "feedback", "ego_image", "ee_residual", "reported_plan_residual"]
        return value

    def observe(self, *, request_id=None, **options):
        """Capture one observation using the public observe path."""
        return self._action("observe", options, request_id)

    @staticmethod
    def bound_result(reply):
        """Read an action tool's original receipt and images as an ActionResult, without a new observation."""
        receipt = reply["value"]
        if "status" not in receipt:
            raise ValueError("Expected a robot action or observation receipt")
        feedback = receipt.get("feedback", {})
        return ActionResult(receipt.get("tool", "action"), receipt["status"], receipt.get("request_id"), None,
                            receipt.get("observation"), None, feedback.get("episode"), feedback,
                            {"status": "unknown"}, receipt, None, tuple(reply.get("images", ())))

    def submit(self, action_type, actions, *, request_id=None, proposal_id=None, **options):
        """Submit native rows in the published order and units."""
        return self._action("submit", {**options, "action_type": action_type, "actions": actions}, request_id, proposal_id)

    def submit_named(self, commands, *, action_type="joint_position", reference=None, request_id=None, proposal_id=None, **options):
        """Update named channels while holding the remaining declared targets and modes."""
        arguments = {**options, "action_type": action_type, "commands": commands, "reference": reference}
        return self._action("submit_named", arguments, request_id, proposal_id)

    def reset(self, *, request_id=None, **options):
        """Request one native reset and return the reset observation when available."""
        return self._action("reset", options, request_id)

    def _action(self, operation, arguments, request_id, proposal_id=None):
        body = {"operation": operation, "arguments": arguments}
        if proposal_id is not None:
            body["proposal_id"] = proposal_id
        result = self.call("repl_action", body, call_id=request_id)
        reply = result["value"]
        action = ActionResult(operation, reply["status"], reply.get("request_id", request_id), reply.get("before"),
                              reply.get("after"), reply.get("before_episode"), reply.get("after_episode"),
                              reply.get("feedback", {}), reply.get("ee_residual", {"status": "unknown"}),
                              reply.get("receipt", reply), reply.get("ego_image"),
                              tuple(result["images"]))
        if self._display is not None and operation != "observe":
            if action.ego_image is None or action.after not in self._displayed:
                if action.ego_image is not None:
                    self._displayed.add(action.after)
                self._display(action)
        return action

    @staticmethod
    def relate(first, second, *, first_index=0, second_index=0):
        """Measure the displacement between two valid, same-capture metric points.

        Pass geometry values from pixel_to_world, stereo_triangulate, or grounded
        point candidates. The result describes geometry, with no contact inference.
        """
        points = []
        bases = []
        frames = []
        for value, index in ((first, first_index), (second, second_index)):
            try:
                if isinstance(value.get("value"), dict):
                    value = value["value"]
                frame, basis = value["frame"], value["basis"]
                point = np.asarray(value["points"][index], dtype=float)
                if (value["units"] != "m" or not isinstance(frame, str) or not frame or not basis.get("observation")
                        or type(index) is not int or index < 0 or point.shape != (3,) or not np.isfinite(point).all()
                        or ("valid" in value and value["valid"][index] is not True)):
                    raise ValueError
            except (AttributeError, IndexError, KeyError, TypeError, ValueError):
                return {"status": "unknown", "reason": "missing_metric_point_evidence"}
            points.append(point)
            bases.append(basis)
            frames.append(frame)
        if bases[0]["observation"] != bases[1]["observation"]:
            return {"status": "unknown", "reason": "different_observations"}
        if frames[0] != frames[1] or (frames[0] == "camera_cv" and bases[0].get("camera") != bases[1].get("camera")):
            return {"status": "unknown", "reason": "different_frames"}
        offset = points[1] - points[0]
        return {"status": "measured", "observation": bases[0]["observation"], "frame": frames[0],
                "offset_m": offset.tolist(), "distance_m": float(np.linalg.norm(offset))}

    def run_episode(self, script, *, params=None, inputs=(), compare_to=None):
        """Run a recorded controller and compare against an optional earlier run."""
        result = self.tools.run_episode(script, params=params, inputs=inputs, compare_to=compare_to,
                                        comparison_evidence=True)
        if "comparison" in result:
            result["comparison_summary"] = comparison_summary(result["comparison"])
        return result

    def record_measurements(self, run_id, measurements, *, compare_to=None):
        """Attach image-backed measurements to a recorded controller run."""
        result = self.tools.record_measurements(run_id, measurements, compare_to=compare_to, comparison_evidence=True)
        if "comparison" in result:
            result["comparison_summary"] = comparison_summary(result["comparison"])
        return result

    def compare_runs(self, run_id, *, compare_to):
        """Keep what changed in the program separate from what was measured."""
        comparison = self.tools.compare_runs(run_id, compare_to=compare_to, comparison_evidence=True)
        return {"parameter_changes": "unknown", "metrics": "unknown", "measurements": "unknown", **comparison,
                "comparison_summary": comparison_summary(comparison)}
