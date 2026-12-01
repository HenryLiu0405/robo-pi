"""Offline performance reporting for the frozen EFE trials (Python standard library)."""

import argparse
from collections import defaultdict
import csv
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
from statistics import mean
import sys
from tempfile import NamedTemporaryFile


HERE = Path(__file__).resolve().parent
RUNTIME = "f4d8fcb8a047f12bd8f5005a8f33526289a7a4cd"
EFE = "1d2b88129a18da4eae5e9867113d02f7462410b0"
MODELS = {"astra": "gpt-6-astra", "sol": "gpt-6.1-sol", "terra": "gpt-6.1-terra", "gemini": "gemini-4-argon"}
WINDOW = {"astra": 20, "sol": 50, "terra": 50, "gemini": 20}
BASELINE = "main/repl"
COUNT_FIELDS = ("model_requests", "provider_attempts", "attempts_with_usage", "attempts_with_cache",
                "attempts_priced", "cache_sample_input", "cache_sample_cached", "writes_ttl_unreported")
VALUE_FIELDS = ("input_tokens", "output_tokens", "total_tokens", "cached_input_tokens", "estimated_api_usd")


def read_json(path):
    return json.loads(path.read_bytes())


def count(value):
    return type(value) is int and value >= 0


def wire_usage(record):
    """Inclusive input and output, cached reads, and writes as a subset of input."""
    usage = record.get("usage")
    if not isinstance(usage, dict):
        return None, None, None, None
    if record.get("api") == "google-generative-ai":
        inp, cached = usage.get("promptTokenCount"), usage.get("cachedContentTokenCount")
        candidates, thoughts = usage.get("candidatesTokenCount"), usage.get("thoughtsTokenCount", 0)
        out = candidates + thoughts if count(candidates) and count(thoughts) else None
        writes = 0
    elif record.get("api") == "openai-responses":
        inp, out = usage.get("input_tokens"), usage.get("output_tokens")
        details = usage.get("input_tokens_details") or {}
        if not isinstance(details, dict):
            details = {}
        cached, writes = details.get("cached_tokens"), details.get("cache_write_tokens", 0)
    else:
        return None, None, None, None
    if not count(inp) or not count(cached) or cached > inp:
        cached = None
    if not count(writes) or cached is None or writes > inp - cached:
        writes = None
    return inp if count(inp) else None, out if count(out) else None, cached, writes


def estimate(card, profile, inp, out, cached, writes):
    rates = card["base_rates"][profile]
    tier = card["long_context"]
    premium = profile in tier["models"] and inp > tier["input_threshold_exclusive"]
    input_cost = ((inp - cached - writes) * rates["input"] + cached * rates["cache_read"]
                  + writes * rates["cache_write_short"])
    output_cost = out * rates["output"]
    if premium:
        input_cost *= tier["input_and_cache_multiplier"]
        output_cost *= tier["output_multiplier"]
    return (input_cost + output_cost) / 1_000_000


def trace_metrics(path, profile, card, archive_count=None):
    blank = dict.fromkeys((*COUNT_FIELDS, *VALUE_FIELDS))
    if not path.is_file():
        return {**blank, "trace_status": "missing"}
    attempts, conflicted = {}, set()
    exchanges = defaultdict(set)
    lines = 0
    try:
        with path.open("rb") as stream:
            for line in stream:
                if not line.strip():
                    continue
                row = json.loads(line)
                exchange, number = row["exchange"], row["attempt"]
                if not isinstance(exchange, str) or not exchange.strip() or not count(number) or number < 1:
                    raise ValueError("invalid attempt identity")
                lines += 1
                key = (exchange, number)
                previous = attempts.get(key)
                if previous is not None:
                    for field in ("api", "model", "host", "request_sha256", "usage"):
                        old, new = previous.get(field), row.get(field)
                        if old is not None and new is not None and old != new:
                            conflicted.add(key)
                    row = {**previous, **{k: v for k, v in row.items() if v is not None}}
                attempts[key] = row
                exchanges[exchange].add(number)
    except (OSError, ValueError, TypeError, KeyError):
        return {**blank, "trace_status": "invalid_or_truncated"}
    # The old Harbor metadata counts lines. It can detect an incomplete archive
    # but cannot reconstruct logical exchanges.
    if (any(max(numbers) != len(numbers) for numbers in exchanges.values())
            or (count(archive_count) and not len(attempts) <= archive_count <= lines)):
        return {**blank, "trace_status": "incomplete"}
    if not attempts and archive_count != 0:
        return {**blank, "trace_status": "empty_unverified"}
    n = len(attempts)
    result = dict.fromkeys((*COUNT_FIELDS, *VALUE_FIELDS), 0)
    result.update(trace_status="conflicting_attempt" if conflicted else "ok",
                  model_requests=len(exchanges), provider_attempts=n)
    result["routes"] = ",".join(sorted({r["host"] for r in attempts.values() if isinstance(r.get("host"), str)}))
    result["models_seen"] = ",".join(sorted({r["model"] for r in attempts.values() if isinstance(r.get("model"), str)}))
    for key, row in attempts.items():
        if key in conflicted:
            continue
        inp, out, cached, writes = wire_usage(row)
        if inp is not None and out is not None:
            result["attempts_with_usage"] += 1
            result["input_tokens"] += inp
            result["output_tokens"] += out
        if cached is not None:
            result["attempts_with_cache"] += 1
            result["cache_sample_input"] += inp
            result["cache_sample_cached"] += cached
        if None not in (inp, out, cached, writes) and row.get("model") == MODELS[profile]:
            result["attempts_priced"] += 1
            result["estimated_api_usd"] += estimate(card, profile, inp, out, cached, writes)
            result["writes_ttl_unreported"] += writes
    if result["attempts_with_usage"] != n:
        result["input_tokens"] = result["output_tokens"] = result["total_tokens"] = None
    else:
        result["total_tokens"] = result["input_tokens"] + result["output_tokens"]
    if result["attempts_priced"] != n:
        result["estimated_api_usd"] = None
    result["cached_input_tokens"] = result["cache_sample_cached"] if result["attempts_with_cache"] == n else None
    return result


def main_plan():
    manifest = (HERE / "tasks.csv").read_bytes()
    if sha256(manifest).hexdigest() != "801043eb5217e8e8a3a37ebdafba2029cf3c1ce383658c3d22339d6011b8e3d3":
        raise ValueError("Use the frozen 180-task manifest")
    for i, task in enumerate(csv.DictReader(manifest.decode().splitlines())):
        for j, profile in enumerate(MODELS):
            yield {**task, "main_index": i * len(MODELS) + j, "profile": profile}


def seconds(timing):
    try:
        start, end = (datetime.fromisoformat(timing[k].replace("Z", "+00:00")) for k in ("started_at", "finished_at"))
        elapsed = (end - start).total_seconds()
        return elapsed if elapsed >= 0 else None
    except (AttributeError, KeyError, TypeError, ValueError):
        return None


def main_expected(row):
    return {"source_commit": RUNTIME, "execution_mode": "repl", "general_skills": "on", "sam3": False,
            "thinking": "medium", "max_images": WINDOW[row["profile"]], "ablation": None}


def manifest_identity(manifest):
    model = manifest["model"]
    return {**manifest, "model_id": model["model"], "source_commit": manifest["prepared_agent"]["source_commit"],
            "sam3": bool(manifest.get("sam3_url")), "thinking": model["thinking"], "max_images": model["max_images"],
            "ablation": manifest.get("ablation")}


def result_row(row, arm, task_dir, chosen, expected):
    values = {k: row[k] for k in ("main_index", "profile", "benchmark", "mode", "task_id", "seed")}
    values.update(arm=arm, attempt=None, artifact_path=None, issue=None, source_commit=None, image_id=None,
                  image_source_sha256=None, routes=None, models_seen=None, success=None,
                  delay_s=None, end_to_end_s=None, trace_status="unavailable")
    if chosen is None:
        dirs = sorted(p for p in task_dir.glob("attempt-*") if p.is_dir() and p.name[8:].isdigit())
        if len(dirs) != 1:
            return {**values, "status": "select_attempt" if dirs else "not_archived"}
        attempt = dirs[0]
    else:
        attempt = task_dir / f"attempt-{chosen}"
        if not attempt.is_dir():
            return {**values, "status": "selected_attempt_missing", "attempt": chosen}
    values.update(attempt=int(attempt.name[8:]), artifact_path=str(attempt))
    path = attempt / "job/manifest.json"
    if not path.is_file():
        return {**values, "status": "missing_manifest"}
    try:
        identity = manifest_identity(read_json(path))
        required = {**expected, "task": row["task_id"], "seed": int(row["seed"]), "mode": row["mode"],
                    "task_digest": row["task_digest"], "cutoff_seconds": int(row["cutoff_seconds"]),
                    "efe_commit": EFE, "harbor_version": "0.23.0", "trial_kind": "evaluation",
                    "model_id": MODELS[row["profile"]]}
        mismatches = [k for k, v in required.items() if identity.get(k) != v]
        if mismatches:
            return {**values, "status": "manifest_mismatch", "issue": ",".join(mismatches)}
        image = identity["prepared_agent"]
        values.update(source_commit=image["source_commit"], image_id=image.get("image_id"),
                      image_source_sha256=image.get("source_sha256"))
        job = path.parent / "jobs" / row["task_id"]
        # The job-level result.json is a different schema. Read the trial result.
        trials = sorted(p for p in job.glob("*/result.json") if p.is_file())
        if len(trials) != 1:
            return {**values, "status": "multiple_trial_results" if trials else "awaiting_result"}
        result = read_json(trials[0])
        if not result.get("finished_at"):
            return {**values, "status": "awaiting_result"}
        task_name = result.get("task_name")
        if task_name is not None and str(task_name).rsplit("/", 1)[-1] != row["task_id"]:
            return {**values, "status": "result_task_mismatch"}
        rewards = (result.get("verifier_result") or {}).get("rewards") or {}
        score = rewards.get("success", rewards.get("reward"))
        scored = score in (0, 1)
        meta = (result.get("agent_result") or {}).get("metadata") or {}
        values.update(status="scored" if scored else "unscored", success=int(score) if scored else None,
                      artifact_path=str(trials[0].parent), delay_s=seconds(result.get("agent_execution")),
                      end_to_end_s=seconds(result))
        values["_trace"] = trials[0].parent / "agent/pi-embodied/model-requests.jsonl", meta.get("model_requests")
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        return {**values, "status": "invalid_archive", "issue": str(error)}
    return values


def summarize(rows):
    groups = defaultdict(list)
    for row in rows:
        for benchmark in (row["benchmark"], "ALL"):
            groups[row["arm"], row["profile"], benchmark, row["mode"]].append(row)
    for (arm, profile, benchmark, mode), planned in sorted(groups.items()):
        scored = [r for r in planned if r["status"] == "scored"]
        s = dict(arm=arm, profile=profile, benchmark=benchmark, mode=mode, planned=len(planned), scored=len(scored),
                 successes=sum(r["success"] for r in scored))
        s["success_rate"] = s["successes"] / len(scored) if scored else None
        for field in ("model_requests", "provider_attempts", "delay_s", "end_to_end_s", *VALUE_FIELDS):
            known = [r[field] for r in scored if r.get(field) is not None]
            s[f"{field}_per_trial"] = mean(known) if known else None
            s[f"{field}_covered_trials"] = len(known)
        s["request_trace_coverage"] = s["model_requests_covered_trials"] / len(scored) if scored else None
        for field in ("model_requests", "provider_attempts", "attempts_with_usage", "attempts_with_cache", "attempts_priced",
                      "cache_sample_input", "cache_sample_cached", "writes_ttl_unreported"):
            s[f"known_{field}"] = sum(r.get(field) or 0 for r in scored)
        denom = s["known_cache_sample_input"]
        s["cache_hit_rate"] = s["known_cache_sample_cached"] / denom if denom else None
        yield s


def write_csv(path, rows):
    fields = list(dict.fromkeys(key for r in rows for key in r))
    with NamedTemporaryFile("w", dir=path.parent, delete=False, newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fields, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    Path(stream.name).replace(path)


def report(entries, output, selections=None):
    choices = {}
    if selections:
        with selections.open(newline="") as stream:
            for r in csv.DictReader(stream):
                key = r["arm"], r["profile"], r["task_id"]
                if key in choices or int(r["attempt"]) < 1:
                    raise ValueError(f"Invalid or duplicate official attempt selection: {key}")
                choices[key] = int(r["attempt"])
    card = read_json(HERE / "api-price-card.json")
    rows = []
    for row, arm, task_dir, expected in entries:
        key = arm, row["profile"], row["task_id"]
        result = result_row(row, arm, task_dir, choices.pop(key, None), expected)
        if "_trace" in result:
            trace, archive_count = result.pop("_trace")
            result.update(trace_metrics(trace, row["profile"], card, archive_count))
        for field in (*COUNT_FIELDS, *VALUE_FIELDS):
            result.setdefault(field, None)
        result["price_card_date"] = card["read_date"]
        rows.append(result)
    if choices:
        raise ValueError(f"Selections outside the requested report: {next(iter(choices))}")
    if not rows:
        raise ValueError("The selected plan is empty")
    output.mkdir(parents=True, exist_ok=True)
    summaries = list(summarize(rows))
    for row in summaries:
        row["price_card_date"] = card["read_date"]
    write_csv(output / "trials.csv", rows)
    write_csv(output / "summary.csv", summaries)
    print(f"{sum(r['status'] == 'scored' for r in rows)} scored / {len(rows)} planned. CSVs: {output}")


def main_entries(root):
    for row in main_plan():
        yield row, BASELINE, root / "trials" / row["profile"] / row["task_id"], main_expected(row)


def add_suite_args(suite):
    suite.add_argument("--root", type=Path, required=True, help="Existing directory containing trials/")
    suite.add_argument("--out", type=Path, required=True)
    suite.add_argument("--selections", type=Path, help="CSV: arm,profile,task_id,attempt")


def report_main(args, parser):
    if not args.root.is_dir():
        parser.error(f"Missing archive root: {args.root}")
    report(main_entries(args.root.resolve()), args.out, args.selections)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    suite = commands.add_parser("suite", help="Backfill the 720 PR #16 rows")
    add_suite_args(suite)
    trace = commands.add_parser("trace", help="Inspect a single saved gateway log outside the formal matrix")
    trace.add_argument("path", type=Path)
    trace.add_argument("--profile", choices=MODELS, required=True)
    args = parser.parse_args()
    if args.command == "trace":
        print(json.dumps(trace_metrics(args.path, args.profile, read_json(HERE / "api-price-card.json")), indent=2))
    else:
        report_main(args, parser)


if __name__ == "__main__":
    main()
