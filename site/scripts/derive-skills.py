"""Derive the Skill Atlas data (/skills/) from the trial-data handoff and the packaged skills.

Usage: python3 -I site/scripts/derive-skills.py <trial-data dir>

Writes src/data/skills.json. Reads aggregated tables (tables/A_v05, tables/blog/site/skills),
the per-cell skill-read sequences in skill_paths/, and the 35 method files in
integrations/embodied/skills/general/. Never reads session files.
"""

import csv
import json
import os
import re
import sys

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKILLS = os.path.join(os.path.dirname(SITE), "integrations/embodied/skills/general")
FENCE = "~~~".replace("~", chr(96))

GROUPS = [
    "perception-localization",
    "grasp-transport",
    "alignment-placement",
    "articulated-controls",
    "tool-material-use",
    "dynamic-sequences",
    "navigation-support",
    "whole-body-realtime",
]

FULL9 = ["control", "embodied_prompt", "cap5", "cap10", "cap50", "effort_low", "effort_high", "gdm_skills_on", "sam3_on"]

# Trials offered in replay mode: (arm, task_id). Control-arm runs across the four benchmarks,
# plus the wrong-sofa run (action helpers off) and the no-skills run on the i164 sofa task.
REPLAY = [
    ("control", "humanclaw-sit-couch-i164-standard"),
    ("no_skills", "humanclaw-sit-couch-i164-standard"),
    ("action_helpers_off", "humanclaw-sit-couch-i199-standard"),
    ("control", "humanclaw-sit-toilet-i112-standard"),
    ("control", "humanclaw-nav-tv-i110-standard"),
    ("control", "robocasa365-clear-sink-i00-standard"),
    ("control", "robocasa365-microwave-defrost-meat-i00-standard"),
    ("control", "robodojo-pour-balls-into-vase-i00-standard"),
    ("control", "robodojo-hang-mugs-i00-standard"),
    ("control", "humanoidbench-loco-hurdle-i00-realtime"),
]

BENCH = {
    "robodojo": "RoboDojo",
    "robocasa365": "RoboCasa365",
    "robocasa365-rt": "RoboCasa365 realtime",
    "humanclaw-nav": "HumanCLAW nav",
    "humanclaw-sit": "HumanCLAW sit",
    "humanclaw": "HumanCLAW",
    "humanoidbench": "HumanoidBench",
    "humanoidbench-rt": "HumanoidBench realtime",
}


def read_csv(path):
    with open(path, newline="") as fh:
        return list(csv.DictReader(fh))


def method_files():
    out = {}
    for group in GROUPS:
        index = open(os.path.join(SKILLS, group, "SKILL.md")).read()
        desc = re.search(r"^description: (.+)$", index, re.M).group(1).strip()
        triggers = dict(re.findall(r"\]\((\d\d-[a-z-]+)\.md\) — (.+)$", index, re.M))
        for stem, trigger in triggers.items():
            text = open(os.path.join(SKILLS, group, stem + ".md")).read()
            title = re.match(r"# \d\d (.+)", text).group(1).strip()
            cell = re.search(FENCE + r"python\n(# Feedback cell\n.*?)" + FENCE, text, re.S).group(1).rstrip()
            out[stem[3:]] = {"group": group, "groupDesc": desc, "title": title, "trigger": trigger.strip(), "cell": cell}
    return out


def paired(rows, arm, base="control"):
    by = {}
    for r in rows:
        if r["arm"] in (arm, base) and r["success"] != "":
            by.setdefault(r["task_id"], {})[r["arm"]] = r
    return {t: v for t, v in by.items() if arm in v and base in v}


def main(data):
    usage = {r["method"]: r for r in read_csv(os.path.join(data, "tables/blog/site/skills/skill_usage.csv"))}
    cells = {r["method"]: r for r in read_csv(os.path.join(data, "tables/blog/site/skills/feedback_cells.csv"))}
    sens = read_csv(os.path.join(data, "tables/A_v05/sensitivity.csv"))
    trials = read_csv(os.path.join(data, "tables/A_v05/trials.csv"))
    files = method_files()
    assert len(files) == 35, len(files)

    def headline(arm):
        r = next(x for x in sens if x["arm"] == arm and x["filter"] == "all" and x["bench"] == "ALL")
        return {k: int(r[k]) for k in ("pairs", "gains", "losses", "net")} | {"p": float(r["sign_p"])}

    pairs = paired(trials, "no_skills")
    removal = {}
    for v in pairs.values():
        m = v["control"]["first_method"]
        if not m:
            continue
        e = removal.setdefault(m, {"tasks": 0, "control": 0, "without": 0, "gains": 0, "losses": 0})
        c, n = int(v["control"]["success"]), int(v["no_skills"]["success"])
        e["tasks"] += 1
        e["control"] += c
        e["without"] += n
        e["gains"] += int(n > c)
        e["losses"] += int(c > n)

    sit = [v for t, v in pairs.items() if "-sit-" in t and t.startswith("humanclaw")]
    control = [r for r in trials if r["arm"] == "control"]
    full9 = [r for r in trials if r["arm"] in FULL9]

    methods = []
    for slug, f in files.items():
        u, c = usage[slug], cells[slug]
        methods.append(
            {
                "num": int(u["num"]),
                "slug": slug,
                "group": f["group"],
                "title": f["title"],
                "trigger": f["trigger"],
                "cell": f["cell"],
                "cellStats": {"lines": int(c["cell_lines"]), "ifs": int(c["ifs"]), "submits": int(c["submits"]), "params": int(c["n_free"])},
                "control": {"first": int(u["control_first_n"]), "firstSolved": int(u["control_first_succ"]), "read": int(u["control_read_n"]), "readSolved": int(u["control_read_succ"])},
                "full9": {"first": int(u["full9_first_n"]), "firstSolved": int(u["full9_first_succ"]), "read": int(u["full9_read_n"]), "readSolved": int(u["full9_read_succ"])},
                "benches": [[BENCH[b], int(n)] for b, n in (x.split(":") for x in u["benches"].split(";") if x)],
                "removal": removal.get(slug),
            }
        )
    methods.sort(key=lambda m: m["num"])

    groups = []
    for g in GROUPS:
        ms = [m for m in methods if m["group"] == g]
        groups.append({"key": g, "desc": files[ms[0]["slug"]]["groupDesc"], "range": [ms[0]["num"], ms[-1]["num"]], "full9Read": sum(m["full9"]["read"] for m in ms)})

    reads = {}
    with open(os.path.join(data, "skill_paths/v05_gemini_skill_reads.jsonl")) as fh:
        for line in fh:
            r = json.loads(line)
            if (r["arm"], r["task_id"]) in REPLAY:
                reads[(r["arm"], r["task_id"])] = r
    meta = {(r["arm"], r["task_id"]): r for r in trials}
    num = {m["slug"]: m["num"] for m in methods}
    replay = []
    for key in REPLAY:
        r, t = reads[key], meta[key]
        replay.append(
            {
                "id": key[0] + ":" + key[1],
                "arm": key[0],
                "task": key[1].removesuffix("-standard"),
                "benchmark": BENCH.get(r["benchmark"], r["benchmark"]),
                "mode": r["mode"],
                "success": r["success"],
                "termination": r["termination"],
                "firstAction": r["first_action_cell"],
                "requests": int(t["requests"]),
                "minutes": round(float(t["agent_s"]) / 60, 1),
                "actions": sum(c[2] for c in r["timeline"]),
                "cells": [[[num[m] for m in c[1]], c[2], c[3], c[4], c[5]] for c in r["timeline"]],
            }
        )

    out = {
        "source": "tables/A_v05/{sensitivity,trials}.csv, tables/blog/site/skills/{skill_usage,feedback_cells}.csv, skill_paths/v05_gemini_skill_reads.jsonl, integrations/embodied/skills/general",
        "noSkills": headline("no_skills"),
        "external": headline("gdm_skills_on"),
        "controlTasks": len(control),
        "full9Trials": len(full9),
        "methodsPerControlTask": round(sum(int(r["n_methods_delivered"] or 0) for r in control) / len(control), 2),
        "sitRecall": {
            "tasks": len(sit),
            "control": sum(int(v["control"]["recall_ego_calls"] or 0) > 0 for v in sit),
            "without": sum(int(v["no_skills"]["recall_ego_calls"] or 0) > 0 for v in sit),
        },
        "groups": groups,
        "methods": methods,
        "replay": replay,
    }
    path = os.path.join(SITE, "src/data/skills.json")
    with open(path, "w") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    print(path, os.path.getsize(path), "bytes")


if __name__ == "__main__":
    main(sys.argv[1])
