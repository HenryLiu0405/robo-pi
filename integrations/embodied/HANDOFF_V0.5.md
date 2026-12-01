# Pi Embodied v0.5 handoff

Pi Embodied runs an EFE episode through native Pi RPC. Harbor supplies the task instruction and verifier. Pi owns the model session, tool calls and compaction. The integration translates the simulator's public interface into tools, preserves the evidence returned by each action, and lets a recorded Python controller take over realtime movement.

Build from runtime commit `f4d8fcb8a047f12bd8f5005a8f33526289a7a4cd`. Use EFE commit `1d2b88129a18da4eae5e9867113d02f7462410b0` and Harbor `0.23.0`. This guide uses the v0.5 feature version recorded in Git. Record the source commit, source hash and resolved image ID for each evaluation.

## Architecture and module map

```mermaid
flowchart TD
    H["Harbor and pinned EFE task"] -->|"instruction and trial settings"| T["Python trial supervisor"]
    T -->|"starts and supervises"| P["Pi RPC and extension"]
    P <-->|"model requests and stream"| G["Local model relay"]
    G <-->|"provider API"| M["Model provider"]
    P <-->|"Native tool calls"| R["Robot tools and public proxy"]
    P <-->|"python cell and results"| K["Persistent Python worker"]
    K <-->|"robot helpers or EFE client"| R
    T -->|"launches and manages"| C["Controller process"]
    C <-->|"actions and feedback"| R
    R <-->|"public EFE protocol"| S["EFE simulator"]
    R -->|"observations and receipts"| A["Trial artifacts"]
    H -->|"runs after the agent"| V["EFE verifier"]
```

### Trial setup, supervision and scoring

`image-context` packages the Pi source and hydrated model definitions into a build context and records the source commit and hash. `prepare` stages a copy of the pinned EFE task, sets the prepared Pi image as the base for the task's agent container, and writes the Harbor job and run manifest. The EFE task supplies the instruction, seed, simulator configuration and verifier. For each run, the manifest ties that task and its digest to the harness image and selected model profile. [efe.py](pi_embodied/efe.py)

Harbor starts the task environment. Its Pi adapter checks the source hash and launches the Python supervisor inside the agent container. The supervisor sets the deadline from the task cutoff and any earlier environment limit. It starts the local robot service and waits for the simulator's public `/spec`. For an evaluation it then starts Pi in RPC mode, sends the Harbor instruction as one `prompt` message, and records the RPC events and termination. Harbor runs the EFE verifier for the official score. The harness result provides termination and public simulator status for diagnosis. [harbor_agent.py](pi_embodied/harbor_agent.py), [trial.py](pi_embodied/trial.py)

### Pi session and model relay

Pi's coding-agent runtime owns the session history, compaction, model turns and tool dispatch in both Native and REPL. The extension translates Pi tool arguments into trial service requests and packages structured data, text and images back into Pi tool results. The model connection uses a separate local relay. Pi receives a trial-local relay token. The supervisor's relay owns provider credentials, selects the configured route and applies the model profile's limits. [Pi CLI](../../packages/coding-agent/src/cli.ts), [extension.ts](extension.ts), [profiles.py](pi_embodied/profiles.py), [gateway.py](pi_embodied/gateway.py)

The relay streams responses back to Pi and records routing, wire effort, timing, image counts and provider-reported usage per attempt. Attempts for the same model request share an exchange ID. Eligible upstream failures may retry or use a configured fallback within the trial deadline. In REPL mode the extension projects recent image attachments into the model context and keeps textual references to omitted images. The relay also applies an image limit on outgoing requests. Saved images remain available by resource ID in the trial. [gateway.py](pi_embodied/gateway.py), [image-history.ts](image-history.ts)

### Native and REPL tool execution

| Interface | What Pi can call | Where the work happens |
| --- | --- | --- |
| Native | Pi's usual coding tools and robot tools such as `robot_spec`, `observe_rgbd` and `submit_actions` when available | The extension registers tool declarations from the robot service and updates them after a spec refresh. Robot tool calls go to that service. Code launched through Bash can also use the shipped `rcb_client.Robot` on the public proxy. |
| REPL | One `python(code)` tool with `robot` and `show` in scope | The kernel executes cells in a persistent Python worker. Variables, imports and arrays persist across cells while the worker stays alive. Both `robot` helpers and the shipped EFE client reach the shared robot service. |

On a task with RGB-D and a compatible action, the Native path can call `observe_rgbd`, use its observation ID for `pixel_to_world`, then send a declared action with `submit_actions`. The REPL path can observe, measure, compute action rows and submit them in one `python` call. Python passes each result directly to the next operation, then returns text and any selected images to Pi. [extension.ts](extension.ts), [repl.py](pi_embodied/repl.py), [repl_worker.py](pi_embodied/repl_worker.py), [repl_robot.py](pi_embodied/repl_robot.py)

### Robot capabilities, observation identity and action receipts

The public `/spec` defines the cameras, action types, kinematics and timing available for the current robot. The robot tool service uses it to expose the applicable tools and validate action arguments. Geometry helpers can work from saved RGB-D and calibration, including calibration attached to captured frames. When configured, SAM3 provides segmentation for grounding on those captured images. Motion helpers use declared action types. Shared method feedback helpers can send a declared world-pose action or use an explicit waypoint-to-joint converter supplied by the caller. [tools.py](pi_embodied/tools.py), [geometry.py](pi_embodied/geometry.py), [grounding.py](pi_embodied/grounding.py), [method_feedback.py](pi_embodied/method_feedback.py)

The Python `Robot` layer handles public EFE reads and effects, including JSON and binary RCB1 messages. It archives a captured observation with its episode, camera data and calibration. It records an action receipt with the request ID, available simulator feedback and the observation ID linked to that response. A network failure after dispatch can leave an action outcome `unknown`. Reusing the same robot tool request ID with identical arguments can return its recorded result, so inspect the receipt before considering another submission. [servers.py](pi_embodied/servers.py), [robot.py](pi_embodied/robot.py), [wire.py](pi_embodied/wire.py), [resources.py](pi_embodied/resources.py)

v0.5 binds the shipped EFE client's `Result` to the same receipt inside the REPL worker. For example, after a native client observes or submits, its result can expose `request_id`, `observation_id`, `receipt`, `feedback` and `images`. The client keeps using the public response format. The local proxy attaches the IDs, and `r.tools` gives the client access to shared measurement helpers. Use the original `Result` or its observation ID to measure the corresponding frame after a later observation arrives. The REPL logs which native operations and robotics tool calls each cell issued, including outcomes recorded before a Python error. [repl_native.py](pi_embodied/repl_native.py), [repl_bridge.py](pi_embodied/repl_bridge.py), [repl_robot.py](pi_embodied/repl_robot.py)

### General method delivery in v0.5

With REPL and general skills enabled, the supervisor renders **35 methods from eight skill entries** for the task's public capabilities. A call to `read_method(name)` selects a method and the cell returns its full text in a separate tool-result block. The relay checks the selected text against the tool call and records `methods_delivered` when the provider opens a successful HTTP response to the request carrying it. [repl_methods.py](pi_embodied/repl_methods.py), [extension.ts](extension.ts), [gateway.py](pi_embodied/gateway.py)

That delivery unlocks simulator effects such as a submit, reset, finish or advancing observation, as well as controller launch. A first cell can take a non-advancing observation and select a method. The model can act in a subsequent turn after the method result reaches the provider. In Native mode, skills use Pi's normal skill discovery. [robot.py](pi_embodied/robot.py), [controller.py](pi_embodied/controller.py), [trial.py](pi_embodied/trial.py)

### Simulator timing and controller ownership

Standard and Realtime describe the task clock. Native and REPL describe the Pi tool interface. Either tool interface can use a Standard or Realtime task. Standard advances through synchronous public calls. The Realtime simulator advances on its own clock, so a background controller can keep sending actions between model turns. The controller manager gives one child process exclusive ownership of simulator effects through its controller-specific proxy route. Pi can still inspect state and regains movement when the controller stops or exits. [controller.py](pi_embodied/controller.py), [servers.py](pi_embodied/servers.py), [robot.py](pi_embodied/robot.py)

`run_episode` is the recorded controller path for either timing mode. It archives the script, supplied parameters and declared input files, runs the child and waits for completion. Its `run.json` records the boundary states and links the available native trace, measurements and replay inputs. Use simulator feedback such as `control_steps` and `executed_rows` when available to inspect execution. Fields such as `plan_end_step` describe the schedule, and `late_steps` reports lateness when the simulator supplies it. [client.py](pi_embodied/client.py), [controller.py](pi_embodied/controller.py), [tools.py](pi_embodied/tools.py)

A frozen controller regression is a separate Harbor trial. The supervisor verifies the read-only snapshot and runs that controller directly. Offline replay applies policy functions to recorded observations and initial state to compare their raw and clipped action rows. It consumes zero simulator resets. A new live simulator trial produces a new EFE verifier result. [snapshot.py](pi_embodied/snapshot.py), [trial.py](pi_embodied/trial.py), [replay.py](pi_embodied/replay.py)

## Prepare a trial

1. Use a clean checkout of the runtime commit above. Use Python 3.12 or later in a separate environment, Node 22.19 or later, and an allocation with Harbor's Podman support. Install the dependencies below from the Pi repository root. Make the pinned EFE checkout, matching simulator images, and any required NVIDIA CDI device available to the worker. Set `EFE_PODMAN_GPUS` to its assigned CDI device for GPU tasks.
2. Choose a model from [models.json](models.json) (`astra`, `sol`, `terra`, or `gemini`). Export the profile's actual credential on the worker using the named environment variable. For a different deployment, pass `--profiles` with a local JSON file and select its key via `--profile`. Record the backend, route and profile limits. Profiles default to `thinking: medium` when omitted. Keep credentials out of source, image contexts and job artifacts.
3. Set `EFE_ROOT` to the pinned checkout and prepare one fresh task directory per run. This example stages a Standard REPL evaluation with general methods. Run the image build where the registries are reachable, and ensure the allocation's Podman store has that exact image before running Harbor.

```sh
# Start at the root of the PR checkout. Keep the handoff available on the host.
export PI_HANDOFF="$(pwd -P)/integrations/embodied/handoff/v0.5"
git worktree add --detach ../pi-embodied-v0.5-runtime f4d8fcb8a047f12bd8f5005a8f33526289a7a4cd
cd ../pi-embodied-v0.5-runtime

python -m pip install -e './integrations/embodied[efe]'
npm ci --ignore-scripts
npm run hydrate:model-data

export EFE_ROOT=/absolute/path/to/pinned/embodied-first-exam
# For a batch, set RUN_ROOT to a persistent shared directory before this step.
export RUN_ROOT="${RUN_ROOT:-$(mktemp -d)}"
AGENT_IMAGE=localhost/pi-embodied:v0.5

python -m pi_embodied image-context \
  --tag "$AGENT_IMAGE" --output "$RUN_ROOT/image"
podman build --tag "$AGENT_IMAGE" \
  --file "$RUN_ROOT/image/Containerfile" "$RUN_ROOT/image"

python -m pi_embodied prepare \
  --efe-root "$EFE_ROOT" --task robodojo-align-blocks-i00-standard \
  --profile astra --trial-kind evaluation --execution-mode repl --general-skills on \
  --agent-image "$RUN_ROOT/image/agent-image.json" --output "$RUN_ROOT/smoke"
harbor run --yes --config "$RUN_ROOT/smoke/job.json"
```

Add `--transparent-egress` to `prepare` when the worker uses Klone's configured transparent egress. For optional segmentation, pass either `--sam3-url` with a service reachable from inside the agent container or `--sam3-root` with the prepared sidecar bundle (Python packages, service and model sources, checkpoint). The sidecar mode requires Podman and an assigned CDI GPU. Check service readiness inside the trial setup before using segmentation in an evaluation.

| Job choice | Flags | Expected behavior |
| --- | --- | --- |
| Native evaluation | `--execution-mode native` | Pi's usual coding tools and the robot capabilities available in the current task. With `--general-skills on`, Pi discovers the eight skill entries through its native skill interface. |
| REPL evaluation | `--execution-mode repl` | One persistent `python(code)` tool with `robot` and `show` preloaded. General skills default to off. With `--general-skills on`, the first effect needs a delivered `read_method` result. |
| Frozen controller regression | `--trial-kind regression --snapshot /path/to/manifest.json` | Use native mode and omit the model profile. The hash-verified script, optional parameters and inputs are mounted read-only. Harbor grades that archived controller run. |

## Main evaluation

Run the released v0.5 REPL on all Standard and Realtime tasks in the four benchmarks below. Report **Standard as the primary result** and **Realtime separately**.

Use the same frozen agent image for every trial. The [batch launcher](handoff/v0.5/run_suite.py) passes `--trial-kind evaluation --execution-mode repl --general-skills on`. Pi uses its original system prompt and a single persistent `python(code)` tool with the released robot capabilities. **SAM3 is off** in the main evaluation. A SAM3-enabled run belongs to a separate ablation.

| Profile | Model | Effort | Max images per request |
| --- | --- | --- | ---: |
| `astra` | `gpt-6-astra` | medium | 20 |
| `sol` | `gpt-6.1-sol` | medium | 50 |
| `terra` | `gpt-6.1-terra` | medium | 50 |
| `gemini` | `gemini-4-argon` | medium | 20 |

### Task matrix

The [180-row task manifest](handoff/v0.5/tasks.csv) records each EFE task ID, timing mode, seed, agent time limit, and task digest. At the pinned revision, every entry uses seed `0` and a 3,600-second agent limit. Each model runs every entry once.

| Benchmark | Standard per model | Realtime per model | Trials across four models |
| --- | ---: | ---: | ---: |
| RoboDojo | 54 | 0 | 216 |
| RoboCasa365 | 50 | 1 | 204 |
| HumanCLAW | 55 | 0 | 220 |
| HumanoidBench | 10 | 10 | 80 |
| **Total** | **169** | **11** | **720** |

### Launch the batch

Complete the single-trial smoke above on the target worker and check its verifier output. Keep the shared image manifest and install the Python environment from the pinned runtime. The batch script and CSV come from this PR's `PI_HANDOFF` directory.

```sh
export SUITE_PYTHON="$(python -c 'import sys; print(sys.executable)')"
mkdir -p "$RUN_ROOT/full-suite"
"$SUITE_PYTHON" "$PI_HANDOFF/run_suite.py" list > "$RUN_ROOT/full-suite/plan.csv"
```

`plan.csv` maps indices `0–675` to Standard and `676–719` to Realtime. On one allocated worker the following command runs all 720 trials serially. Add `--prepare-only --index 0` to inspect the first generated Harbor job under `preflight/` without starting a trial. On a worker configured for transparent egress, add `--transparent-egress`.

```sh
"$SUITE_PYTHON" "$PI_HANDOFF/run_suite.py" run \
  --efe-root "$EFE_ROOT" --agent-image "$RUN_ROOT/image/agent-image.json" \
  --output "$RUN_ROOT/full-suite"
```

For parallel execution, each array worker runs one index. This Slurm example allows four simultaneous trials on a site where `SLURM_JOB_GPUS` gives the assigned Podman CDI device index. Use the site's account, partition and wall time for setup, the agent and grading. Set the GPU binding inside each worker using the site's mapping.

```sh
sbatch --array=0-719%4 --gpus=1 --wrap='
  export EFE_PODMAN_GPUS="nvidia.com/gpu=${SLURM_JOB_GPUS:?expected one assigned GPU}"
  exec "$SUITE_PYTHON" "$PI_HANDOFF/run_suite.py" run \
    --index "$SLURM_ARRAY_TASK_ID" --efe-root "$EFE_ROOT" \
    --agent-image "$RUN_ROOT/image/agent-image.json" --output "$RUN_ROOT/full-suite"'
```

Each formal attempt has its own `trials/<profile>/<task_id>/attempt-N/` directory with `launcher.log`, `job/manifest.json`, `job/job.json`, and Harbor artifacts under `job/jobs/`. A repeated invocation preserves existing attempts, processes the remaining indices, and returns a nonzero status for collisions or launch errors. Keep scored failures and agent timeouts. If infrastructure prevents valid grading, rerun just that index with a fresh attempt number (for example `--index 17 --attempt 2`), retain both directories, and count one official result. Report any unscored trials as coverage gaps.

### Return the results

Run the offline reporter from the reporting checkout, against the existing batch directory. It reads completed Harbor results and relay logs, and rewrites only the two CSVs under `--out`. It works on a partial batch and requires only Python's standard library.

```sh
python "$PI_HANDOFF/run_suite.py" report \
  --root "$RUN_ROOT/full-suite" --out "$RUN_ROOT/reports/main"
```

Provide `trials.csv` with one row per planned index, its status, selected attempt, and artifact path. Include the actual model route and the worker's image ID from `podman image inspect`. Provide `summary.csv` by **model × benchmark × mode**. Pool trials for each model's overall row within the same mode. The targets are 676 Standard results and 44 Realtime results.

| Metric | Reporting rule |
| --- | --- |
| Success rate | EFE verifier successes divided by scored trials. Show the fraction and scored/planned coverage. |
| Delay | Mean agent wall time per scored trial in seconds, from Harbor's `agent_execution` timestamps. Report end-to-end trial wall time separately. |
| Token usage | Mean input and output tokens per scored trial, with cached input shown as a subset. Include provider-reported retries and compaction, counting each provider attempt once. Count reasoning tokens once under the provider's output convention. |
| Cache hit rate | Divide summed cached input by summed input over requests with cache telemetry. Report telemetry coverage and leave unavailable values missing. |
| Cost | Estimate API USD per scored trial with one dated price sheet listing each model's uncached input, cached input, and output rates. Report usage coverage for the estimate. |
| Model requests per trial | Count distinct relay `exchange` IDs within the selected trial, then average over scored trials with usable traces. Report covered/scored alongside the mean. |

The separate `provider_attempts_per_trial` column counts distinct `(exchange, attempt)` pairs, including retries and fallback. A request sent three times contributes one model request and three provider attempts. See the [reporting definitions, price card and official-attempt selection](handoff/v0.5/PERFORMANCE.md).

## Operate and inspect

Start with `robot_spec` in native mode or `print(robot.brief())` in the REPL. The public capability spec gives available cameras, action layouts, units and timing. In the REPL, `robot.help("pixel_to_world")` describes the measurement call. Take an observation and reuse its ID to measure that same frame. With methods on, a first cell can select `read_method("measure-a-feature")` when that method fits the task. End the cell, inspect the full method on the next turn, and use the task's declared action and feedback. Native Python code can use the task's shipped `rcb_client.Robot`.

Standard mode uses synchronous steps. Realtime mode advances on its own clock, so use the recorded controller workflow when the policy must keep submitting between model turns. Inspect controller status and stop the specific controller through the trial manager before taking movement back. See the [control and replay examples](README.md#robot-tools) for `RobotTools().run_episode`, inputs, feedback, measurements and offline comparisons. The task's own instruction specifies its finish and reset behavior.

After a smoke, check `manifest.json` for the source hash, task DIGEST, seed, mode, cutoff and model profile. Check Harbor's `result.json` and verifier artifacts for the score. Under the trial's `agent/pi-embodied/`, use:

- `harness-result.json`, `rpc-events.jsonl`, `pi.stderr.log`, and `sessions/` for termination, model/tool turns and the Pi history.
- `model-requests.jsonl` for each relay attempt's route, effort, timing, image counts and available usage. With REPL methods on, confirm `methods_delivered` appears before the first effect.
- `resources/observations.jsonl`, `resources/receipts.jsonl`, and `resources/repl-cells.jsonl` in REPL mode for frame, action and cell provenance. Use the original receipt to check what executed.
- The workspace's `controller-runs/<id>/run.json` for archived controller inputs, boundary status and measurement or replay references.

For a batch, keep one formal result per task, seed and frozen configuration. Use distinct attempt IDs and preserve logs for failures and retries. Report success from the verifier, completion coverage, observed usage, cache, delay and configuration identity. Record unavailable fields as missing. Compare native and REPL modes or skills on and off as separately labeled configurations.

Run `python -m pytest -q integrations/embodied/tests` and `./node_modules/.bin/tsc -p integrations/embodied/tsconfig.json --noEmit` for local verification with the test dependencies installed. The integration fixtures cover the provider and simulator interfaces. Run a short live Harbor smoke on the actual worker to verify images, model credentials, simulator readiness and grading before allocating a batch.
