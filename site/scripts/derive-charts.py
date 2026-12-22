"""Derive the hover charts' data (blog figures 1, 8 and 10) from the analysis tables.

Usage: python3 -I site/scripts/derive-charts.py <analysis dir>

Writes src/data/charts.json, which ships in the page. It therefore copies only the values the
figures draw: the source files also hold token counts and per-task solve flags, which stay out.
"""

import csv
import json
import os
import re
import sys

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BEHAVIOUR = "F_cases/figures_data/harness_behaviour_profile_gemini79.csv"
TWIN = "D_native_behavior/figures_data/fig9_digital_twin.csv"
CALLS = "report/tables/reframed/astra_robodojo.tex"
ERRORS = "report/figures/reframed/sol_motion_errors.json"

ATTEMPTS = 237
ERROR_TASKS = 44
SUBMISSIONS = {"medium": 1849, "xhigh": 1790}
HARNESSES = {"rp": "pi-embodied-v0.5", "cc": "native-claude-code", "cx": "native-codex", "pi": "native-pi"}
CODING = {"cc": "claude-code", "cx": "codex", "pi": "pi"}
COLUMNS = ["frac_writes_script_file", "frac_read_client_src", "frac_sleep"]
CALL_ROWS = {
    "before": "Model calls before first action",
    "after": "Model calls after first action",
    "total": "Total model calls",
    "sequences": "Action submissions",
    "observations": "Separate observation requests",
}


def check(ok, message):
    if not ok:
        sys.exit(f"derive-charts: {message}")


def rows(path):
    with open(path, encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def behaviour(data):
    by = {r["harness"]: r for r in rows(os.path.join(data, BEHAVIOUR))}
    counts = {}
    for key, name in HARNESSES.items():
        row = by[name]
        check(int(row["n"]) == ATTEMPTS, f"{name} has {row['n']} attempts, expected {ATTEMPTS}")
        counts[key] = [round(float(row[c]) * ATTEMPTS) for c in COLUMNS]
        for column, n in zip(COLUMNS, counts[key]):
            check(abs(n / ATTEMPTS - float(row[column])) < 0.0006, f"{name} {column} is not a share of {ATTEMPTS}")
    return {"attempts": ATTEMPTS, "counts": counts}


def installs(data):
    table = [r for r in rows(os.path.join(data, TWIN)) if r["benchmark"] == "robocasa365"]
    by = {(r["model"], r["harness"]): [int(r["pip_sim"]), int(r["n"])] for r in table}
    return {model: {key: by[model, name] for key, name in CODING.items()} for model in ["sol", "opus", "gemini"]}


def calls(data):
    with open(os.path.join(data, CALLS), encoding="utf-8") as f:
        tex = f.read()
    out = {}
    for key, label in CALL_ROWS.items():
        line = re.search(rf"^\s*{label}\s*&(.*?)\\\\", tex, re.M)
        check(line, f"{CALLS} has no row '{label}'")
        out[key] = [int(cell.strip().replace(",", "")) for cell in line[1].split("&")]
        check(len(out[key]) == 3, f"'{label}' does not have three columns")
    check([b + a for b, a in zip(out["before"], out["after"])] == out["total"], "model calls do not add up")
    return out


def errors(data):
    with open(os.path.join(data, ERRORS), encoding="utf-8") as f:
        source = json.load(f)
    tasks = [
        {
            "name": re.sub(r"^robodojo-|-standard$|-i00(?=-standard$)", "", r["task_id"]).replace("-", " "),
            "medium": r["medium"]["error_mm"],
            "xhigh": r["xhigh"]["error_mm"],
        }
        for r in source
    ]
    check(len({t["name"] for t in tasks}) == len(tasks) == ERROR_TASKS, f"expected {ERROR_TASKS} distinct tasks")
    for effort, n in SUBMISSIONS.items():
        got = sum(len(t[effort]) for t in tasks)
        check(got == n, f"{got} submissions at {effort}, expected {n}")
    return tasks


def main():
    check(len(sys.argv) == 2, "usage: derive-charts.py <analysis dir>")
    data = sys.argv[1]
    out = {"behaviour": behaviour(data), "installs": installs(data), "calls": calls(data), "errors": errors(data)}
    with open(os.path.join(SITE, "src/data/charts.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
        f.write("\n")


if __name__ == "__main__":
    main()
