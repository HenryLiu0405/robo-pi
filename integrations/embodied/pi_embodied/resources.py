"""Per-trial evidence and file references shared by tools and EFE clients."""

from __future__ import annotations

import hashlib
import io
import json
import math
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
from threading import RLock
from uuid import uuid4

import numpy as np
from PIL import Image


def clean(value):
    if isinstance(value, dict):
        return {key: clean(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(item) for item in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, np.generic):
        return clean(value.item())
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def png(rgb):
    with io.BytesIO() as buffer:
        Image.fromarray(rgb).save(buffer, format="PNG")
        return buffer.getvalue()


class Resources:
    def __init__(self, directory: Path, workspace: Path):
        self.directory = directory.resolve()
        self.workspace = workspace.resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.index = self.directory / "resources.jsonl"
        self.records = {}
        self.lock = RLock()

    def save(self, data, name, *, codec=None, **meta):
        if isinstance(data, np.ndarray):
            with io.BytesIO() as buffer:
                np.save(buffer, data, allow_pickle=False)
                raw = buffer.getvalue()
            codec = "npy"
            meta = {**meta, "shape": list(data.shape), "dtype": str(data.dtype)}
        elif isinstance(data, bytes):
            raw = data
            codec = codec or "binary"
        else:
            raw = encode(data)
            codec = "json"
        suffix = {"jpeg": "jpg", "binary": "bin"}.get(codec, codec)
        if not suffix.isalnum():
            raise ValueError("Invalid resource codec")
        fields = {"name": name, "codec": codec, **meta}
        checksum = sha(raw)
        ident = "resource:" + sha(encode([checksum, fields]))
        path = self.directory / f"{checksum}.{suffix}"
        with self.lock:
            if ident in self.records:
                return self.records[ident]
            if not path.exists():
                staged = self.directory / f".{uuid4().hex}.tmp"
                staged.write_bytes(raw)
                staged.replace(path)
            record = {"id": ident, "path": str(path), "sha256": checksum, "bytes": len(raw), **fields}
            self.append(self.index, record)
            self.records[ident] = record
        return record

    def append(self, path, value):
        with self.lock, path.open("ab") as output:
            output.write(encode(clean(value)) + b"\n")

    def describe(self, value):
        ref = value.get("reference", value.get("id", value.get("path"))) if isinstance(value, dict) else value
        if isinstance(ref, str):
            with self.lock:
                return self.records.get(ref, {})
        return {}

    def path(self, value):
        record = self.describe(value)
        ref = record.get("path") or (value.get("path") if isinstance(value, dict) else value)
        if not isinstance(ref, str) or ref.startswith("resource:"):
            raise ValueError("Use a known resource ID or a file in the trial workspace")
        path = (self.workspace / ref).resolve()
        if not any(path.is_relative_to(root) for root in (self.workspace, self.directory)):
            raise ValueError("File must be in the trial workspace or resource directory")
        return path

    def load(self, value):
        if isinstance(value, (list, np.ndarray)):
            return value
        path = self.path(value)
        if path.suffix == ".npy":
            result = np.load(path, allow_pickle=False)
        elif path.suffix in {".png", ".jpg", ".jpeg"}:
            with Image.open(path) as image:
                result = np.asarray(image)
        elif path.suffix == ".json":
            result = json.loads(path.read_bytes())
        else:
            raise ValueError("Use a .npy array, JSON resource or image")
        pointer = value.get("pointer", "") if isinstance(value, dict) else ""
        if pointer:
            if not pointer.startswith("/"):
                raise ValueError("Resource pointer must be a JSON Pointer")
            for part in pointer[1:].split("/"):
                key = part.replace("~1", "/").replace("~0", "~")
                result = result[int(key) if isinstance(result, list) else key]
            if isinstance(result, dict) and self.describe(result):
                return self.load(result)
        return result

    def array(self, value, *, dtype=None):
        return np.asarray(self.load(value), dtype=dtype)


def export_observation(resources, observation, name=None):
    name = name if name is not None else observation["id"].split(":")[-1]
    if not name or name in {".", ".."} or Path(name).name != name or "\\" in name:
        raise ValueError("Export name must be a single directory name")
    exports = resources.workspace / "observation-exports"
    exports.mkdir(exist_ok=True)
    if not exports.resolve().is_relative_to(resources.workspace):
        raise ValueError("Export directory must be in the trial workspace")
    directory = exports / name
    sources, files = {}, {}
    for index, (channel, resource) in enumerate(observation["resources"].items()):
        source = resources.path(resource)
        label = channel.replace("/", "__").replace("\\", "__")
        files[channel] = f"{index}-{label}{source.suffix}"
        sources[channel] = source
    manifest = directory / "manifest.json"
    content = encode({
        "observation": observation["id"], "episode": observation["episode"], "spec": observation["spec"],
        "files": files, "metadata": "meta.json",
    })
    with resources.lock:
        if directory.is_symlink() or manifest.is_symlink():
            raise ValueError("Use an ordinary directory for the export")
        if directory.exists():
            if not manifest.is_file() or manifest.read_bytes() != content:
                raise ValueError("The export name is already in use for different contents")
        else:
            with TemporaryDirectory(dir=exports, prefix=".observation-") as staging:
                staged = Path(staging) / name
                staged.mkdir()
                for channel, filename in files.items():
                    copyfile(sources[channel], staged / filename)
                (staged / "meta.json").write_bytes(encode(observation["meta"]))
                (staged / "manifest.json").write_bytes(content)
                staged.rename(directory)
    return {"observation": observation["id"], "directory": str(directory), "manifest": str(manifest), "files": files}
