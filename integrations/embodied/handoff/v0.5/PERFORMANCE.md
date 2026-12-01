# Reporting the six v0.5 performance metrics

Use the reporting checkout on the host to read existing trial artifacts. Keep a separate checkout for each pinned image and experimental launcher. The reporter opens no network connections, runs no agent and writes only `trials.csv` and `summary.csv` under the chosen output directory. Repeating it with the same inputs produces the same CSVs.

| Primary metric | Source and denominator |
| --- | --- |
| Success rate | EFE verifier successes / scored trials. Keep scored failures and timeouts. Return scored / planned. |
| Delay | Mean Harbor `agent_execution.finished_at - started_at` in seconds over scored trials with valid timestamps. End-to-end wall time has its own column. |
| Token usage | Mean inclusive input and output per scored trial with full usage. Cached reads are a subset of input. Responses output includes reasoning. Gemini output sums candidates and thoughts. Include every unique attempt with usage, including retries and compaction. |
| Cache hit rate | Sum of cached reads / sum of inclusive input on scored trials' attempts that report cache telemetry. The CSV includes both sums and the number of covered attempts. |
| Estimated API cost | Mean estimated USD per scored trial with complete priceable usage. Use the frozen [Standard API price card](api-price-card.json) for every arm. |
| Model requests per trial | For each selected scored trial, count unique `exchange` IDs in `agent/pi-embodied/model-requests.jsonl`. Average these trial counts. See `model_requests_per_trial`, `model_requests_covered_trials`, `scored` and `request_trace_coverage`. |

**Provider attempts** count unique `(exchange, attempt)` pairs within each trial. A fallback after a failed attempt adds one provider attempt to the same exchange. A new compaction exchange contributes one model request. Two exchanges with identical prompts still count separately. The calculation uses the relay trace, including attempts that returned no usage. The legacy `agent_result.metadata.model_requests` is a raw log-line count and serves only as a completeness check. Robot calls, Python cells, Pi tool turns, GPU service calls and route probes stay outside these counts.

**Coverage.** `trials.csv` has a row for each planned trial, including unscored and missing results. Group means cover selected scored rows with a value for that metric. Each mean carries its own covered-trial count. Absent logs, malformed IDs, detectable truncation and unverified empty logs leave request counts blank. An archived empty log corroborated by an explicit zero yields zero. A missing usage record leaves whole-trial token or cost totals blank while preserving known exchange and attempt counts. Cache telemetry can still contribute its measured subset. Conflicting duplicate usage is excluded from accounting. The relay records completed attempt events, so an unlogged in-flight request at process termination cannot be reconstructed.

**Cost.** The reporter reuses the project's [2026-11-15 API-equivalent price card](api-price-card.json). It prices each unique attempt's fresh input, cached reads, measured cache writes and output separately. It applies long-context rates per attempt. For reported writes the v0.5 relay omits TTL, so the estimate applies the common short-TTL rate and records the affected tokens under `writes_ttl_unreported`. All configurations use the same frozen rates for comparison, including Gemini. Actual billing and SAM3 compute remain separate.

**Multiple Harbor attempts.** If more than one `attempt-N` exists for the same arm/profile/task, the row shows `select_attempt` until the operator supplies `--selections official.csv`. Use the existing official infrastructure-rerun decisions. The reporter never selects by score. This CSV example illustrates the format.

```csv
arm,profile,task_id,attempt
main/repl,astra,robodojo-align-blocks-i00-standard,2
```

`summary.csv` groups by arm, profile, benchmark and mode. Rows with `benchmark=ALL` pool trials within that mode. Filter either the benchmark rows or the overall rows when aggregating. `main_index` identifies the matched #16 control for REPL comparisons. Inspect `routes`, `models_seen`, source commit and archive paths in `trials.csv`. Supply the worker-inspected image ID with the returned results when the staged image manifest only records the source hash.

For a single relay log (including a historical pilot or preflight), inspect counts without adding that trial to the formal table.

```sh
python performance.py trace /path/to/model-requests.jsonl --profile sol
```
