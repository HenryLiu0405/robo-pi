#!/usr/bin/env python3
"""Trim a Robo-Pi (pi-embodied) Harbor trial into a TUI fixture, the way the bundled c3_3a fixture was made.

Usage: make-fixture.py SOURCE_TRIAL FIXTURE_DIR [--cameras cam_head,cam_left_wrist] [--quality 75] [--max-width 640]

SOURCE_TRIAL is a Harbor trial directory (holding agent/pi-embodied/ and verifier/). FIXTURE_DIR is created.
What is kept, following fixtures/trials/c3_3a-retrieve-meat/README.md:
- harness-result.json (sessions path made relative), model-requests.jsonl (token counts per request only),
  rpc-events.jsonl (already only event types, tool names and usage).
- resources/repl-cells.jsonl without image_refs / output_files, text fields cut at 2000 characters.
- resources/receipts.jsonl without the `resources` map; receipt_index made relative.
- resources/observations.jsonl with id, request_id, episode, captured_at, images and the measured part of meta.
- Camera frames of the chosen cameras only, re-encoded as JPEG (scaled to --max-width if wider), renamed by the
  SHA-256 of the JPEG bytes; every reference in observations, receipts and resources.jsonl points at the new name.
  resources.jsonl keeps only the rows of the kept frames. Raw arrays (*.npy, *.rcb1) and repl-cells/ are dropped.
- sessions/*.jsonl derived from Pi's session: assistant thinking, text and python code with timestamps, tool results
  without content. System prompt, task prompt, provider signatures and usage are removed.
- verifier/reward.json and reward.txt.
"""
import argparse
import hashlib
import io
import json
import os
import shutil
import sys

from PIL import Image

META_KEYS = ("proprio", "control_steps", "done", "ok", "reason", "sim_time_s", "time_s")
TEXT_CUT = 2000


def rows(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def write_rows(path, items):
    with open(path, "w", encoding="utf-8") as f:
        for item in items:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source")
    ap.add_argument("fixture")
    ap.add_argument("--cameras", default="cam_head")
    ap.add_argument("--quality", type=int, default=75)
    ap.add_argument("--max-width", type=int, default=640)
    a = ap.parse_args()
    cameras = set(a.cameras.split(","))

    ev = os.path.join(a.source, "agent", "pi-embodied")
    out = os.path.join(a.fixture, "agent", "pi-embodied")
    res_in = os.path.join(ev, "resources")
    res_out = os.path.join(out, "resources")
    os.makedirs(res_out, exist_ok=True)
    os.makedirs(os.path.join(out, "sessions"), exist_ok=True)
    os.makedirs(os.path.join(a.fixture, "verifier"), exist_ok=True)

    # harness-result.json
    harness = json.load(open(os.path.join(ev, "harness-result.json")))
    harness["sessions"] = "sessions"
    json.dump(harness, open(os.path.join(out, "harness-result.json"), "w"), ensure_ascii=False)

    # model-requests.jsonl: token counts only
    keep = ("attempt", "elapsed_seconds", "model", "usage")
    write_rows(os.path.join(out, "model-requests.jsonl"),
               [{k: r[k] for k in keep if k in r} for r in rows(os.path.join(ev, "model-requests.jsonl"))])

    # rpc-events.jsonl: event type, tool name, usage; nothing else is in it
    rpc = os.path.join(ev, "rpc-events.jsonl")
    if os.path.exists(rpc):
        shutil.copyfile(rpc, os.path.join(out, "rpc-events.jsonl"))

    # Frames: convert once per source file, keyed by its basename
    converted = {}
    total_bytes = 0

    def convert(ref):
        """Rewrite one image reference in place; return False if its camera is not kept."""
        if ref.get("camera") not in cameras:
            return False
        name = os.path.basename(ref["path"])
        if name not in converted:
            im = Image.open(os.path.join(res_in, name)).convert("RGB")
            if im.width > a.max_width:
                im = im.resize((a.max_width, round(im.height * a.max_width / im.width)), Image.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, "JPEG", quality=a.quality, optimize=True)
            data = buf.getvalue()
            sha = hashlib.sha256(data).hexdigest()
            with open(os.path.join(res_out, sha + ".jpg"), "wb") as f:
                f.write(data)
            converted[name] = (sha, len(data))
        sha, n = converted[name]
        ref["path"] = "resources/" + sha + ".jpg"
        ref["mimeType"] = "image/jpeg"
        return True

    # observations.jsonl
    obs_out = []
    for o in rows(os.path.join(res_in, "observations.jsonl")):
        images = [i for i in o.get("images", []) if convert(i)]
        meta = o.get("meta") or {}
        obs_out.append({
            "id": o["id"], "request_id": o.get("request_id"), "episode": o.get("episode"),
            "captured_at": o.get("captured_at"), "images": images,
            "meta": {k: meta[k] for k in META_KEYS if k in meta},
        })
    write_rows(os.path.join(res_out, "observations.jsonl"), obs_out)

    # receipts.jsonl
    rc_out = []
    for r in rows(os.path.join(res_in, "receipts.jsonl")):
        r = {k: v for k, v in r.items() if k != "resources"}
        if isinstance(r.get("images"), list):
            r["images"] = [i for i in r["images"] if convert(i)]
        if isinstance(r.get("receipt_index"), str):
            r["receipt_index"] = "resources/receipts.jsonl"
        rc_out.append(r)
    write_rows(os.path.join(res_out, "receipts.jsonl"), rc_out)

    # resources.jsonl: only the kept frames
    rs_out = []
    for r in rows(os.path.join(res_in, "resources.jsonl")):
        name = os.path.basename(r.get("path") or "")
        if r.get("camera") in cameras and name in converted and r.get("name", "").startswith("image/"):
            sha, n = converted[name]
            r = dict(r, path="resources/" + sha + ".jpg", bytes=n, sha256=sha, codec="jpeg")
            rs_out.append(r)
    write_rows(os.path.join(res_out, "resources.jsonl"), rs_out)

    # repl-cells.jsonl
    cells_out = []
    for c in rows(os.path.join(res_in, "repl-cells.jsonl")):
        c = {k: v for k, v in c.items() if k not in ("image_refs", "output_files")}
        for k in ("stdout", "stderr", "error"):
            if isinstance(c.get(k), str) and len(c[k]) > TEXT_CUT:
                c[k] = c[k][:TEXT_CUT]
        cells_out.append(c)
    write_rows(os.path.join(res_out, "repl-cells.jsonl"), cells_out)

    # sessions: derived
    sessions = sorted(n for n in os.listdir(os.path.join(ev, "sessions")) if n.endswith(".jsonl"))
    for name in sessions:
        derived = []
        for e in rows(os.path.join(ev, "sessions", name)):
            if e.get("type") != "message":
                derived.append(e)
                continue
            m = e.get("message") or {}
            role = m.get("role")
            if role == "assistant":
                content = []
                for p in m.get("content", []):
                    t = p.get("type")
                    if t == "thinking":
                        content.append({"type": "thinking", "thinking": p.get("thinking", "")})
                    elif t == "text":
                        content.append({"type": "text", "text": p.get("text", "")})
                    elif t == "toolCall":
                        content.append({"type": "toolCall", "id": p.get("id"), "name": p.get("name"),
                                        "arguments": p.get("arguments")})
                msg = {"role": "assistant", "content": content}
                for k in ("model", "stopReason", "timestamp"):
                    if k in m:
                        msg[k] = m[k]
                derived.append({"type": "message", "id": e.get("id"), "parentId": e.get("parentId"),
                                "timestamp": e.get("timestamp"), "message": msg})
            elif role == "toolResult":
                msg = {"role": "toolResult", "content": []}
                for k in ("isError", "timestamp", "toolCallId", "toolName"):
                    if k in m:
                        msg[k] = m[k]
                derived.append({"type": "message", "id": e.get("id"), "parentId": e.get("parentId"),
                                "timestamp": e.get("timestamp"), "message": msg})
            # system and user messages (system prompt, task prompt) are dropped
        write_rows(os.path.join(out, "sessions", name), derived)

    # verifier
    for n in ("reward.json", "reward.txt"):
        src = os.path.join(a.source, "verifier", n)
        if os.path.exists(src):
            shutil.copyfile(src, os.path.join(a.fixture, "verifier", n))

    total = sum(n for _, n in converted.values())
    print("frames: %d files, %d bytes, cameras %s" % (len(converted), total, sorted(cameras)))
    print("observations %d, receipts %d, cells %d, resources %d" % (len(obs_out), len(rc_out), len(cells_out), len(rs_out)))


if __name__ == "__main__":
    main()
