"""Run a cell on recorded input with the same kernel, discovery and Tool service used by Pi."""

from pathlib import Path
import secrets
import shutil
import sys
from tempfile import TemporaryDirectory
import time

from .registry import stage_tools
from .repl import PythonKernel
from .repl_bridge import CellReceipts
from .resources import Resources, encode
from .robot import Robot
from .servers import listen, tools_handler
from .tools import Tools
from .trial import ROOT, process_environment
from .wire import Deadline


def recorded_cell(code, recording, directories, output):
    workspace = output / "workspace"
    workspace.mkdir(parents=True)
    shutil.copyfile(recording, workspace / "observation.json")
    resources = Resources(output / "resources", workspace)
    deadline = Deadline(time.time() + 120)
    bundles = stage_tools(directories, output / "tools")
    tools = Tools(Robot(None, deadline, resources), repl=True, bundles=bundles, bundle_root=output / "tools")
    (output / "tools.json").write_bytes(encode(tools.inventory()))
    token = secrets.token_urlsafe(24)
    receipts = CellReceipts()
    with listen(tools_handler(tools, token, receipts=receipts)) as address:
        env = process_environment(ROOT, output / "pi", workspace)
        env.update(PI_EMBODIED_TOOLS_URL=address, PI_EMBODIED_TOOLS_TOKEN=token)
        kernel = PythonKernel(workspace, env, deadline, resources, receipts=receipts, max_images=20)
        try:
            reply = kernel.run(code)
            print(reply["modelText"])
            # A Tool can return an error even when the Python cell completes normally.
            calls = reply["value"].get("robotics_tools", {})
            failed = [name for name, counts in calls.items() if counts["errors"]]
            for name in failed:
                print(f"Tool {name!r} failed. See robot.help({name!r}) for inputs and print the call's value for details.",
                      file=sys.stderr)
            return int(reply["isError"] or bool(failed))
        finally:
            kernel.close()


def local(args):
    if args.output:
        args.output.mkdir(parents=True, exist_ok=False)
        return recorded_cell(args.code, args.observation, args.tool, args.output)
    with TemporaryDirectory() as tmp:
        return recorded_cell(args.code, args.observation, args.tool, Path(tmp))
