"""Offline commands for saved Robo-Pi runs. Uses only the Python standard library."""

import argparse
from collections import Counter
import json
from pathlib import Path

from .analysis import analyze, compare, summary
from .results import number, trials


LABELS = {
    "success_rate": "Success rate", "elapsed_s": "Episode time (s)", "control_steps": "Control steps",
    "requests": "Provider requests", "exchanges": "Model exchanges", "inference_s": "Provider time (s)",
    "mean_request_s": "Mean request (s)", "input_tokens": "Input tokens", "output_tokens": "Output tokens",
    "cached_tokens": "Cached tokens", "cache_hit_rate": "Cache hit rate", "estimated_usd": "Estimated cost (USD)",
    "cells": "Python cells", "tool_calls": "Tool calls", "submissions": "Action submissions",
    "completed": "Completed", "scheduled": "Scheduled", "action_errors": "Action errors",
    "observations": "Observations",
}


def add_commands(commands):
    for name, help_text in (("analyze", "Analyze a saved trial or runs directory"),
                            ("compare", "Compare two runs by task, seed and digest")):
        command = commands.add_parser(name, help=help_text, description=help_text)
        command.add_argument("directory", type=Path, metavar="DIR" if name == "analyze" else "BASELINE",
                             help="Trial or runs directory, or demo for the bundled trial" if name == "analyze" else "Baseline directory")
        if name == "compare":
            command.add_argument("experiment", type=Path, metavar="EXPERIMENT")
        command.add_argument("--json", action="store_true", help="Write a machine-readable report to stdout")
        command.add_argument("--prices", type=Path, help="JSON prices per model in USD per million tokens")


def load_prices(path):
    if path is None:
        return {}
    prices = json.loads(path.read_text())
    if not isinstance(prices, dict):
        raise ValueError("Expected a JSON mapping from model IDs to prices")
    for model, price in prices.items():
        if not isinstance(price, dict) or any(number(price.get(k)) is None or price[k] < 0
                                              for k in ("input", "cached_input", "output")):
            raise ValueError(f"Provide nonnegative input, cached_input and output rates for {model}")
    return prices


def fmt(name, value, delta=False):
    if value is None:
        return "—"
    if name in ("cache_hit_rate", "success_rate"):
        return f"{value * 100:+.2f} pp" if delta else f"{value:.2%}"
    if name == "estimated_usd":
        return f"{value:+.6f}" if delta else f"{value:.6f}"
    return (f"{value:+,.3f}" if delta else f"{value:,.3f}").rstrip("0").rstrip(".")


def counts(summary):
    return (f"{summary['passed']}/{summary['valid']} passed ({fmt('success_rate', summary['success_rate'])})  "
            f"{summary['errors']} errors  {summary['unscored']} unscored")


def breakdown(counter):
    return ", ".join(f"{k} ×{v}" for k, v in Counter(counter).most_common()) or "—"


def print_analysis(result):
    print("Robo-Pi · Trial analysis    " + counts(result["summary"]))
    for item in result["trials"]:
        seed = f"    seed {item['seed']}" if item["seed"] is not None else ""
        print(f"\n{item['task'] or item['trial']}{seed}    {item['status']}    "
              f"reward {fmt('reward', item['reward'])}    {item['configuration']['model'] or '—'}")
        if item["reason"]:
            print(f"  Reason                 {item['reason']}")
        for key, label in LABELS.items():
            if key in item["metrics"]:
                print(f"  {label:<22} {fmt(key, item['metrics'][key])}")
        usage = item["usage"]
        print("  Skills read           ", breakdown(usage["skills_read"]))
        print("  Skills delivered      ", ", ".join(usage["skills_delivered"] or []) or "—")
        print("  Tools called          ", breakdown(usage["tool_calls"]))
        print("  Tool errors           ", breakdown(usage["tool_errors"]))
        print("  Submission receipts   ", breakdown(usage["submission_statuses"]))
        for skill, tools in usage["tools_after_read"].items():
            print(f"  Later cells after {skill}    {breakdown(tools)}")
        for link in usage["proposals"]:
            print(f"  {link['tool'] or '?'}    {link['proposal_id']} → {link['request_id']}    "
                  f"{link['status']}    executed rows {fmt('rows', link['executed_rows'])}")
        if peak := usage.get("slowest_cell"):
            print(f"  Slowest cell           #{peak['cell']}   {peak['seconds']:.3f}s   {', '.join(peak['tools'])}")
        for key, label in (("slowest_request_s", "Slowest request (s)"),
                           ("largest_request_input_tokens", "Largest input (tokens)")):
            if peak := usage.get(key):
                print(f"  {label:<22} #{peak['request']}   {fmt(key, peak['value'])}")
    if len(result["trials"]) > 1:
        for key in ("skills_read", "skills_delivered", "tool_calls", "tool_errors"):
            print(f"  Total {key.replace('_', ' '):<16} {breakdown(result['totals'][key])}")


def print_comparison(result):
    print("Robo-Pi · Comparison")
    for key in ("baseline", "experiment"):
        print(f"  {key.title():<14} {counts(result[key])}")
    print(f"\n{len(result['matched'])} matched pairs · means over pairs with both values")
    if result["matched"]:
        print(f"{'Metric':<23} {'Baseline':>14} {'Experiment':>14} {'Change':>14} {'Pairs':>7}")
        for key, label in LABELS.items():
            row = result["metrics"][key]
            print(f"{label:<23} {fmt(key, row['baseline']):>14} {fmt(key, row['experiment']):>14} "
                  f"{fmt(key, row['delta'], True):>14} {row['n']:>7}")
    for pair in result["matched"]:
        changes = []
        for key, (a, b) in pair["differences"].items():
            if isinstance(a, dict) or isinstance(b, dict):
                a, b = a or {}, b or {}
                names = sorted(k for k in a.keys() | b.keys() if k not in a or k not in b or a[k] != b[k])
                changes.append(f"{key} ({', '.join(names)})")
            else:
                changes.append(f"{key} {a} → {b}")
        print(f"  {pair['task']} seed {pair['seed']}    " + (" · ".join(changes) or "same recorded configuration"))
    for row in result["excluded"]:
        print(f"  Excluded {row['side']} {row['trial']}    {row['reason']}")


def report(args):
    try:
        prices = load_prices(args.prices)

        def read(directory):
            items = [analyze(t, prices) for t in trials(directory)]
            if not items:
                raise ValueError(f"No trial evidence under {directory}")
            return items

        directory = args.directory
        if args.command == "analyze" and directory == Path("demo") and not directory.exists():
            directory = Path(__file__).resolve().parents[1] / "tui/fixtures/trials/c3_3a-retrieve-meat"
        left = read(directory)
        if args.command == "compare":
            result = compare(left, read(args.experiment))
            render = print_comparison
        else:
            totals = {}
            for key in ("skills_read", "skills_delivered", "tool_calls", "tool_errors"):
                count = Counter()
                for item in left:
                    count.update(item["usage"][key] or {})
                totals[key] = dict(count)
            result = {"summary": summary(left), "totals": totals, "trials": left}
            render = print_analysis
        if args.json:
            print(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False))
        else:
            render(result)
    except (OSError, ValueError) as error:
        raise SystemExit(f"robo-pi: {error}") from error


def main():
    parser = argparse.ArgumentParser(prog="robo-pi")
    add_commands(parser.add_subparsers(dest="command", required=True))
    report(parser.parse_args())


if __name__ == "__main__":
    main()
