"""Derive the data behind /methods/ from the trial-data handoff.

Usage: python3 -I site/scripts/derive-methods.py <trial-data dir> [<old-site img dir>]

Writes src/data/methods.json. Reads only aggregated tables under tables/.
With the optional second argument, copies the two voided-attempt frames from
the old site into public/img/methods/. Numbers that no table carries (the
voided-attempt count) are listed in CITED
with the file they come from, so the page never mixes them up with derived ones.
"""

import csv
from math import comb
import gzip
import json
import os
import random
import shutil
import sys

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BENCH = ["robodojo", "robocasa365", "humanclaw", "humanoidbench"]
ARMS = [
    ("action_helpers_off", "No action helpers"),
    ("optional_robot_tools_off", "No optional helpers"),
    ("spatial_off", "No spatial helpers"),
    ("no_skills", "No general skills"),
    ("effort_low", "Low effort"),
    ("cap50", "Image cap 50"),
    ("gdm_skills_on", "+ 19 external skills"),
    ("sam3_on", "+ SAM3 segmentation"),
    ("cap5", "Image cap 5"),
    ("cap10", "Image cap 10"),
    ("embodied_prompt", "Embodied prompt"),
    ("effort_high", "High effort"),
]
FILTERS = {"all": "all", "excl_slow": "slow", "excl_mrf": "mrf", "excl_slow_or_mrf": "both"}
REPLICATES = ["control", "cap5", "cap10", "cap50"]
HARNESSES = [
    ("pi-embodied-v0.5", "Robo-Pi"),
    ("native-codex", "Codex"),
    ("native-claude-code", "Claude Code"),
    ("native-pi", "Generic Pi"),
]
CITED = {
    "voided": {"source": "tables/A_v05/FINDINGS.md item 1", "attempts": 24, "draftRobodojoPct": 5.6},
    "voidedCase": {"source": "osblog/en/site/index.html figure 15", "firstAttempt503": 13, "firstAttemptRequests": 43},
    "cache": {"source": "tables/B_crossharness/FINDINGS.md item 5", "roboPiHit": 0.36, "relayHitLo": 0.83, "relayHitHi": 0.88, "equalCacheCost": 1.87},
    "noise": {"source": "tables/A_v05/FINDINGS.md item 7", "lo": -12, "hi": 11, "sd": 5.8},
}


def rows(data, rel):
    path = os.path.join(data, "tables", rel)
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", newline="") as f:
        return list(csv.DictReader(f))


def sensitivity(data):
    out = {}
    for r in rows(data, "A_v05/sensitivity.csv"):
        bench = r["bench"].lower()
        out.setdefault(r["arm"], {}).setdefault(bench, {})[FILTERS[r["filter"]]] = {
            "pairs": int(r["pairs"]),
            "gains": int(r["gains"]),
            "losses": int(r["losses"]),
            "net": int(r["net"]),
            "p": float(r["sign_p"]),
        }
    return [{"key": k, "label": label, "by": out[k]} for k, label in ARMS]


def null_band(p, tasks, rng, draws):
    nets = []
    for _ in range(draws):
        g = l = 0
        for t in tasks:
            a = rng.random() < p[t]
            b = rng.random() < p[t]
            g += a and not b
            l += b and not a
        nets.append(g - l)
    nets.sort()
    return nets[int(0.025 * draws)], nets[int(0.975 * draws) - 1]


def noise(data):
    het = rows(data, "A_v05/task_heterogeneity.csv")
    k = len(REPLICATES)
    p = {h["task_id"]: sum(int(h[a]) for a in REPLICATES) / k for h in het}
    rng = random.Random(0)
    lo, hi = null_band(p, [h["task_id"] for h in het], rng, 20000)
    bands = {"all": {"lo": lo, "hi": hi, "tasks": len(het)}}
    for b in BENCH:
        tb = [h["task_id"] for h in het if h["benchmark"] == b]
        blo, bhi = null_band(p, tb, rng, 20000)
        bands[b] = {"lo": blo, "hi": bhi, "tasks": len(tb)}
    mixed = sum(1 for v in p.values() if 0 < v < 1)
    solved = {a: sum(int(h[a]) for h in het) for a in REPLICATES}
    arms13 = [c for c in het[0] if c not in ("task_id", "benchmark", "mode", "family", "n_arms", "n_solved")]
    union = sum(1 for h in het if int(h["n_solved"]) > 0)
    return {"bands": bands, "replicates": REPLICATES, "replicateSolved": solved, "mixedTasks": mixed, "armsInUnion": len(arms13), "union": union}


def slow_counts(data):
    counts = {}
    for r in rows(data, "A_v05/trial_latency.csv"):
        if r["slow_requests"] and float(r["slow_requests"]) > 0:
            counts[r["arm"]] = counts.get(r["arm"], 0) + 1
    keep = ["spatial_off", "cap50", "optional_robot_tools_off", "action_helpers_off", "control"]
    return {a: counts.get(a, 0) for a in keep}


def selection(data):
    trials = rows(data, "A_v05/trials.csv")
    sel = {}
    for t in trials:
        sel[t["selection"]] = sel.get(t["selection"], 0) + 1
    return {"trials": len(trials), "lastValid": sel.get("last_valid", 0), "fallback": sel.get("fallback_graded", 0)}


def spatial(data):
    sens = {(r["arm"], r["filter"], r["bench"]): r for r in rows(data, "A_v05/sensitivity.csv")}
    rd = sens[("spatial_off", "all", "robodojo")]
    clean = sens[("spatial_off", "excl_slow", "ALL")]
    return {
        "robodojoSolved": int(rd["arm_solved"]),
        "robodojoTasks": int(rd["pairs"]),
        "robodojoPct": float(rd["arm_rate"]),
        "controlRobodojoPct": float(rd["control_rate"]),
        "cleanNet": int(clean["net"]),
        "cleanP": float(clean["sign_p"]),
        "cleanPairs": int(clean["pairs"]),
    }


def task_sets(data):
    ctrl = {r["group"]: int(r["n"]) for r in rows(data, "A_v05/arm_summary.csv") if r["arm"] == "control"}
    m79 = next(r for r in rows(data, "B_crossharness/gemini_harness_summary_79.csv") if r["harness"] == "pi-embodied-v0.5" and r["effort"] == "low")
    sol = next(r for r in rows(data, "F_cases/leaderboard_runs.csv") if r["short"] == "codex:gpt6_1_sol")
    return {
        "ablation": {b: ctrl[b] for b in BENCH} | {"total": ctrl["ALL"], "standard": ctrl["standard"], "realtime": ctrl["realtime"]},
        "matched": {b: int(m79[f"{b}_succ"].split("/")[1]) for b in BENCH} | {"total": int(m79["n"])},
        "sol": {"total": int(sol["standard_n"]), "codexSolved": int(sol["standard_succ"])},
    }


def profile(data):
    prof = {r["harness"]: r for r in rows(data, "F_cases/figures_data/harness_behaviour_profile_gemini79.csv")}
    summ = {r["harness"]: r for r in rows(data, "B_crossharness/gemini_harness_summary_79.csv") if r["effort"] == "pooled"}
    out = []
    for key, label in HARNESSES:
        p, s = prof[key], summ[key]
        out.append({
            "key": key,
            "label": label,
            "attempts": int(p["n"]),
            "solved": int(p["successes"]),
            "inputM": round(float(s["mean_input_M"]), 2),
            "requests": round(float(s["mean_requests"]), 1),
            "turns": round(float(p["median_turns"])),
            "firstActionMin": round(float(p["median_tffa_min"]), 1),
            "agentMin": round(float(p["median_agent_min"]), 1),
            "submitsPerActionTurn": round(float(p["median_submits_per_action_turn"]), 2),
            "readClientSrc": round(100 * float(p["frac_read_client_src"])),
            "writesScript": round(100 * float(p["frac_writes_script_file"])),
            "imagesViewed": round(float(p["median_view_image"])),
            "costCard": round(float(s["mean_cost_card"]), 2),
            "claimsSuccessPct": round(100 * float(p["frac_failed_ended_early_claiming_success"]), 1),
        })
    rp = out[0]["inputM"]
    for h in out[1:]:
        h["tokenRatio"] = round(rp / h["inputM"], 2)
    return out


def anova(data):
    keep = {"task", "harness", "effort", "model", "model x harness", "residual (3-way+ interactions & run noise)"}
    out = []
    for r in rows(data, "B_crossharness/pr8_anova.csv"):
        if r["design"] != "all3models_lmh" or r["term"] not in keep:
            continue
        out.append({"term": r["term"].split(" (")[0], "pct": round(float(r["pct_of_total"]), 2), "p": float(r["p_F"]) if r["p_F"] else None, "n": int(r["n"])})
    return out


def task_spread(data):
    efforts = {"low", "medium", "high"}
    per = {}
    for r in rows(data, "B_crossharness/pr8_trials_tidy.csv"):
        if r["effort"] in efforts:
            per.setdefault(r["task_id"], []).append(int(r["success"]))
    configs = max(len(v) for v in per.values())
    full = [v for v in per.values() if len(v) == configs]
    return {"configs": configs, "tasks": len(full), "allFail": sum(1 for v in full if sum(v) == 0), "allPass": sum(1 for v in full if sum(v) == configs)}


def voided_case(data):
    t = next(r for r in rows(data, "A_v05/trials.csv") if r["arm"] == "spatial_off" and r["task_id"] == "robodojo-stack-blocks-by-language-i00-standard")
    return {"task": t["task_id"], "attempt": int(t["attempt"]), "success": int(t["success"]), "requests": int(t["requests"]), "agentMin": round(float(t["agent_s"]) / 60), "non200": int(t["non200"])}


def corrections(data):
    coded = rows(data, "F_cases/coded_pairs.csv")
    sens = {(r["arm"], r["filter"], r["bench"]): r for r in rows(data, "A_v05/sensitivity.csv")}
    hi = sens[("effort_high", "excl_mrf", "ALL")]
    hi_all = sens[("effort_high", "all", "ALL")]
    m79 = next(r for r in rows(data, "B_crossharness/gemini_harness_summary_79.csv") if r["harness"] == "pi-embodied-v0.5" and r["effort"] == "medium")
    ctrl = next(r for r in rows(data, "A_v05/arm_summary.csv") if r["arm"] == "control" and r["group"] == "ALL")
    return {
        "codedPairs": len(coded),
        "sameMethod": sum(1 for r in coded if r["same_approach"] == "Y"),
        "highAll": float(hi_all["arm_rate"]),
        "highNoTrunc": float(hi["arm_rate"]),
        "ctrlNoTrunc": float(hi["control_rate"]),
        "noTruncPairs": int(hi["pairs"]),
        "medium79": int(m79["successes"]),
        "medium79n": int(m79["n"]),
        "control180": int(ctrl["solved"]),
        "control180Pct": round(float(ctrl["success_pct"]), 1),
    }


def costs(data):
    arms = [r for r in rows(data, "A_v05/arm_summary.csv") if r["group"] == "ALL" and int(r["n"]) == 180 and r["arm"] != "control_r365_storm"]
    cps = [float(r["cost_per_success"]) for r in arms]
    ctrl = next(r for r in arms if r["arm"] == "control")
    return {
        "perSuccessLo": round(min(cps), 2),
        "perSuccessHi": round(max(cps), 2),
        "arms": len(arms),
        "controlCost": round(float(ctrl["cost"]), 2),
        "controlCachePct": round(float(ctrl["cache_pct"]), 1),
        "controlInputM": round(float(ctrl["input_M"]), 2),
    }


INVENTORY = [
    ("A_v05/trials.csv", "One row per Robo-Pi trial (Gemini 4 Argon): arm, task, success, termination, tokens, cost, cells, actions, tool calls."),
    ("A_v05/sensitivity.csv", "Paired net change per ablation arm, per benchmark, under four filters (all pairs, no slow window, no truncated streams, neither)."),
    ("A_v05/arm_summary.csv", "Per arm and benchmark: success, requests, minutes, cost, cache hit, images per request."),
    ("A_v05/task_heterogeneity.csv", "Per task: which of the 13 full-suite arms solved it. Source of the noise band."),
    ("A_v05/trial_latency.csv", "Per trial: median and p90 request latency, number of slow requests."),
    ("A_v05/requests.csv.gz", "Per model request: status, latency, tokens."),
    ("B_crossharness/pr8_trials_tidy.csv", "The coding-harness grid: model, harness, effort, task, success, tokens."),
    ("B_crossharness/pr8_anova.csv", "Variance decomposition of success over task, model, harness and effort."),
    ("B_crossharness/gemini_harness_summary_79.csv", "Gemini on the matched 79 tasks: success, requests, tokens and cost per harness and effort."),
    ("F_cases/figures_data/harness_behaviour_profile_gemini79.csv", "Per harness: turns, time to first action, source reads, script files, images viewed."),
    ("F_cases/coded_pairs.csv", "60 hand-coded trajectory pairs where Robo-Pi and a coding harness disagreed."),
    ("F_cases/leaderboard_runs.csv", "EFE leaderboard runs (10 harness and model pairs): success per setting and Rasch ability."),
    ("E_v05_behavior/trial_behavior.csv", "Per Robo-Pi trial: behaviour labels such as budget use, final claim and recall use."),
    ("D_native_behavior/pr8_behaviour_trials.csv", "Per coding-harness trial: behaviour features (sub-agents, notes, polling, acknowledgement of failure)."),
]


def inventory(data):
    out = []
    for rel, what in INVENTORY:
        out.append({"file": rel, "rows": len(rows(data, rel)), "what": what})
    return out


def sol(data):
    """GPT-6.1 Sol on Robo-Pi, 481-task EFE Standard core (PR #18). Counted attempts only."""
    rel = "P1_pr18_failures"
    every = rows(data, rel + "/attempt_classification.csv")
    counted = [r for r in every if r["counted_attempt"] == "True"]
    by = {}
    for r in counted:
        by[r["root_cause"]] = by.get(r["root_cause"], 0) + 1
    scored = [r for r in counted if r["root_cause"] == "scored_outcome"]
    paired = rows(data, rel + "/paired_vs_codex.csv")
    only_rp = sum(r["robopi_success"] == "1" and r["codex_sol_success"] == "0" for r in paired)
    only_cx = sum(r["robopi_success"] == "0" and r["codex_sol_success"] == "1" for r in paired)
    n = only_rp + only_cx
    tail = sum(comb(n, k) for k in range(min(only_rp, only_cx) + 1)) / 2**n
    usd = [float(r["usd_est"] or 0) for r in scored]
    successes = sum(r["success"] == "1" for r in scored)
    return {
        "source": "tables/P1_pr18_failures/attempt_classification.csv (counted_attempt == True), paired_vs_codex.csv",
        "counted": len(counted),
        "verdict": len(scored),
        "success": successes,
        "cooldown": by.get("quota_429_cooldown_exceeds_deadline", 0),
        "neverLaunched": by.get("not_launched", 0),
        "running": by.get("still_running", 0),
        "infraVerifier": by.get("verifier_infra_flag", 0),
        "infraNoResult": by.get("trial_infra_no_harness_result", 0),
        "requests": sum(int(r["n_requests"] or 0) for r in every),
        "codexOnVerdict": sum(r["codex_sol_success"] == "1" for r in paired),
        "onlyRoboPi": only_rp,
        "onlyCodex": only_cx,
        "mcnemarP": round(min(1.0, 2 * tail), 2),
        "easierP": 0.012,
        "easierSource": "tables/P1_pr18_failures/FINDINGS.md, selection bias (Fisher exact)",
        "costPerAttempt": round(sum(usd) / len(usd), 2),
        "costPerSuccess": round(sum(usd) / successes, 2),
    }


def repl(data):
    ctrl = [r for r in rows(data, "A_v05/mech_trials.csv") if r["arm"] == "control"]
    return {
        "source": "tables/A_v05/mech_trials.csv (arm control)",
        "trials": len(ctrl),
        "trialsCallingOwnFunctions": sum(1 for r in ctrl if float(r["cells_func_reuse"] or 0) > 0),
        "cellsReusingShare": round(sum(float(r["cells_reuse"] or 0) for r in ctrl) / sum(float(r["n_cells"] or 0) for r in ctrl), 4),
    }


def main():
    data = sys.argv[1]
    out = {
        "source": "trial-data/tables (see each block)",
        "sensitivity": sensitivity(data),
        "noise": noise(data),
        "slow": slow_counts(data),
        "selection": selection(data),
        "spatial": spatial(data),
        "taskSets": task_sets(data),
        "profile": profile(data),
        "repl": repl(data),
        "anova": anova(data),
        "corrections": corrections(data),
        "taskSpread": task_spread(data),
        "voidedCase": voided_case(data),
        "versions": {r["harness"]: r["harness_version"] for r in rows(data, "B_crossharness/pr8_trials_tidy.csv")},
        "costs": costs(data),
        "inventory": inventory(data),
        "sol": sol(data),
        "cited": CITED,
    }
    with open(os.path.join(SITE, "src/data/methods.json"), "w") as f:
        json.dump(out, f, indent="\t")
        f.write("\n")
    if len(sys.argv) > 2:
        dest = os.path.join(SITE, "public/img/methods")
        os.makedirs(dest, exist_ok=True)
        for name in ("c3_4a_a1_end_f0.jpg", "c3_4a_a2_end_f0.jpg"):
            shutil.copy(os.path.join(sys.argv[2], name), os.path.join(dest, name.replace("_end_f0", "")))


main()
