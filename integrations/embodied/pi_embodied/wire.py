"""HTTP and RCB1 transport for the public EFE protocol."""

from __future__ import annotations

from dataclasses import dataclass
import http.client
import json
import math
import struct
import time
from urllib.parse import urlsplit
import zlib

import numpy as np

from .resources import clean, encode


RCB1 = "application/x-rcb1"
JSON = "application/json"


class Deadline:
    def __init__(self, unix_seconds):
        if not math.isfinite(unix_seconds):
            raise ValueError("A trial needs a finite deadline")
        self.unix_seconds = unix_seconds
        self.end = time.monotonic() + (unix_seconds - time.time())

    def remaining(self, maximum=None):
        remaining = self.end - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Trial deadline expired")
        return remaining if maximum is None else min(remaining, maximum)


class LostResponse(RuntimeError):
    def __init__(self, cause, sent):
        super().__init__(f"{'No response after dispatch' if sent else 'Connection could not be opened'}: {cause}")
        self.sent = sent


@dataclass(frozen=True)
class Response:
    status: int
    content_type: str
    body: bytes


class Endpoint:
    def __init__(self, url, deadline):
        self.url = urlsplit(url)
        if (
            self.url.scheme not in {"http", "https"} or not self.url.hostname
            or self.url.username or self.url.password or self.url.query or self.url.fragment
        ):
            raise ValueError("Expected an HTTP(S) service address without credentials or a query")
        self.deadline = deadline

    def request(self, method, path, body=None, *, content_type=JSON, timeout=None):
        sent = False
        client = http.client.HTTPSConnection if self.url.scheme == "https" else http.client.HTTPConnection
        connect_limit = 5 if timeout is None else min(5, timeout)
        connection = client(self.url.hostname, self.url.port, timeout=self.deadline.remaining(connect_limit))
        try:
            connection.connect()
            sock = connection.sock
            sock.settimeout(self.deadline.remaining(timeout))
            sent = True
            connection.request(method, self.url.path.rstrip("/") + path, body, {"Content-Type": content_type})
            with connection.getresponse() as reply:
                parts = []
                # EFE also serves HTTP/1.0. Finishing the body can close the
                # socket immediately, so stop before setting another timeout.
                while not reply.isclosed():
                    sock.settimeout(self.deadline.remaining(timeout))
                    chunk = reply.read1(1024 * 1024)
                    if not chunk:
                        break
                    parts.append(chunk)
                if reply.length:
                    raise http.client.IncompleteRead(b"", reply.length)
                return Response(reply.status, reply.getheader("Content-Type", JSON), b"".join(parts))
        except (OSError, http.client.HTTPException) as error:
            raise LostResponse(error, sent) from error
        finally:
            connection.close()


def pack(meta, actions=None):
    raw, parts = b"", []
    if actions is not None:
        actions = np.ascontiguousarray(actions)
        raw = actions.tobytes()
        parts = [{"name": "actions", "kind": "array", "len": len(raw),
                  "shape": list(actions.shape), "dtype": str(actions.dtype)}]
    header = encode({"v": 1, "meta": meta, "parts": parts})
    return b"RCB1" + struct.pack("<I", len(header)) + header + raw


def unpack(raw, *, arrays=True):
    if raw[:4] != b"RCB1":
        data = clean(json.loads(raw))
        if not isinstance(data, dict):
            raise ValueError("The EFE service must return an object or RCB1 frame")
        return data, {}
    if len(raw) < 8:
        raise ValueError("Truncated RCB1 header")
    length, = struct.unpack_from("<I", raw, 4)
    offset = length + 8
    header = json.loads(raw[8:offset])
    if header.get("v") != 1 or not isinstance(header.get("meta"), dict) or not isinstance(header.get("parts"), list):
        raise ValueError("Invalid RCB1 header")
    parts = {}
    for part in header["parts"]:
        size, name, kind = part["len"], part["name"], part["kind"]
        if type(size) is not int or size < 0 or offset + size > len(raw) or name in parts:
            raise ValueError("Invalid RCB1 part length or name")
        if arrays:
            blob = memoryview(raw)[offset:offset + size]
            if kind == "array":
                dtype = np.dtype(part["dtype"])
                if dtype.kind not in "biuf" or math.prod(part["shape"]) * dtype.itemsize != size:
                    raise ValueError("Invalid RCB1 numeric array")
                data = np.frombuffer(blob, dtype).reshape(part["shape"])
            elif name.startswith("depth_frames/") and part.get("codec") == "zlib":
                count = math.prod(part["shape"])
                decoded = zlib.decompressobj()
                payload = decoded.decompress(blob, count * 2 + 1)
                if not decoded.eof or len(payload) != count * 2:
                    raise ValueError("Invalid compressed depth frames")
                name = "depth/" + name.split("/", 1)[1]
                data = np.frombuffer(payload, "<u2").reshape(part["shape"]).astype(np.float32) / 1000
                kind = "array"
            else:
                data = bytes(blob)
            parts[name] = (kind, data)
        offset += size
    if offset != len(raw):
        raise ValueError("Unexpected trailing bytes in RCB1 frame")
    return clean(header["meta"]), parts
