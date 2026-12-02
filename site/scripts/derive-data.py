"""Derive the site's figure data from the trial-data handoff.

Usage: python3 -I site/scripts/derive-data.py <trial-data dir>

Writes src/data/ablations.json and src/data/fish-replay.json, and copies the
fish-task replay frames into public/img/fish/. Reads only aggregated tables,
receipts, result.json and replay frames; never session files.
"""

import csv
import datetime
import glob
import json
import os
import shutil
import sys

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARMS = [
    "action_helpers_off",
    "optional_robot_tools_off",
    "spatial_off",
    "no_skills",
    "effort_low",
    "cap50",
    "gdm_skills_on",
    "sam3_on",
    "cap5",
    "cap10",
    "embodied_prompt",
    "effort_high",
]
FRAME_STRIDE = 2


def ablations(data):
    rows = csv.DictReader(open(os.path.join(data, "tables/A_v05/sensitivity.csv")))
    by = {}
    for r in rows:
        if r["bench"] != "ALL" or r["filter"] not in ("all", "excl_slow"):
            continue
        by.setdefault(r["arm"], {})[r["filter"]] = {
            "pairs": int(r["pairs"]),
            "gains": int(r["gains"]),
            "losses": int(r["losses"]),
            "net": int(r["net"]),
            "p": float(r["sign_p"]),
        }
    out = {"source": "tables/A_v05/sensitivity.csv (bench=ALL)", "arms": {}}
    for arm in ARMS:
        out["arms"][arm] = {"all": by[arm]["all"], "clean": by[arm]["excl_slow"]}
    return out


def epoch(iso):
    return datetime.datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


def fish(data):
    bundle = os.path.join(data, "bundles/c3_3a")
    rp = glob.glob(os.path.join(bundle, "v0_5_*"))[0]
    cc = glob.glob(os.path.join(bundle, "claude_code_*"))[0]
    rp_res = json.load(open(os.path.join(rp, "trial/result.json")))
    cc_res = json.load(open(os.path.join(cc, "trial/result.json")))
    start = epoch(rp_res["agent_execution"]["started_at"])
    rp_end = epoch(rp_res["agent_execution"]["finished_at"]) - start
    cc_ex = cc_res["agent_execution"]
    cc_end = epoch(cc_ex["finished_at"]) - epoch(cc_ex["started_at"])
    rp_rew = rp_res["verifier_result"]["rewards"]
    cc_rew = cc_res["verifier_result"]["rewards"]
    total_steps = rp_rew["control_steps"]

    # Pair each /submit request with its completion receipt: the robot moves between the two.
    segments, pending, prev_steps = [], None, 0
    first_action = None
    for line in open(os.path.join(rp, "trial/agent/pi-embodied/resources/receipts.jsonl")):
        r = json.loads(line)
        if r.get("effect") != "action":
            continue
        fb = r.get("feedback") or {}
        if fb.get("control_steps") is None:
            pending = r["at"] - start
            continue
        steps = fb["control_steps"]
        segments.append((pending, r["at"] - start, prev_steps, steps))
        first_action = first_action if first_action is not None else pending
        prev_steps = steps
    assert prev_steps == total_steps, (prev_steps, total_steps)

    def wall(step):
        for t0, t1, s0, s1 in segments:
            if s0 < step <= s1:
                return t0 + (step - s0) / (s1 - s0) * (t1 - t0)
        return 0.0 if step <= 0 else segments[-1][1]

    frames = sorted(glob.glob(os.path.join(rp, "replay_frames/f*.jpg")))
    n = len(frames)
    dest = os.path.join(SITE, "public/img/fish")
    shutil.rmtree(dest, ignore_errors=True)
    os.makedirs(dest)
    out_frames = []
    for i, f in enumerate(frames):
        if i % FRAME_STRIDE and i != n - 1:
            continue
        step = i / (n - 1) * total_steps
        name = f"rp-{i:03d}.jpg"
        shutil.copy(f, os.path.join(dest, name))
        out_frames.append({"t": round(wall(step), 1), "src": f"/img/fish/{name}"})
    shutil.copy(sorted(glob.glob(os.path.join(cc, "replay_frames/f*.jpg")))[0], os.path.join(dest, "cc-000.jpg"))

    requests = sum(1 for _ in open(os.path.join(rp, "trial/agent/pi-embodied/model-requests.jsonl")))
    return {
        "source": "bundles/c3_3a (result.json, receipts.jsonl, model-requests.jsonl, replay_frames)",
        "claudeCode": {"end": round(cc_end, 1), "actions": cc_rew["n_actions"], "success": cc_rew["success"], "frames": [{"t": 0, "src": "/img/fish/cc-000.jpg"}]},
        "roboPi": {
            "end": round(rp_end, 1),
            "firstAction": round(first_action, 1),
            "lastAction": round(segments[-1][1], 1),
            "actionCalls": len(segments),
            "controlSteps": total_steps,
            "requests": requests,
            "success": rp_rew["success"],
            "frames": out_frames,
        },
    }


def main():
    data = sys.argv[1]
    with open(os.path.join(SITE, "src/data/ablations.json"), "w") as f:
        json.dump(ablations(data), f, indent="\t")
        f.write("\n")
    with open(os.path.join(SITE, "src/data/fish-replay.json"), "w") as f:
        json.dump(fish(data), f, indent="\t")
        f.write("\n")


main()
