Real trial: RoboCasa365 retrieve-meat (`robocasa365-retrieve-meat-i00-standard`), Gemini 4 Argon through
Pi-Embodied v0.5 at medium effort, verifier reward 1. It is case c3_3a from the Robo-Pi research blog.

This is a trimmed extract of the Harbor trial directory (`bundles/c3_3a/v0_5_medium__HfMSFR9/trial` in the
Robo-Pi trial-data handoff), small enough to bundle and free of credentials:

- `agent/pi-embodied/resources/repl-cells.jsonl`, `receipts.jsonl` and `observations.jsonl` are the recorded
  rows. Receipts drop their `resources` map; observations keep `id`, `request_id`, `episode`, `captured_at`,
  `images` and the measured part of `meta` (`proprio`, `control_steps`, `done`, `ok`, `reason`, `sim_time_s`,
  `time_s`). Cell `stdout`, `stderr` and `error` are cut at 2000 characters.
- Camera frames keep two of the four cameras (`robot0_agentview_center`, `robot0_eye_in_hand`), downsampled to
  160 px with a 96-colour palette. They are renamed by their new SHA-256 and every reference points at the new name.
  To swap in sharper frames, run `node integrations/embodied/tui/scripts/fixture-frames.ts SOURCE_TRIAL
  integrations/embodied/tui/fixtures/trials/c3_3a-retrieve-meat`: it re-encodes every frame from the source trial as
  JPEG within a byte budget (`--budget`, default 400000) and rewrites the references the same way.
  Raw sensor arrays (`*.npy`, `*.rcb1`) are not included.
- `sessions/*.jsonl` is derived from Pi's session: assistant thinking, text and python code with timestamps, and
  tool results without their content. The task prompt, system prompt, provider signatures and usage are removed.
- `model-requests.jsonl` keeps only token counts per request.
- `verifier/reward.json` and `reward.txt` are copied as is. The replay video, trajectory and grade log are not.
- Container paths under `/logs/agent/pi-embodied/` are made relative.

This trial predates `tool-calls.jsonl` and `repl-actions.jsonl`, so Tool use comes from each cell's
`robotics_tools` counts and there is no proposal chain.
