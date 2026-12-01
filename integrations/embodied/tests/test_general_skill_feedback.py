"""Execute the published cells against EFE's test HTTP interface and inspect native requests."""

import ast
from hashlib import sha256
import json
from pathlib import Path
import re

import pytest

from pi_embodied.repl import PythonKernel
from pi_embodied.repl_bridge import CellReceipts
from pi_embodied.repl_methods import render_method
from pi_embodied.servers import listen, tools_handler

from skill_cases_alignment_controls import CASES as ALIGNMENT
from skill_cases_navigation_body import CASES as NAVIGATION
from skill_cases_perception_grasp import CASES as PERCEPTION
from skill_cases_material_sequences import CASES as MATERIAL


ROOT = Path(__file__).resolve().parents[1]
METHODS = {int(path.name[:2]): path for path in (ROOT / "skills/general").glob("*/*[0-9]-*.md")}
CASES = {**PERCEPTION, **ALIGNMENT, **MATERIAL, **NAVIGATION}


def test_local_skill_snapshot():
    library = ROOT / "skills/general"
    manifest = library / "SNAPSHOT.json"
    snapshot = json.loads(manifest.read_text())
    paths = sorted(p for p in library.rglob("*") if p.is_file() and p != manifest)
    assert [p.relative_to(library).as_posix() for p in paths] == sorted(snapshot["files"])
    assert len(list(library.glob("*/SKILL.md"))) == snapshot["entries"] == 8
    assert len(METHODS) == snapshot["methods"] == 35
    digest = sha256()
    for path in paths:
        name = path.relative_to(library).as_posix()
        content = sha256(path.read_bytes())
        assert content.hexdigest() == snapshot["files"][name]["migrated_sha256"], name
        digest.update(name.encode() + b"\0" + content.digest())
    assert digest.hexdigest() == snapshot["migrated_sha256"]


def examples(number, spec=None):
    body = METHODS[number].read_text()
    if spec is not None:
        body = render_method(body, spec)
    blocks = re.findall(r"^```python\n(.*?)^```[ \t]*$", body, re.MULTILINE | re.DOTALL)
    cell, = [block for block in blocks if block.startswith("# Feedback cell")]
    helpers = []
    for block in blocks:
        if block.startswith("tools = robot"):
            helpers.append(block)
        elif block == cell:
            continue
        else:
            statements = ast.parse(block).body
            if any(isinstance(stmt, ast.FunctionDef) for stmt in statements):
                assert all(isinstance(stmt, (ast.FunctionDef, ast.Import, ast.ImportFrom)) for stmt in statements)
                helpers.append(block)
    return helpers, cell


def commands(calls):
    # Compare actual control and sensing requests. Operation IDs and timeouts differ between isolated trials.
    transient = {"operation_id", "request_id", "request_deadline_unix_s", "timeout_s", "note"}
    return [(path, {k: v for k, v in (data or {}).items() if k not in transient},
             rows.tolist() if rows is not None else None)
            for path, data, rows in calls if path in {"/observe", "/submit", "/reset", "/finish"}]


@pytest.mark.parametrize("number", range(1, 36), ids=lambda n: f"{n:02}")
@pytest.mark.parametrize("release", ["native", "repl"])
def test_feedback_changes_next_request(number, release, efe, tmp_path):
    assert set(CASES) == set(METHODS) == set(range(1, 36))
    traces = []
    bindings = []

    def run_skill(number, *, setup="", configure=None, cameras=2, mode="standard", protocol="eai-standard/2.4", helpers=()):
        workspace = tmp_path / f"variant-{len(traces)}"
        workspace.mkdir()
        with efe(protocol=protocol, mode=mode, cameras=cameras, directory=workspace, repl=True) as (sim, robot, tools, _):
            if configure is not None:
                configure(sim)
            if release == "repl" and "ee_pose" in sim.spec["action_types"]:
                sim.spec["action_types"]["ee_pose"].setdefault("frame", "absolute world frame")
            robot.wait_ready()
            receipts = CellReceipts()
            with listen(tools_handler(tools, "test", receipts=receipts)) as url:
                env = {"PI_EMBODIED_TOOLS_URL": url, "PI_EMBODIED_TOOLS_TOKEN": "test", "PYTHONPATH": str(ROOT)}
                kernel = PythonKernel(workspace, env, robot.deadline, robot.resources, max_images=20, receipts=receipts)
                try:
                    definitions = []
                    for source in ((*helpers, number) if release == "native" else (number,)):
                        functions, cell = examples(source, sim.spec if release == "repl" else None)
                        definitions.extend(functions)
                    prelude = "\n\n".join([*definitions, setup]).strip()
                    if prelude:
                        initial = kernel.run(prelude)
                        assert not initial["isError"], initial["modelText"]
                    start = len(sim.calls)
                    result = kernel.run(cell)
                    assert not result["isError"], result["modelText"]
                    assert not result["value"].get("display_errors"), result["value"].get("display_errors")
                    assert all(action["status"] in {"completed", "scheduled"} for action in result["value"]["actions"]), result["modelText"]
                    calls = [entry for entry in sim.calls[start:] if entry[0] != "/spec"]
                    traces.append(commands(calls))
                    bindings.append((prelude, cell, helpers, cameras, mode, protocol))
                    return calls
                finally:
                    kernel.close()

    CASES[number](number, run_skill)
    assert len(traces) >= 2
    assert all(binding == bindings[0] for binding in bindings)
    assert traces[0] and all(trace and trace[0] == traces[0][0] for trace in traces)
    assert len({json.dumps(trace, sort_keys=True) for trace in traces}) >= 2, "Feedback left the next requests identical"
