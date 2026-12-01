"""Load the trial's skills on demand and confirm delivery on the provider wire."""

from hashlib import sha256
import re
from threading import Lock

from .method_feedback import world_pose_interface


REQUIRED = "required_before_first_action"
READING_MODES = (REQUIRED, "on_demand", "off")

INDEX_ENTRY = re.compile(r"^- \[.*?\]\((\d\d-([a-z0-9-]+)\.md)\) — (.+)$", re.MULTILINE)
CODE = re.compile(r"^```python\n(.*?)^```", re.MULTILINE | re.DOTALL)
SHARED = ("surface_centres", "executed_sample", "unique_patch", "marker_points")
FIRST_ACTION = ("Choose a method with read_method(name) and end the Python cell. "
                "Submit the action in a new model turn after receiving its full text.")


class MethodRequired(ValueError):
    pass


def render_method(body, spec):
    """Reuse the method's decisions, adapting its executable examples to public capabilities."""
    examples = CODE.findall(body)
    code = "\n".join(examples)
    # The two-hand height trim also edits Cartesian columns despite taking a variable action_type.
    cartesian = 'submit("ee_pose",' in code or "row[list(left_xyz)]" in code
    actions = spec.get("action_types", {})
    interface = world_pose_interface(spec) if cartesian else None
    requirements = ["Use `tools = r.tools` with the task's native Robot, or `tools = robot` in the REPL. "
                    "Pass the saved native Result or tool ActionResult to the measurement tools. "
                    "Choose camera names, channels, units, and measured inputs from this trial."]
    unavailable = None
    if cartesian:
        if interface == "ee_pose":
            requirements.append("The waypoint rows below use this interface's absolute world-frame EE layout. "
                                "Check XYZ units, quaternion order, and grasp columns in the public spec.")
        elif interface == "joint_position":
            requirements.append("All Cartesian rows in this example are intermediate world-metre waypoints. "
                                "Bind joint_rows_for_pose to your program's verified waypoint-to-joint routine "
                                "(using tools.solve_ik if declared and its result is valid). Supply the same "
                                "waypoint layout, transforms, orientation order, and grip to that routine. "
                                "It returns complete native joint rows without submitting. Without this conversion, "
                                "use the measurement and inspect the result before moving.")
        else:
            unavailable = "This interface has no compatible absolute world-pose or joint-target backend."
    elif 'submit("joint_position"' in code and not isinstance(actions.get("joint_position"), dict):
        unavailable = "This example needs a declared joint_position layout and the indicated body measurements."
    elif 'submit("skill"' in code and not isinstance(actions.get("skill"), dict):
        unavailable = "This example needs a public skill action with the named body readings."
    elif "desired_start_tick" in code and not (spec.get("timing") or {}).get("realtime"):
        unavailable = "The scheduling example needs a realtime step clock and scheduled joint actions."
    elif "submit(action_type," in code:
        requirements.append("Each prepared row must already use the full layout and units of its declared action_type.")
    if unavailable:
        requirements.append(unavailable + " The motion cell is shown as a reference. Inspect the bound view or "
                            "proprioception and use the decision with a verified native primitive.")
    imports = sorted(name for name in SHARED if re.search(rf"\b{name}\(", code))

    def adapt(match):
        source = match[1]
        for name in SHARED:
            source = re.sub(rf"^def {name}\(.*?(?=^\S|\Z)", "", source, flags=re.MULTILINE | re.DOTALL)
        source = re.sub(r"\brobot\b", "tools", source)
        for name in ("executed_sample", "unique_patch", "marker_points"):
            source = source.replace(name + "(", name + "(tools, ")
        if cartesian:
            source = source.replace('tools.submit("ee_pose", ', "send_pose(").replace(
                "tools.submit(action_type, ", "send_pose(")
        source = source.replace("observation=receipt.observation_id", "observation=receipt")
        source = source.replace("observation=capture.observation_id", "observation=capture")
        if not source.strip() or source.strip() == "import numpy as np":
            return ""
        lang = "text" if unavailable and "# Feedback cell" in source else "python"
        return f"```{lang}\n{source.rstrip()}\n```"

    heading, _, rest = body.partition("\n")
    setup = ["tools = robot  # or tools = r.tools for the native client"]
    if imports:
        setup.append("from pi_embodied.method_feedback import " + ", ".join(imports))
    if cartesian and interface:
        setup.append("from pi_embodied.method_feedback import world_pose_sender")
        setup.append("send_pose = world_pose_sender(tools" + (
            ", joint_rows_for_pose=joint_rows_for_pose)" if interface == "joint_position" else ")"))
    rendered = (heading + "\n\n" + "\n\n".join(requirements) + "\n\n```python\n" + "\n".join(setup)
                + "\n```\n" + CODE.sub(adapt, rest))
    if "def follow_residuals(" in code:
        rendered += """
## Use two existing native or tool results

When the lift already ran, bind `before` and `after` to its original captures. With verified world-metre
TCP fields, patches, and the same wrist orientation, choose the next prepared row from their measured drift.

```python
from pi_embodied.method_feedback import lift_evidence

check = lift_evidence(tools, before, after, camera, bands, tcp_fields, up, min_rise_m, patch_pixels)
if check["status"] == "measured" and not after.feedback.get("done"):
    row = carry_row if max(check["follow_error_m"]) <= slip_limit_m else lower_row
    tools.submit(action_type, row, cameras=[camera])
elif after.images:
    show(after.images[0])
```
"""
    return rendered


def packaged_method_files(library):
    entries = sorted(library.glob("*/SKILL.md"))
    methods = {}
    for entry in entries:
        for filename, slug, condition in INDEX_ENTRY.findall(entry.read_text()):
            if slug in methods:
                raise ValueError(f"Duplicate general method {slug}")
            methods[slug] = (entry.parent / filename, condition)
    return methods


def select_methods(library, base, external, *, include=(), exclude=(), replace=(), reading=REQUIRED):
    """Resolve official group/method selectors and named external bundles before starting Pi."""
    if base not in ("on", "off") or reading not in READING_MODES:
        raise ValueError("Invalid general skills or skill reading mode")
    catalog = packaged_method_files(library) if library is not None else {}
    groups = {}
    for name, (path, _) in catalog.items():
        groups.setdefault(path.parent.name, set()).add(name)

    def expand(names, known):
        selected = set()
        for name in names:
            if name not in known and name not in groups:
                raise ValueError(f"Unknown skill or group {name!r}")
            selected.update(groups.get(name, {name}))
        return selected

    names = (set(catalog) if base == "on" else set()) | expand(include, catalog)
    bundled = {item.name: item for item in external}
    for name in bundled:
        collision = name in names or bool(groups.get(name, set()) & names)
        if collision and name not in replace:
            raise ValueError(f"Duplicate skill or method name {name!r}. Select --replace-skill explicitly.")
        if name in replace:
            names.difference_update(groups.get(name, {name}))
    removed = expand(exclude, catalog.keys() | bundled.keys())
    if reading == "off":
        return {}, []
    packaged = {name: item for name, item in catalog.items() if name in names - removed}
    external = [item for item in external if item.name not in removed and item.name not in exclude]
    if reading == REQUIRED and not (packaged or any(not item.disable_model_invocation for item in external)):
        raise ValueError(f"{REQUIRED} needs at least one readable skill. Select a skill or change --skill-reading.")
    return packaged, external


def skill_inventory(packaged, external):
    return ([{"name": name, "group": path.parent.name, "source": "official",
              "version": sha256(path.read_bytes()).hexdigest()} for name, (path, _) in packaged.items()]
            + [{"name": item.name, "source": "external", "version": item.sha256}
               for item in external if not item.disable_model_invocation])


class MethodRelease:
    def __init__(self, library, spec, external_skills=(), *, packaged=None, skill_root=None):
        self.index, self.bodies = {}, {}
        if packaged is None:
            packaged = packaged_method_files(library) if library is not None else {}
        for slug, (file, condition) in packaged.items():
            self.index[slug] = condition
            self.bodies[slug] = render_method(file.read_text(), spec)
        for skill in external_skills:
            if skill.disable_model_invocation:
                continue
            if skill.name in self.index:
                raise ValueError(f"Duplicate skill or method name {skill.name!r}")
            self.index[skill.name] = skill.description
            entry = skill.path(skill_root)
            body = entry.read_bytes().decode("utf-8")
            self.bodies[skill.name] = f"Skill directory: {entry.parent}\n\n{body}"
        self.pending = {}
        self.delivered = False
        self.lock = Lock()

    def blocks(self, call_id, names):
        bodies = [self.bodies[name] for name in names]
        if bodies and call_id:
            with self.lock:
                self.pending[call_id.split("|", 1)[0]] = tuple(names)
        return bodies

    def confirm(self, payload):
        """Only accept a full selected method in an actual Python tool result."""
        delivered = []
        with self.lock:
            if not self.pending:
                return delivered
            for ident, output in tool_outputs(payload):
                for call_id, names in list(self.pending.items()):
                    if ident is not None and ident != call_id:
                        continue
                    # Gemini can omit call IDs. Pi places this marker next to the independent method text blocks.
                    if f"Method selection {call_id}\n" not in output:
                        continue
                    for name in names:
                        body = self.bodies[name]
                        if body in output:
                            delivered.append({"method": name, "call_id": call_id,
                                              "sha256": sha256(body.encode()).hexdigest()})
                    matched = {item["method"] for item in delivered if item["call_id"] == call_id}
                    if matched:
                        self.delivered = True
                        remaining = tuple(n for n in names if n not in matched)
                        if remaining:
                            self.pending[call_id] = remaining
                        else:
                            del self.pending[call_id]
        return delivered


def tool_outputs(payload):
    for item in payload.get("input", []):
        if item.get("type") in {"function_call_output", "custom_tool_call_output"}:
            output = item.get("output", "")
            if isinstance(output, list):
                output = "\n".join(p["text"] for p in output if p.get("type") == "input_text")
            if isinstance(output, str):
                yield item.get("call_id"), output
    for message in payload.get("contents", []):
        for part in message.get("parts", []):
            response = part.get("functionResponse", {})
            if response.get("name") == "python":
                data = response.get("response", {})
                yield response.get("id"), data.get("output") or data.get("error") or ""
