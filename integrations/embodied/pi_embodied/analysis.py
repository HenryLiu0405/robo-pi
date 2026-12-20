"""Offline metrics. No registry imports, session content, images, model calls or environment access."""

from collections import Counter, defaultdict
from statistics import mean

from .results import number, outcome, read_object, rows


def total(values):
    """Never price partial token counts, including a failed attempt with no usage record."""
    values = list(values)
    return sum(values) if values and None not in values else None


def tokens(usage):
    if "promptTokenCount" in usage:
        prompt = number(usage.get("promptTokenCount"))
        cached = number(usage.get("cachedContentTokenCount"))
        output = total([number(usage.get("candidatesTokenCount")), number(usage.get("thoughtsTokenCount", 0))])
    else:
        prompt = number(usage.get("input_tokens"))
        cached = number((usage.get("input_tokens_details") or {}).get("cached_tokens"))
        output = number(usage.get("output_tokens"))
    if any(n is not None and n < 0 for n in (prompt, cached, output)):
        return None, None, None
    if cached is not None and prompt is not None and cached > prompt:
        cached = None
    return prompt, cached, output


def model_metrics(requests, model, prices):
    inputs, cached, outputs, delays, costs = [], [], [], [], []
    exchanges = set()
    delivered = set()
    for i, request in enumerate(requests, 1):
        exchanges.add(request.get("exchange") or i)
        delays.append(number(request.get("elapsed_seconds")))
        for entry in request.get("methods_delivered") or []:
            name = entry.get("method") if isinstance(entry, dict) else entry
            if isinstance(name, str):
                delivered.add(name)
        prompt, reused, output = tokens(request.get("usage") or {})
        inputs.append(prompt)
        cached.append(reused)
        outputs.append(output)
        price = prices.get(request.get("model") or model)
        cost = None
        if price and prompt is not None and output is not None:
            if reused is not None:
                cost = ((prompt - reused) * price["input"] + reused * price["cached_input"]
                        + output * price["output"]) / 1_000_000
            elif price["input"] == price["cached_input"]:
                cost = (prompt * price["input"] + output * price["output"]) / 1_000_000
        costs.append(cost)
    n_input, n_cache = total(inputs), total(cached)
    seconds = total(delays)
    metrics = {
        "requests": len(requests), "exchanges": len(exchanges),
        "input_tokens": n_input, "output_tokens": total(outputs), "cached_tokens": n_cache,
        "cache_hit_rate": n_cache / n_input if n_input and n_cache is not None else None,
        "estimated_usd": total(costs), "inference_s": seconds,
        "mean_request_s": seconds / len(delays) if seconds is not None else None,
    }
    peaks = {}
    for field, values in (("slowest_request_s", delays), ("largest_request_input_tokens", inputs)):
        known = [(v, i) for i, v in enumerate(values, 1) if v is not None]
        if known:
            value, index = max(known)
            peaks[field] = {"request": index, "value": value}
    return metrics, sorted(delivered), peaks


def behavior(resources, calls, receipts):
    reads, tools, errors = Counter(), Counter(), Counter()
    first_read, by_cell, proposals = {}, defaultdict(Counter), {}
    calls_by_id = {}
    for row in calls:
        name = row.get("tool")
        if name:
            tools[name] += 1
            if row.get("is_error"):
                errors[name] += 1
            by_cell[row.get("cell")][name] += 1
            if row.get("call_id"):
                calls_by_id[row["call_id"]] = row
        if row.get("proposal_id") and row.get("request_id"):
            proposals[row["request_id"]] = row["proposal_id"]
    for row in rows(resources / "repl-actions.jsonl"):
        if row.get("proposal_id") and row.get("request_id"):
            proposals[row["request_id"]] = row["proposal_id"]

    n_cells, slowest = 0, None
    for row in rows(resources / "repl-cells.jsonl"):
        n_cells += 1
        index = row.get("cell", n_cells)
        for method in row.get("methods", []):
            reads[method] += 1
            first_read.setdefault(method, index)
        if not calls:  # Older trials only have cell counters.
            for name, counts in row.get("robotics_tools", {}).items():
                tools[name] += counts.get("calls", 0)
                errors[name] += counts.get("errors", 0)
                by_cell[index][name] += counts.get("calls", 0)
        duration = number(row.get("elapsed_seconds"))
        if duration is not None and (not slowest or duration > slowest["seconds"]):
            slowest = {"cell": index, "seconds": duration, "tools": sorted(by_cell.get(index, {}))}

    links = []
    for request_id, proposal_id in proposals.items():
        call = calls_by_id.get(proposal_id, {})
        receipt = receipts.get(request_id, {})
        feedback = receipt.get("feedback") or {}
        # A scheduled Realtime command is not proof of physical movement.
        links.append({"tool": call.get("tool"), "cell": call.get("cell"), "proposal_id": proposal_id,
                      "request_id": request_id, "status": receipt.get("status", "no_receipt"),
                      "executed_rows": number(feedback.get("executed_rows"))})
    after = {}
    for name, first in first_read.items():
        following = Counter()
        for index, counts in by_cell.items():
            if isinstance(index, int) and index > first:
                following.update(counts)
        after[name] = dict(following)
    return {"skills_read": dict(reads), "tool_calls": dict(tools), "tool_errors": dict(+errors),
            "tools_after_read": after, "proposals": links, "slowest_cell": slowest, "cells": n_cells}


def configuration(manifest, harness):
    profile = manifest.get("model") or {}
    image = manifest.get("prepared_agent") or {}
    # Only report public identifiers, never the model URL, environment, command or tool arguments.
    config = {"model": harness.get("model") or profile.get("model"), "effort": profile.get("thinking"),
              "api": profile.get("api"), "environment": manifest.get("environment"), "mode": manifest.get("mode"),
              "efe_commit": manifest.get("efe_commit") or harness.get("efe_commit"),
              "source_commit": image.get("source_commit"), "source_sha256": image.get("source_sha256"),
              "skill_reading": manifest.get("skill_reading") or harness.get("skill_reading"),
              "execution_mode": manifest.get("execution_mode") or harness.get("execution_mode")}
    for key in ("skills", "tools", "tool_bundles"):
        items = harness.get(key, manifest.get(key))
        if isinstance(items, list):
            config[key] = {item["name"]: item.get("sha256") or item.get("version")
                           for item in items if isinstance(item, dict) and item.get("name")}
    return config


def analyze(trial, prices=None):
    evidence = trial.evidence
    resources = evidence / "resources"
    harness = read_object(evidence / "harness-result.json")
    grade = read_object(trial.verifier / "reward.json")
    manifest = trial.manifest()
    config = configuration(manifest, harness)
    request_log = evidence / "model-requests.jsonl"
    requests = list(rows(request_log))
    metrics, delivered, peaks = model_metrics(requests, config["model"], prices or {})
    if not request_log.is_file():
        metrics.update(requests=None, exchanges=None)
    # Receipts contain both pending and final rows. A request may also appear in a cell and in repl-actions.
    receipts = {r["request_id"]: r for r in rows(resources / "receipts.jsonl") if r.get("request_id")}
    actions = [r for r in receipts.values() if r.get("operation") in ("/submit", "submit", "submit_named")]
    statuses = Counter(r.get("status", "unknown") for r in actions)
    steps = number(grade.get("control_steps"))
    if steps is None:
        steps = number((harness.get("public_status") or {}).get("control_steps"))
    if steps is None:
        values = [number((r.get("feedback") or {}).get(key)) for r in receipts.values()
                  for key in ("control_steps", "control_steps_total")]
        steps = max((n for n in values if n is not None), default=None)
    observations = number(harness.get("observations"))
    if observations is None and (resources / "observations.jsonl").is_file():
        observations = sum(1 for _ in rows(resources / "observations.jsonl"))
    calls = list(rows(resources / "tool-calls.jsonl"))
    usage = behavior(resources, calls, receipts)
    usage.update(skills_delivered=delivered if any("methods_delivered" in r for r in requests) else None,
                 submission_statuses=dict(statuses), **peaks)
    metrics.update(elapsed_s=number(grade.get("elapsed_s")), control_steps=steps, observations=observations,
                   submissions=len(actions), completed=statuses["completed"], scheduled=statuses["scheduled"],
                   action_errors=sum(statuses[s] for s in ("failed", "not_started", "partial", "unknown")),
                   tool_calls=sum(usage["tool_calls"].values()), cells=usage["cells"])
    if not (resources / "receipts.jsonl").is_file():
        metrics.update(submissions=None, completed=None, scheduled=None, action_errors=None)
    if not (resources / "repl-cells.jsonl").is_file():
        metrics["cells"] = None
        if not (resources / "tool-calls.jsonl").is_file():
            metrics["tool_calls"] = None
    return {"trial": trial.root.name, "task": harness.get("task") or manifest.get("task"),
            "seed": manifest.get("seed"), "task_digest": manifest.get("task_digest"),
            **outcome(trial, harness, grade), "configuration": config, "metrics": metrics, "usage": usage}


def summary(items):
    counts = Counter(item["status"] for item in items)
    n = counts["PASSED"] + counts["FAILED"]
    return {"total": len(items), "valid": n, "passed": counts["PASSED"], "failed": counts["FAILED"],
            "errors": counts["ERROR"], "unscored": counts["UNSCORED"],
            "success_rate": counts["PASSED"] / n if n else None}


def compare(left, right):
    """One-to-one pairing only. Do not cherry-pick an attempt from a duplicate group."""
    groups = defaultdict(lambda: [[], []])
    excluded, pairs = [], []

    def exclude(item, side, reason):
        excluded.append({"side": ("baseline", "experiment")[side], "task": item["task"],
                         "trial": item["trial"], "reason": reason})

    for side, items in enumerate((left, right)):
        for item in items:
            key = item["task"], item["seed"], item["task_digest"]
            if not key[0] or key[1] is None or not key[2]:
                exclude(item, side, "missing task, seed or digest")
            else:
                groups[key][side].append(item)
    for key, sides in groups.items():
        reason = None
        if any(len(side) > 1 for side in sides):
            reason = "duplicate key"
        elif not all(sides):
            reason = "no matching task, seed and digest"
        elif not all(side[0]["valid"] for side in sides):
            reason = "invalid or unscored pair"
        if reason:
            for i, side in enumerate(sides):
                for item in side:
                    exclude(item, i, reason)
            continue
        a, b = sides[0][0], sides[1][0]
        before, after = a["configuration"], b["configuration"]
        differences = {k: [before.get(k), after.get(k)] for k in sorted(before.keys() | after.keys())
                       if before.get(k) != after.get(k)}
        pairs.append((a, b, differences))

    def values(item):
        return {"success_rate": int(item["status"] == "PASSED"), **item["metrics"]}

    metrics = {}
    if pairs:
        for field in values(pairs[0][0]):
            available = [(values(a)[field], values(b)[field]) for a, b, _ in pairs
                         if None not in (values(a)[field], values(b)[field])]
            a, b = (mean(row[i] for row in available) if available else None for i in (0, 1))
            metrics[field] = {"baseline": a, "experiment": b, "delta": b - a if available else None,
                              "n": len(available)}
    matched = [{"task": a["task"], "seed": a["seed"], "task_digest": a["task_digest"],
                "baseline": a["trial"], "experiment": b["trial"], "statuses": [a["status"], b["status"]],
                "differences": diffs} for a, b, diffs in pairs]
    return {"baseline": summary(left), "experiment": summary(right), "matched": matched, "excluded": excluded,
            "metrics": metrics}
