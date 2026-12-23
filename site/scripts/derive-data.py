"""Derive the site's figure data from the trial-data handoff.

Usage: python3 -I site/scripts/derive-data.py <trial-data dir>

Writes src/data/ablations.json, src/data/fish-replay.json and src/data/post.json, and writes the
fish-task HD replay frames (hd/c3_3a hero view) into public/img/fish/ with ffmpeg. Reads only
aggregated tables, receipts, result.json and rendered frames; never session files.
"""

import csv
import datetime
import glob
import json
import os
import re
import shutil
import subprocess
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
FRAME_STEPS = 20
FRAME_WIDTH = 960


def jpeg(src, dest, width=FRAME_WIDTH):
    subprocess.run(
        [shutil.which("ffmpeg"), "-v", "error", "-y", "-i", src, "-vf", f"scale={width}:-2", "-q:v", "4", dest],
        check=True,
    )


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

    hd = os.path.join(data, "hd/c3_3a")
    hd_rp = glob.glob(os.path.join(hd, "v05_*"))[0]
    hd_cc = glob.glob(os.path.join(hd, "claude_code_*"))[0]
    assert json.load(open(os.path.join(hd_rp, "timeline.json")))["meta"]["control_steps"] == total_steps
    hero = os.path.join(hd_rp, "hero.mp4")
    dest = os.path.join(SITE, "public/img/fish")
    shutil.rmtree(dest, ignore_errors=True)
    os.makedirs(dest)
    out_frames = []
    for step in [*range(0, total_steps + 1, FRAME_STEPS), total_steps]:
        if out_frames and out_frames[-1]["step"] == step:
            continue
        name = f"rp-{step:04d}.jpg"
        subprocess.run(
            [shutil.which("ffmpeg"), "-v", "error", "-y", "-i", hero, "-vf", f"select=eq(n\\,{step}),scale={FRAME_WIDTH}:-2", "-frames:v", "1", "-q:v", "4", os.path.join(dest, name)],
            check=True,
        )
        out_frames.append({"step": step, "t": round(wall(step), 1), "src": f"/img/fish/{name}"})
    out_frames = [{"t": x["t"], "src": x["src"]} for x in out_frames]
    jpeg(os.path.join(hd_cc, "stills/end_hero.jpg"), os.path.join(dest, "cc-end.jpg"))
    jpeg(os.path.join(hd_rp, "stills/end_hero.jpg"), os.path.join(dest, "rp-end.jpg"), 1280)
    jpeg(os.path.join(hd_cc, "stills/end_hero.jpg"), os.path.join(dest, "cc-end-1280.jpg"), 1280)
    shutil.copy(os.path.join(hd_rp, "hero_loop.mp4"), os.path.join(dest, "rp-loop.mp4"))

    requests = sum(1 for _ in open(os.path.join(rp, "trial/agent/pi-embodied/model-requests.jsonl")))
    return {
        "source": "bundles/c3_3a (result.json, receipts.jsonl, model-requests.jsonl); hd/c3_3a (hero view frames)",
        "claudeCode": {"end": round(cc_end, 1), "actions": cc_rew["n_actions"], "success": cc_rew["success"], "frames": [{"t": 0, "src": "/img/fish/cc-end.jpg"}]},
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


def table(data, rel):
    return list(csv.DictReader(open(os.path.join(data, "tables", rel), encoding="utf-8-sig")))


def median(xs):
    xs = sorted(xs)
    n = len(xs)
    return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2


HARNESS = {"pi-embodied-v0.5": "robo-pi", "native-pi": "pi", "native-codex": "codex", "native-claude-code": "claude-code"}


def post(data):
    grid = [
        {
            "model": r["model"],
            "harness": r["harness"],
            "effort": r["effort"],
            "n": int(r["n"]),
            "successes": int(r["successes"]),
            "tokensM": round(float(r["mean_tokens_input"]) / 1e6, 2),
            "requests": round(float(r["mean_n_requests"]), 1),
            "noAction": int(r["n_no_action"]),
            "timeouts": int(r["n_agent_timeout"]),
        }
        for r in table(data, "B_crossharness/pr8_config_summary.csv")
    ]
    anova = {
        r["term"]: {"pct": round(float(r["pct_of_total"]), 2), "p": float(r["p_F"])}
        for r in table(data, "B_crossharness/pr8_anova.csv")
        if r["design"] == "all3models_lmh" and r["term"] in ("task", "model", "harness")
    }
    lmh = {(r["model"], r["harness"], r["effort"]): int(r["successes"]) for r in table(data, "B_crossharness/pr8_config_summary.csv") if r["effort"] in ("low", "medium", "high")}
    models = sorted({k[0] for k in lmh})
    harnesses = sorted({k[1] for k in lmh})
    efforts = ("low", "medium", "high")
    settings = [(m, e) for m in models for e in efforts]
    last = sum(1 for m, e in settings if min(lmh[m, h, e] for h in harnesses) == lmh[m, "pi", e] and sorted(lmh[m, h, e] for h in harnesses)[1] > lmh[m, "pi", e])
    tied = sum(1 for m, e in settings if len({lmh[m, h, e] for h in harnesses}) == 1)
    swing = {
        "tasks": 79,
        "efforts": list(efforts),
        "settings": len(settings),
        "harnessMean": {h: round(sum(lmh[m, h, e] for m, e in settings) / len(settings), 1) for h in harnesses},
        "modelMean": {m: round(sum(lmh[m, h, e] for h in harnesses for e in efforts) / (len(harnesses) * len(efforts)), 1) for m in models},
        "harnessCellSwing": round(sum(max(lmh[m, h, e] for h in harnesses) - min(lmh[m, h, e] for h in harnesses) for m, e in settings) / len(settings), 1),
        "modelCellSwing": round(sum(max(lmh[m, h, e] for m in models) - min(lmh[m, h, e] for m in models) for h in harnesses for e in efforts) / (len(harnesses) * len(efforts)), 1),
        "piLast": last,
        "allTied": tied,
    }
    tot = lambda m, h: sum(lmh[m, h, e] for e in efforts)
    swing["harnessGap"] = {m: round((max(tot(m, h) for h in harnesses) - min(tot(m, h) for h in harnesses)) / len(efforts), 1) for m in models}
    swing["modelGap"] = {h: round((max(tot(m, h) for m in models) - min(tot(m, h) for m in models)) / len(efforts), 1) for h in harnesses}
    swing["harnessGapMean"] = round(sum(swing["harnessGap"].values()) / len(models), 1)
    swing["modelGapMean"] = round(sum(swing["modelGap"].values()) / len(harnesses), 1)
    all5 = {(r["model"], r["harness"], r["effort"]): int(r["successes"]) for r in table(data, "B_crossharness/pr8_config_summary.csv") if r["model"] in ("opus", "sol")}
    e5 = sorted({k[2] for k in all5})
    t5 = lambda m, h: sum(all5[m, h, e] for e in e5)
    swing["five"] = {
        "efforts": len(e5),
        "harnessGapMean": round(sum((max(t5(m, h) for h in harnesses) - min(t5(m, h) for h in harnesses)) / len(e5) for m in ("opus", "sol")) / 2, 1),
        "modelGapMean": round(sum(abs(t5("sol", h) - t5("opus", h)) / len(e5) for h in harnesses) / len(harnesses), 1),
        "solAhead": sum(1 for h in harnesses if t5("sol", h) > t5("opus", h)),
    }
    shares = {r["term"]: float(r["pct_of_total"]) for r in table(data, "B_crossharness/pr8_anova.csv") if r["design"] == "all3models_lmh"}
    swing["shares"] = {
        "task": round(shares["task"], 2),
        "harness": round(shares["harness"], 2),
        "model": round(shares["model"], 2),
        "effort": round(shares["effort"], 2),
        "interactions": round(sum(v for k, v in shares.items() if " x " in k), 2),
        "residual": round(next(v for k, v in shares.items() if k.startswith("residual")), 2),
    }
    swing["pairs"] = {r["term"]: round(float(r["pct_of_total"]), 2) for r in table(data, "B_crossharness/pr8_anova.csv") if r["design"] == "all3models_lmh" and " x " in r["term"]}
    inter = {r["design"]: r for r in table(data, "B_crossharness/pr8_anova.csv") if r["term"] == "model x harness" and r["design"] in ("all3models_lmh", "opus_sol_5efforts")}
    swing["pairing"] = {
        "lmh": {"pct": round(float(inter["all3models_lmh"]["pct_of_total"]), 2), "p": float(inter["all3models_lmh"]["p_F"])},
        "opusSol5": {"pct": round(float(inter["opus_sol_5efforts"]["pct_of_total"]), 2), "p": float(inter["opus_sol_5efforts"]["p_F"])},
        "totals5": {m: {h: t5(m, h) for h in harnesses} for m in ("opus", "sol")},
    }
    swing["n"] = next(int(r["n"]) for r in table(data, "B_crossharness/pr8_anova.csv") if r["design"] == "all3models_lmh")
    profile = {
        HARNESS[r["harness"]]: {
            "n": int(r["n"]),
            "successes": int(r["successes"]),
            "turns": float(r["median_turns"]),
            "firstActionMin": float(r["median_tffa_min"]),
            "agentMin": float(r["median_agent_min"]),
            "readClientSrc": float(r["frac_read_client_src"]),
            "writesScript": float(r["frac_writes_script_file"]),
            "neverActed": float(r["frac_never_acted"]),
        }
        for r in table(data, "F_cases/figures_data/harness_behaviour_profile_gemini79.csv")
        if r["harness"] in HARNESS
    }
    matched = {}
    for r in table(data, "B_crossharness/gemini_harness_summary_79.csv"):
        if r["harness"] not in HARNESS:
            continue
        h = HARNESS[r["harness"]]
        matched.setdefault(h, {})[r["effort"]] = {"successes": int(r["successes"]), "n": int(r["n"]), "inputM": round(float(r["mean_input_M"]), 2), "requests": round(float(r["mean_requests"]), 1)}
    twin = [
        {"model": r["model"], "harness": r["harness"], "n": int(r["n"]), "pipSim": int(r["pip_sim"])}
        for r in table(data, "D_native_behavior/figures_data/fig9_digital_twin.csv")
        if r["benchmark"] == "robocasa365"
    ]
    success = {(r["arm"], r["task_id"]): int(r["success"]) for r in table(data, "A_v05/trials.csv")}
    bins = [(0, 15, "< 15 s"), (15, 35, "15–35 s"), (35, 60, "35–60 s"), (60, 1e9, "> 60 s")]
    latency = [{"label": b[2], "n": 0, "successes": 0} for b in bins]
    for r in table(data, "A_v05/trial_latency.csv"):
        key = (r["arm"], r["task_id"])
        if key not in success or not r["median_req_s"]:
            continue
        m = float(r["median_req_s"])
        i = next(i for i, b in enumerate(bins) if b[0] <= m < b[1])
        latency[i]["n"] += 1
        latency[i]["successes"] += success[key]
    ack = [
        {"model": r["model"], "harness": r["harness"], "n": int(r["n_failed_voluntary_end"]), "notAcknowledged": float(r["share_not_acknowledged"])}
        for r in table(data, "D_native_behavior/figures_data/fig8_failure_acknowledgement.csv")
        if r["verdict"] == "visible_verdict"
    ]
    sit = [r for r in table(data, "E_v05_behavior/trial_behavior.csv") if r["benchmark"] == "humanclaw" and r["family"] == "sit" and r["hc_actions_used"]]
    used = {k: [int(float(r["hc_actions_used"])) for r in sit if r["success"] == k] for k in ("1", "0")}
    hist = {k: [0] * 10 for k in used}
    for k, xs in used.items():
        for x in xs:
            hist[k][min(x, 99) // 10] += 1
    budget = {"limit": 100, "medianSuccess": median(used["1"]), "medianFail": median(used["0"]), "nSuccess": len(used["1"]), "nFail": len(used["0"]), "histSuccess": hist["1"], "histFail": hist["0"]}
    catalog = json.load(open(os.path.join(data, "skill_paths/methods_catalog.json")))["methods"]
    groups = {}
    for name, m in catalog.items():
        groups.setdefault(m["group"], []).append({"name": name, "num": m["num"]})
    for g in groups.values():
        g.sort(key=lambda m: m["num"])
    return {
        "sources": {
            "grid": "tables/B_crossharness/pr8_config_summary.csv",
            "anova": "tables/B_crossharness/pr8_anova.csv (all3models_lmh)",
            "swing": "tables/B_crossharness/pr8_config_summary.csv (low, medium, high) and pr8_anova.csv (all3models_lmh)",
            "profile": "tables/F_cases/figures_data/harness_behaviour_profile_gemini79.csv",
            "matched": "tables/B_crossharness/gemini_harness_summary_79.csv",
            "twin": "tables/D_native_behavior/figures_data/fig9_digital_twin.csv (robocasa365)",
            "latency": "tables/A_v05/trial_latency.csv joined with tables/A_v05/trials.csv",
            "ack": "tables/D_native_behavior/figures_data/fig8_failure_acknowledgement.csv (visible_verdict)",
            "budget": "tables/E_v05_behavior/trial_behavior.csv (humanclaw sit, hc_actions_used)",
            "skills": "skill_paths/methods_catalog.json",
        },
        "grid": grid,
        "anova": anova,
        "swing": swing,
        "profile": profile,
        "matched": matched,
        "twin": twin,
        "latency": latency,
        "ack": ack,
        "budget": budget,
        "skillGroups": groups,
    }


def cutting_station(data):
    """c2_3a: RoboCasa365 set-up-cutting-station, Gemini 4 Argon medium. Robo-Pi v0.5 (success) vs generic Pi (timeout)."""
    hd = os.path.join(data, "hd/c2_3a")
    sides = {"roboPi": glob.glob(os.path.join(hd, "v05_*"))[0], "pi": glob.glob(os.path.join(hd, "pi_*"))[0]}
    dest = os.path.join(SITE, "public/img/cases")
    out = {"source": "hd/c2_3a/*/timeline.json and replay_check.json (replayed final state hash matches the recorded one)"}
    for key, d in sides.items():
        t = json.load(open(os.path.join(d, "timeline.json")))
        check = json.load(open(os.path.join(d, "replay_check.json")))
        assert check["render_final_sha"] == check["final_sha"]
        calls = t["calls"]
        out[key] = {
            "success": bool(t["meta"]["success"]),
            "firstAction": round(calls[0]["begin_s"], 1),
            "lastAction": round(calls[-1]["end_s"], 1),
            "end": round(t["episode_wall_s"], 1),
            "actionCalls": len(calls),
            "controlSteps": t["meta"]["control_steps"],
        }
        jpeg(os.path.join(d, "stills/end_hero.jpg"), os.path.join(dest, f"c2_3a-{key}-end.jpg"), 1280)
    shutil.copy(os.path.join(sides["roboPi"], "hero_loop.mp4"), os.path.join(dest, "c2_3a-roboPi-loop.mp4"))
    return out


def fridge(data):
    """e17: RoboCasa365 microwave-defrost-meat, Codex with Claude Opus 5.5 max (fail). Blog Fig 5, card 2."""
    d = os.path.join(data, "hd/e17/codex_max__seCrEHr")
    check = json.load(open(os.path.join(d, "replay_check.json")))
    assert check["render_final_sha"] == check["final_sha"]
    dest = os.path.join(SITE, "public/img/cases")
    jpeg(os.path.join(d, "stills/start_hero.jpg"), os.path.join(dest, "e17-fridge-start.jpg"), 1280)
    jpeg(os.path.join(d, "stills/end_hero.jpg"), os.path.join(dest, "e17-fridge-end.jpg"), 1280)
    shutil.copy(os.path.join(d, "hero_loop.mp4"), os.path.join(dest, "e17-fridge-loop.mp4"))


def main():
    data = sys.argv[1]
    fridge(data)
    with open(os.path.join(SITE, "src/data/ablations.json"), "w") as f:
        json.dump(ablations(data), f, indent="\t")
        f.write("\n")
    with open(os.path.join(SITE, "src/data/fish-replay.json"), "w") as f:
        json.dump(fish(data), f, indent="\t")
        f.write("\n")
    with open(os.path.join(SITE, "src/data/cutting-station.json"), "w") as f:
        json.dump(cutting_station(data), f, indent="\t")
        f.write("\n")
    with open(os.path.join(SITE, "src/data/post.json"), "w") as f:
        json.dump(post(data), f, indent="\t")
        f.write("\n")


main()
