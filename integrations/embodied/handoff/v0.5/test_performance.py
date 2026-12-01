"""Offline regression cases for exchange identity, accounting and official-attempt selection."""

import csv
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import performance as perf


CARD = perf.read_json(perf.HERE / "api-price-card.json")


def attempt(exchange, number, inp=100, cached=50, out=10):
    return {"exchange": exchange, "attempt": number, "api": "openai-responses", "model": perf.MODELS["astra"],
            "host": "primary", "usage": {"input_tokens": inp, "input_tokens_details": {"cached_tokens": cached},
                                         "output_tokens": out, "output_tokens_details": {"reasoning_tokens": 7}}}


class ReportingTests(unittest.TestCase):
    def setUp(self):
        data = TemporaryDirectory()
        self.addCleanup(data.cleanup)
        self.root = Path(data.name)
        self.row, self.arm, self.task, self.expect = next(perf.main_entries(self.root))
        self.log = self.root / "model-requests.jsonl"

    def trace(self, rows, n=None):
        self.log.write_text("".join(json.dumps(r) + "\n" for r in rows))
        return perf.trace_metrics(self.log, "astra", CARD, n)

    def test_exchange_retry_fallback_duplicate_and_compaction(self):
        a1 = attempt("turn", 1)
        a2 = {**attempt("turn", 2), "host": "fallback"}
        compaction = attempt("compact", 1, 20, 0, 3)
        m = self.trace([a1, a2, {**a2, "log_time": "later"}, compaction], 4)
        self.assertEqual((m["model_requests"], m["provider_attempts"], m["attempts_priced"]), (2, 3, 3))
        self.assertEqual((m["input_tokens"], m["cached_input_tokens"], m["output_tokens"]), (220, 100, 23))
        self.assertAlmostEqual(m["estimated_api_usd"], (120 * 10 + 100 + 23 * 50) / 1e6)

    def test_missing_usage_keeps_requests_and_exposes_partial_cache(self):
        m = self.trace([{**attempt("one", 1), "usage": None}, attempt("one", 2)])
        self.assertEqual((m["model_requests"], m["provider_attempts"], m["attempts_with_usage"]), (1, 2, 1))
        self.assertIsNone(m["input_tokens"])
        self.assertIsNone(m["estimated_api_usd"])
        self.assertEqual(m["cache_sample_input"], 100)
        # Two terminal records for the same attempt disagree on measured usage.
        dup = self.trace([attempt("a", 1, 100), attempt("a", 1, 200)])
        self.assertEqual((dup["trace_status"], dup["provider_attempts"]), ("conflicting_attempt", 1))
        self.assertIsNone(dup["estimated_api_usd"])

    def test_missing_incomplete_and_verified_zero(self):
        self.assertIsNone(perf.trace_metrics(self.log, "astra", CARD, 0)["model_requests"])
        self.assertIsNone(self.trace([])["model_requests"])
        self.assertEqual(self.trace([], 0)["model_requests"], 0)
        self.assertIsNone(self.trace([attempt("a", 2)])["model_requests"])
        self.assertIsNone(self.trace([attempt("a", 1)], 2)["model_requests"])
        self.log.write_text('{"exchange":')
        self.assertIsNone(perf.trace_metrics(self.log, "astra", CARD)["provider_attempts"])

    def test_cache_weight_long_context_and_gemini_reasoning(self):
        r = attempt("a", 1, 300000, 100000, 2000)
        r["usage"]["input_tokens_details"]["cache_write_tokens"] = 10000
        m = self.trace([r])
        self.assertAlmostEqual(m["estimated_api_usd"], (190000*20 + 100000*2 + 10000*25 + 2000*75)/1e6)
        g = {"api": "google-generative-ai", "usage": {"promptTokenCount": 80, "candidatesTokenCount": 2,
             "thoughtsTokenCount": 8, "cachedContentTokenCount": 10, "totalTokenCount": 90}}
        self.assertEqual(perf.wire_usage(g), (80, 10, 10, 0))
        del g["usage"]["cachedContentTokenCount"]
        self.assertIsNone(perf.wire_usage(g)[2])

    def archive(self, number, success, trace):
        job = self.task / f"attempt-{number}/job"
        trial = job / "jobs" / self.row["task_id"] / "trial-0"
        agent = trial / "agent/pi-embodied"
        agent.mkdir(parents=True)
        r = self.row
        manifest = {"task": r["task_id"], "task_digest": r["task_digest"], "trial_kind": "evaluation",
                    "seed": int(r["seed"]), "mode": r["mode"], "cutoff_seconds": int(r["cutoff_seconds"]),
                    "prepared_agent": {"source_commit": perf.RUNTIME}, "sam3_url": None, "general_skills": "on",
                    "execution_mode": "repl", "efe_commit": perf.EFE, "harbor_version": "0.23.0",
                    "model": {"model": perf.MODELS["astra"], "thinking": "medium", "max_images": 20}}
        (job/"manifest.json").write_text(json.dumps(manifest))
        timing = {"started_at": "2026-11-21T12:00:00+00:00", "finished_at": "2026-11-21T12:00:10+00:00"}
        result = {**timing, "agent_execution": timing, "task_name": "embodied-first-exam/" + r["task_id"],
                  "verifier_result": {"rewards": {"success": success, "replays": 3}},
                  "agent_result": {"metadata": {"model_requests": len(trace)}}}
        (trial/"result.json").write_text(json.dumps(result))
        (agent/"model-requests.jsonl").write_text("".join(json.dumps(x) + "\n" for x in trace))
        return job

    def test_formal_selection_missing_trace_and_idempotent_backfill(self):
        self.archive(1, 1, [attempt("a", 1)])
        job = self.archive(2, 0, [attempt("a", 1), attempt("a", 2)])
        entries = [(self.row, self.arm, self.task, self.expect)]
        out = self.root / "report"
        perf.report(entries, out)
        with (out/"trials.csv").open() as f:
            self.assertEqual(next(csv.DictReader(f))["status"], "select_attempt")
        pick = self.root/"selections.csv"
        pick.write_text("arm,profile,task_id,attempt\n" + f"{self.arm},astra,{self.row['task_id']},2\n")
        perf.report(entries, out, pick)
        before = (out/"summary.csv").read_bytes()
        perf.report(entries, out, pick)
        self.assertEqual(before, (out/"summary.csv").read_bytes())
        with (out/"summary.csv").open() as f:
            s = next(csv.DictReader(f))
        self.assertEqual((s["scored"], s["successes"], s["model_requests_per_trial"], s["provider_attempts_per_trial"]),
                         ("1", "0", "1", "2"))
        self.assertEqual(float(s["delay_s_per_trial"]), 10)
        next(job.rglob("model-requests.jsonl")).unlink()
        perf.report(entries, out, pick)
        with (out/"summary.csv").open() as f:
            s = next(csv.DictReader(f))
        self.assertEqual((s["scored"], s["model_requests_covered_trials"], s["model_requests_per_trial"]), ("1", "0", ""))
        wrong = {**self.expect, "thinking": "high"}
        self.assertEqual(perf.result_row(self.row, self.arm, self.task, 2, wrong)["status"], "manifest_mismatch")

    def test_weighted_cache_and_requests_per_scored_trial(self):
        common = dict(arm="main/repl", profile="astra", benchmark="humanclaw", mode="standard", status="scored", success=0)
        a = {**common, **self.trace([attempt("s", 1, 100, 100, 1)])}
        b = {**common, **self.trace([attempt("s", 1, 900, 0, 1), attempt("b", 1, 1000, 0, 1)])}
        pending = {**common, "status": "not_archived"}
        s = next(perf.summarize([a, b, pending]))
        self.assertEqual((s["model_requests_per_trial"], s["provider_attempts_per_trial"]), (1.5, 1.5))
        self.assertEqual((s["cache_hit_rate"], s["planned"], s["scored"], s["request_trace_coverage"]), (.05, 3, 2, 1))


if __name__ == "__main__":
    unittest.main()
