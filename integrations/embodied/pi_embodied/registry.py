"""Trial-local Tool registration for packaged functions and developer bundles."""

from dataclasses import dataclass
from functools import lru_cache, partial
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
from inspect import getsourcefile
from pathlib import Path
import re
import sys
from typing import Callable
from uuid import uuid4

from jsonschema import Draft202012Validator

from .external_skills import bundle_digest, copy_bundle


TOOL_MOUNT = Path("/opt/pi-embodied-tools")
# The public Python facade owns these names. Registered names are also available as robot.<name>(...).
FACADE = {"brief", "help", "call", "tools", "capabilities", "bound_result", "observation_id", "relate",
          "observe", "submit", "submit_named", "reset", "run_episode", "record_measurements", "compare_runs",
          "repl_action"}


@dataclass(frozen=True)
class Tool:
    name: str
    description: str
    input_schema: dict
    handler: Callable
    requires: tuple[str, ...] = ()
    version: str | None = None


@dataclass(frozen=True)
class ToolBundle:
    name: str
    sha256: str

    def __post_init__(self):
        if self.name in {"", ".", ".."} or Path(self.name).name != self.name:
            raise ValueError("Use a directory name for the tool bundle")


def stage_tools(directories, destination):
    destination.mkdir(mode=0o755)
    destination.chmod(0o755)
    bundles = []
    for directory in directories:
        source = Path(directory).expanduser().resolve(strict=True)
        target = destination / source.name
        if target.exists():
            raise ValueError(f"Duplicate tool bundle {source.name!r}")
        bundles.append(ToolBundle(source.name, copy_bundle(source, target, "tools.py")))
    return bundles


@lru_cache(maxsize=1)
def official_version():
    # Source distributions and developer checkouts have the same content identity.
    digest = sha256()
    for path in sorted(Path(__file__).parent.glob("*.py")):
        digest.update(path.name.encode() + b"\0" + sha256(path.read_bytes()).digest())
    return digest.hexdigest()


class ToolRegistry:
    """Register one Tool per name, resolve explicit replacements, then use the same entries for dispatch and help."""

    def __init__(self, *, replace=()):
        self.entries = {}
        self.identities = {}
        self.validators = {}
        self.replace = set(replace)
        self.replaced = set()

    def register(self, tool, *, source="local", digest=None):
        if not isinstance(tool, Tool) or not re.fullmatch(r"[a-z][a-z0-9_]*", tool.name) or tool.name in FACADE:
            raise ValueError(f"Invalid or reserved tool name {getattr(tool, 'name', None)!r}")
        if not tool.description.strip() or not callable(tool.handler):
            raise ValueError(f"{tool.name} needs a description and a callable handler")
        if source == "local" and digest is None:
            file = getsourcefile(tool.handler) if hasattr(tool.handler, "__code__") else None
            if file and Path(file).is_file():
                digest = sha256(Path(file).read_bytes()).hexdigest()
            elif not tool.version:
                raise ValueError("Supply a version for an in-memory tool handler")
        if tool.input_schema.get("type") != "object":
            raise ValueError(f"{tool.name} requires an object input schema")
        if isinstance(tool.requires, str) or not all(isinstance(name, str) for name in tool.requires):
            raise ValueError(f"Invalid capability requirements for {tool.name}")
        if tool.name in self.entries:
            if tool.name not in self.replace or tool.name in self.replaced:
                raise ValueError(f"Duplicate tool {tool.name!r}. Use --replace-tool NAME for an intentional override.")
            self.replaced.add(tool.name)
        if source != "official":
            Draft202012Validator.check_schema(tool.input_schema)
        self.entries[tool.name] = tool
        self.validators[tool.name] = Draft202012Validator(tool.input_schema)
        self.identities[tool.name] = {"name": tool.name, "source": source, "version": tool.version or digest,
                                      "sha256": digest, "requires": list(tool.requires)}

    def load(self, bundles, root=None):
        root = TOOL_MOUNT if root is None else Path(root)
        for bundle in bundles:
            directory = root / bundle.name
            if bundle_digest(directory) != bundle.sha256:
                raise ValueError(f"Tool bundle {bundle.name!r} differs from the prepared bundle")
            # A separate package namespace lets bundles use relative imports and per-trial model state.
            name = "_pi_embodied_tool_" + uuid4().hex
            spec = spec_from_file_location(name, directory / "tools.py", submodule_search_locations=[str(directory)])
            module = module_from_spec(spec)
            sys.modules[name] = module
            spec.loader.exec_module(module)
            module.register(partial(self.register, source="external:" + bundle.name, digest=bundle.sha256))

    def finish(self, exclude):
        missing = (self.replace - self.replaced) | (set(exclude) - self.entries.keys())
        if missing:
            raise ValueError(f"Unknown tool selection or missing same-name replacement: {sorted(missing)}")
        for name in set(exclude):
            del self.entries[name], self.identities[name], self.validators[name]


class ToolContext:
    """Read saved evidence and invoke selected tools, including the shared EFE action service."""

    def __init__(self, service, name, call_id, scope):
        self._service = service
        self.name = name
        self.call_id = call_id
        self._scope = scope
        self._children = 0
        self.blocked = None

    @property
    def spec(self):
        return self._service.robot.spec or {}

    def remaining(self):
        return self._service.robot.deadline.remaining()

    def observation(self, reference):
        return self._service.robot.saved(reference)

    def array(self, reference):
        return self._service.resources.array(reference)

    def call(self, name, arguments):
        """Forward a named call through validation, capabilities, the first-action gate and receipt tracking."""
        self._children += 1
        result = self._service.call(name, arguments, f"{self.call_id}.{self._children}",
                                    scope=self._scope, parent=self.call_id)
        value = result["value"]
        receipt = value.get("receipt", value) if isinstance(value, dict) else None
        if isinstance(receipt, dict) and receipt.get("http_status") == 428:
            self.blocked = result
        return result
