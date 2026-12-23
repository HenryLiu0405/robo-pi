Recorded simulation trial: RoboDojo build-tower (`robodojo-build-tower-i00-standard`), Gemini 4 Argon through
Pi-Embodied v0.5 at medium effort, verifier reward 1. It is the Robo-Pi run of the tower comparison on the Robo-Pi
developer page (P15: two ARX X5 arms stack pillars, boards, a plank and a roof into a three-level tower; 46 Python
cells, 898 control steps, verifier passed at minute 30).

This is a trimmed extract of the Harbor trial directory (`robodojo-build-tower-i00-standar__YPxrmZC` in the P15
Robo-Pi trial data), small enough to bundle and free of credentials, laid out like `c3_3a-retrieve-meat`:

- `agent/pi-embodied/resources/repl-cells.jsonl`, `receipts.jsonl` and `observations.jsonl` are the recorded rows.
  Cells drop `image_refs` and `output_files` (the `repl-cells/` folders of displayed images are not included);
  `stdout`, `stderr` and `error` are cut at 2000 characters. Receipts drop their `resources` map; observations keep
  `id`, `request_id`, `episode`, `captured_at`, `images` and the measured part of `meta` (`proprio`, `control_steps`,
  `done`, `ok`, `reason`, `sim_time_s`, `time_s`). Camera calibration and the observation `spec` are dropped.
- Camera frames keep one of the three cameras, `cam_head`, as JPEG (quality 75, the recorded 640x480), renamed by
  the SHA-256 of the JPEG bytes with every reference in observations, receipts and `resources.jsonl` pointing at the
  new name; `resources.jsonl` keeps only those rows. The wrist cameras (`cam_left_wrist`, `cam_right_wrist`), raw
  sensor arrays (`*.npy`, `*.rcb1`) and the model's displayed images are not included. Rebuild with
  `python3 integrations/embodied/tui/scripts/make-tower-fixture.py TRIAL_DIR FIXTURE --cameras cam_head --quality 75 --max-width 640`
  (8 frames, 291 KB: several observations share an identical head frame, so 14 observations need 8 files).
- `sessions/*.jsonl` is derived from Pi's session: assistant text and python code with timestamps, and tool results
  without their content. This model returned no thinking parts. The task prompt, system prompt, provider signatures
  and usage are removed.
- `model-requests.jsonl` keeps only token counts per request. `rpc-events.jsonl` is copied as is (event types, tool
  names and usage only).
- `verifier/reward.json` and `reward.txt` are copied as is. The replay video, trajectory and episode log are not.
- Container paths under `/logs/agent/pi-embodied/` are made relative.

This trial predates `tool-calls.jsonl` and `repl-actions.jsonl`, so Tool use comes from each cell's
`robotics_tools` counts and there is no proposal chain. The robot is driven through the RoboDojo "standard mode"
public client (`r.submit`, `r.get_obs`), so the receipts' operations are `/submit` and `/observe`. Cell 26 is the
first cell whose code produced a trajectory receipt: 150 control steps that pick two pillars and place them.
