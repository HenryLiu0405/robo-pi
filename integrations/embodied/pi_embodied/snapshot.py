"""Verified controller inputs for an independent Harbor regression trial."""

from dataclasses import dataclass
import json
from pathlib import Path
import re

from .resources import sha


BASELINE = Path("/opt/pi-embodied-baseline/manifest.json")
TRIAL_KINDS = ("regression", "evaluation")


@dataclass(frozen=True)
class Snapshot:
    manifest: Path
    digest: str
    script: str
    params: str | None
    inputs: tuple[str, ...]
    hashes: dict[str, str]

    @classmethod
    def read(cls, manifest, expected_digest=None):
        manifest = Path(manifest)
        raw = manifest.read_bytes()
        digest = sha(raw)
        if expected_digest is not None and digest != expected_digest:
            raise ValueError("Controller snapshot manifest hash differs from the prepared trial")
        data = json.loads(raw)
        if not isinstance(data, dict) or not isinstance(data.get("inputs", []), list):
            raise ValueError("Expected a snapshot manifest with script, optional params, inputs and sha256")
        script, params, inputs = data.get("script"), data.get("params"), tuple(data.get("inputs", []))
        names = [script, *inputs, *([params] if params is not None else [])]
        if (any(not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]*", name)
                or name in {manifest.name, BASELINE.name} for name in names) or len(set(names)) != len(names)):
            raise ValueError("Snapshot files must use distinct local filenames")
        hashes = data.get("sha256")
        if (not isinstance(hashes, dict) or hashes.keys() != set(names)
                or any(not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{64}", value)
                       for value in hashes.values())):
            raise ValueError("Provide one SHA-256 for each snapshot file")
        return cls(manifest.resolve(), digest, script, params, inputs, hashes)

    def verified_contents(self):
        contents = {}
        for name, expected in self.hashes.items():
            path = self.manifest.parent / name
            if path.is_symlink() or not path.is_file():
                raise ValueError(f"Missing regular snapshot file {name}")
            contents[name] = path.read_bytes()
            if sha(contents[name]) != expected:
                raise ValueError(f"Controller snapshot file hash differs for {name}")
        return contents

    def stage(self, directory):
        raw = self.manifest.read_bytes()
        if sha(raw) != self.digest:
            raise ValueError("Controller snapshot manifest changed during preparation")
        contents = {BASELINE.name: raw, **self.verified_contents()}
        directory.mkdir()
        for name, content in contents.items():
            path = directory / name
            path.write_bytes(content)
            path.chmod(0o444)
