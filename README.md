# Robo-Pi

**Test your robotics model inside a Pi agent.** Register a Python function or inference service as a **Tool**, then give Pi a task in the Embodied First Exam (EFE) simulators. A VLA can propose a grasp, a world action model (WAM) can score candidate moves, a VLN model can suggest a waypoint, and an RL policy can supply a control command. The trial records which Tools Pi chose, what the robot did and how EFE scored the outcome.

**[Research blog](https://sleek-shrine-z3v7.here.now/)** · [Why Robo-Pi](https://sleek-shrine-z3v7.here.now/dev/#why) · [Try a recorded observation](#run-a-custom-tool-on-a-recorded-observation) · [Run a live EFE task](#run-an-external-skill-and-tool-on-an-efe-task)

## Why Robo-Pi?

In a RoboCasa365 kitchen, Gemini 4 Argon was asked to move a fish from the fridge to a cutting board. The blog follows two trials with the same model and reasoning effort. These are the final camera frames from each trial.

| Claude Code · 0 robot actions | Robo-Pi · EFE verifier passed |
| :---: | :---: |
| ![The robot faces the open fridge. The fish is still on its plate.](https://sleek-shrine-z3v7.here.now/img/c3_3a_cc_end_f0.jpg) | ![The robot faces the kitchen island. The fish rests on the cutting board.](https://sleek-shrine-z3v7.here.now/img/c3_3a_v05_end_f0.jpg) |

- **State carries across turns.** The model sees one Tool, `python(code)`. A camera observation saved in one cell and a grasp function written in another are both available when Pi is ready to act.
- **Skills guide Tool use.** Pi discovers the robot’s cameras and supported actions through the environment’s public `/spec`. By default, it reads one relevant Skill before moving. The 35 bundled Skills describe when a method applies and what feedback to check. A Skill can also teach Pi when to call your model with `robot.call(name, arguments)`.
- **Control continues between model replies.** A background controller can adjust joint targets as new sensor readings arrive. Each action receipt records the submission status and any feedback the simulator returned.

On 79 matched EFE tasks, Gemini used **43–68% as many input tokens per attempt** with Robo-Pi as with the three coding harnesses in the study. Across three reasoning efforts, Robo-Pi recorded 67 successes in 237 attempts and Codex recorded 66 in 237. [Study design and results](https://sleek-shrine-z3v7.here.now/#s3)

## Get started

Clone Robo-Pi and run the examples from its root.

```sh
git clone https://github.com/HenryLiu0405/robo-pi.git
cd robo-pi
```

- [Select Skills and Tools](#select-skills-and-tools) and [help Robo-Pi use your Tool](#helping-robo-pi-use-your-tool)
- [Robot tools](#robot-tools), [Python cells and controllers](#python-cells-and-controller-regression) and [model profiles](#model-profiles)
- [Run the local checks](#local-verification), [contribute an extension](#contributing) or [reproduce v0.5](#reproducing-v05)

## Run a custom Tool on a recorded observation

From the repository root, use Python 3.12 or newer. This example runs a single cell in the same persistent Python kernel that handles Pi's `python(code)`. It reads a recorded MetaWorld+ reach observation and needs no simulator, model credential or weights.

```sh
python -m pip install -e ./integrations/embodied
export EXAMPLES=integrations/embodied/examples
export RUN_ROOT="$(mktemp -d)"
cp -R "$EXAMPLES/policies" "$RUN_ROOT/my-policies"
```

Open `$RUN_ROOT/my-policies/tools.py`. The `register(add)` function publishes four ordinary Python functions. Each registration supplies a Tool name, description, JSON object schema and handler. Edit the `policy(ctx, args)` function to try your own inference code. It receives the measured tool center point (TCP) position and the target in world metres. [Example Tool bundle](integrations/embodied/examples/policies/tools.py)

```sh
python -m pi_embodied local --tool "$RUN_ROOT/my-policies" \
  --observation "$EXAMPLES/observation.json" --output "$RUN_ROOT/recorded" \
  --code 'import json
from pathlib import Path
obs = json.loads(Path("observation.json").read_text())
proposal = robot.call("demo_rl", {"position": obs["position"], "goal": obs["goal"]})
print(proposal["value"])'
```

The supplied handler returns one `ee_delta` row, approximately `[0.662, 1.0, -0.796, 0.0]`. The recording includes the initial TCP position, the public goal and an 8 × 6 RGB thumbnail from the front camera. The local runner has no simulator endpoint. Its `tools.json` records the loaded implementations. Follow a call's `output` resource ID in `resources/tool-calls.jsonl` to find the prediction in `resources/resources.jsonl`.

| Example Tool | Input | Output |
| --- | --- | --- |
| `demo_vla` | `rgb=obs["rgb"]`, instruction string | Proposed action type and rows |
| `demo_wam` | Position, goal and candidate deltas | A predicted position and score per candidate |
| `demo_vln` | Planar position and waypoint | Next waypoint, planar velocity and stop decision |
| `demo_rl` | Measured position and goal | A single control row |

All four use `robot.call(name, arguments)`. The examples implement deterministic functions so the inputs and outputs are easy to inspect. Replace a handler with local inference or an HTTP request to your model service. Install any extra inference libraries in the environment that runs the handler, including the agent image for an EFE trial. Use `ctx.remaining()` for the request timeout. Pin the weights or service revision with the Tool's optional `version`. Add `--tool-host HOST` to a Harbor job when it needs network access to that service.

For example, a bundle can register a remote policy alongside local Tools.

```python
import json
from urllib.request import Request, urlopen
from pi_embodied.registry import Tool
from pi_embodied.schemas import obj, VECTOR

def infer(ctx, args):
    request = Request("https://inference.example/policy", data=json.dumps(args).encode(),
                      headers={"Content-Type": "application/json"})
    with urlopen(request, timeout=ctx.remaining()) as reply:
        return json.load(reply)

def register(add):
    add(Tool("my_policy", "Suggest joint targets from measured state.",
             obj({"state": VECTOR}, "state"), infer,
             requires=("action:joint_position",), version="my-policy-v1"))
```

A bundle may use package-relative imports and assets beside `tools.py`. Tool handlers run as trusted Python in the trial service. Use `ctx.observation(id)` and `ctx.array(reference)` to load saved evidence. For a handler that performs an action, call the registered action Tool through `ctx.call("submit_actions", arguments)` and return its receipt. This path uses the same delivery gate and action accounting as a submission from the cell.

## Run an external Skill and Tool on an EFE task

This example runs `metaworldplus-reach-i00-standard`, a CPU MuJoCo task. Pi reads an external feedback Skill and can call a local policy Tool to propose actions. Start at the repository root with Python 3.12+, Node 22.19+, Docker and a compatible EFE checkout containing the task, its simulator image or build inputs, and the staging scripts. Export the credential for the model profile you select.

```sh
python -m pip install -e './integrations/embodied[efe]'
npm ci --ignore-scripts
npm run hydrate:model-data
export EFE_ROOT=/absolute/path/to/embodied-first-exam
export RUN_ROOT="$(mktemp -d)"
export EXAMPLES=integrations/embodied/examples
export AGENT_IMAGE=pi-embodied:extensions
cp -R "$EXAMPLES/reach-feedback" "$RUN_ROOT/my-skill"
cp -R "$EXAMPLES/policies" "$RUN_ROOT/my-tools"
```

Build the extension runtime once. The image contains Pi and its pinned model catalogue. Each subsequent preparation snapshots the selected developer bundles.

```sh
python -m pi_embodied image-context --tag "$AGENT_IMAGE" --output "$RUN_ROOT/image"
docker build --tag "$AGENT_IMAGE" --file "$RUN_ROOT/image/Containerfile" "$RUN_ROOT/image"
```

Before preparing the task, set `AZURE_OPENAI_BASE_URL` to your Azure deployment's full base URL ending in `/openai/v1`, and export its credential as `AZURE_OPENAI_API_KEY`. Use `--profiles /path/to/models.json --profile NAME` for another deployment.

```sh
python -m pi_embodied prepare --environment docker \
  --efe-root "$EFE_ROOT" --task metaworldplus-reach-i00-standard --profile astra \
  --agent-image "$RUN_ROOT/image/agent-image.json" --output "$RUN_ROOT/reach" \
  --general-skills off --skill "$RUN_ROOT/my-skill" --tool "$RUN_ROOT/my-tools"
harbor run --yes --config "$RUN_ROOT/reach/job.json"
```

The first provider request declares `python(code)`. Here the only readable Skill is `reach-feedback`. Pi can observe and call `read_method("reach-feedback")` in its first cell. Once the next provider request receives the complete instructions, the example in the Skill reads fresh proprioception, calls `demo_rl`, submits its proposal with `proposal_id`, and reads the measured receipt in one cell. For high-frequency Realtime control, a controller can call the same policy through `RobotTools().call(...)` and submit with its controller-owned EFE client. [Example feedback Skill](integrations/embodied/examples/reach-feedback/SKILL.md)

In `reach/manifest.json`, check the actual EFE commit, seed, task digest, image source hash and bundle hashes. Under Harbor's trial `agent/pi-embodied/` directory, inspect these records.

| Evidence | File and field |
| --- | --- |
| Loaded Skill and Tool versions | `harness-result.json` → `skills`, `tools` |
| Selection and full-text delivery | `resources/repl-cells.jsonl` → `methods`. The following `model-requests.jsonl` entry records `methods_delivered` |
| Inference and execution | `resources/tool-calls.jsonl` links the producing `call_id` to a submission's `proposal_id`. `request_id` identifies its environment receipt in `resources/receipts.jsonl`. The receipt's `submission` resource contains the native request bytes |
| Task success | Harbor's `verifier/reward.txt` or `reward.json` |

The community batch command accepts the same selection flags. Pass `--task` once for each task. It stages all jobs and runs them in order. Append `--prepare-only` to inspect the manifests before launching a simulator.

```sh
python -m pi_embodied batch --environment docker --efe-root "$EFE_ROOT" --profile astra \
  --agent-image "$RUN_ROOT/image/agent-image.json" --output "$RUN_ROOT/batch" \
  --task metaworldplus-reach-i00-standard --task metaworldplus-assembly-i00-standard \
  --skill "$RUN_ROOT/my-skill" --tool "$RUN_ROOT/my-tools"
```

Use `--environment podman` on a Podman worker. Podman preparation calls the checkout's `scripts/efe.py` staging helper. Configure `EFE_PODMAN_GPUS` for tasks that need an assigned GPU.

## Select Skills and Tools

| Operation | Skills | Tools |
| --- | --- | --- |
| Choose a starting set | `--general-skills on` (default) or `off` | `--official-tools on` (default) or `off` |
| Add official entries to an empty starting set | `--include-skill GROUP_OR_METHOD` | `--include-tool NAME` |
| Load a project bundle | `--skill DIRECTORY` containing `SKILL.md` | `--tool DIRECTORY` containing `tools.py` |
| Replace a selected name | `--replace-skill DIRECTORY` with the same frontmatter name | `--tool DIRECTORY --replace-tool NAME` |
| Remove from the combined set | `--exclude-skill GROUP_OR_METHOD` | `--exclude-tool NAME` |

Repeat a selection flag to add more entries. A Skill directory contains `SKILL.md` with a `name` and an applicability `description`. Ship scripts, references and assets beside it. The reader returns the bundle path along with the instructions. A Tool bundle registers Python handlers and their JSON input schemas in `register(add)`. A handler can call local code or an inference service. Add `--tool-host HOST` for an external service and specify capability requirements on the Tool to limit when it appears. `robot.brief()`, `robot.help(name)`, `RobotTools().list()` and `robot.call(name, arguments)` share the selected registry.

`--skill-reading required_before_first_action` is the default. The model can choose any readable official or third-party entry from the selected index. Pi can observe, look up interfaces and compute in the cell that calls `read_method(name)`. Movement and controller starts unlock once a subsequent model request carries the full text. One read satisfies the requirement for that trial. With `--skill-reading on_demand`, Pi can move immediately and read the selected entries at any point. With `--skill-reading off`, the index and reader are absent. Add `--official-tools off` for a Python-only session. Preparation reports a configuration error if required reading has no readable entry.

Each job manifest records the EFE commit, task digest, image identity and hashes for staged bundles. The trial's `harness-result.json` lists available Skill and Tool identities. Inspect `model-requests.jsonl` for delivered methods, `resources/tool-calls.jsonl` for actual calls and `resources/receipts.jsonl` for measured actions. The EFE verifier writes the task score. A recorded proposal can be attached to a submission with `robot.submit(..., proposal_id=proposal["call_id"])`.

Optional grounding uses `--sam3-url URL` for a running service or `--sam3-root DIRECTORY` with a Podman GPU assignment. Saved masks, point and crop workflows also work locally.

## Helping Robo-Pi use your Tool

1. **Publish a simple Tool on its own.** Choose a descriptive name. In `description`, say when to call it, which units the inputs use and what it returns. Include a minimal REPL call. Here `transform_pose` expresses the local origin in the parent frame, with XYZ in metres and the quaternion in `wxyz` order.

   ```python
   robot.transform_pose(pose=[0, 0, 0, 1, 0, 0, 0], transform=[0.1, 0, 0, 1, 0, 0, 0])["value"]["pose"]
   ```

2. **Add a Skill when timing or interpretation matters.** For a VLA, WAM, VLN or RL policy, add a few lines to a relevant Skill or ship a small one with the plugin. Describe the observable cue, the Tool to call, how its output changes the next step and the measured feedback to check. For example, if the gripper is outside tolerance, call `demo_rl` with its measured position and goal. Submit the proposed `ee_delta` and check whether the next observed position is closer to the goal. One Skill can combine several Tools.

3. **Verify that Pi chose the Tool.** A hand-written REPL call checks the interface. To check tool choice, let Pi write its own cells for a natural task instruction that leaves the Tool unnamed, such as “Move the gripper to the target.” Find the Tool name and cell number in `resources/tool-calls.jsonl`. If Pi acts on a proposal, match the Tool's `call_id` to the submission's `proposal_id`, then use that submission's `request_id` to find the measured receipt in `resources/receipts.jsonl`. Report the verifier's task result alongside the trace. [EFE trial quickstart](#run-an-external-skill-and-tool-on-an-efe-task)

## Robot tools

| Area | Tools |
| --- | --- |
| Interface and observations | `robot_spec`, `observe_rgbd`, `read_proprioception`, `save_observation`, `recall_ego` (when skill and ego feedback are declared) |
| Geometry and previews | `pixel_to_world`, `depth_to_pointcloud`, `stereo_triangulate` (with a declared calibrated RGB camera pair), `transform_pose`, `fit_geometry`, `generate_pose_path`, `solve_ik`, `forward_kinematics`, `preview_action` |
| Actions and time | `execute_joint_trajectory`, `submit_actions`, `move_end_effector`, `gripper_control`, `watch`, `return_to_pose` |
| Grounding | `ground_object`, `ground_feature` |

IK and FK use public simulator endpoints. `move_end_effector` sends native `ee_pose` actions on environments that declare them. `watch` can advance simulation. `return_to_pose` moves to a saved or requested pose and defaults to the current episode's first observation. Observation readers and geometry helpers can use saved resource IDs and files in the trial workspace. Action receipts record unknown outcomes without replaying them.

In `gen.py`, `from pi_embodied.client import RobotTools` gives Python access to the same tool service as Pi. `RobotTools().list()` returns the current declarations. `RobotTools().call(name, arguments)` returns `value`, `images` and `isError`. Pass the tool's saved observation ID to reuse an EFE observation captured by `rcb_client.Robot` or Pi.

For HumanoidBench snapshots, `read_proprioception` adds named joint positions and velocities, IMU readings and pelvis tilt in radians from the gravity vector. Missing readings are `null`. To compare a target with a saved joint position, pass one native actuator row as `joint_position_target`. The tool clips the row to `[-1, 1]`, maps it through the declared `range_rad` and reports `target_rad` and `target_minus_position_rad` for matching joints.

The shipped EFE Python client is available inside the Python cell with its usual `SIM_URL`, including the task's lifecycle endpoints. For a Realtime task, use `robot.run_episode("gen.py")` to give a recorded controller the action stream. From a workspace script you can also use `python -m pi_embodied controller start -- python /app/output/gen.py`, inspect it with `controller status` and return movement to Pi with `controller stop`. The task's own instruction describes its available reset and finish operations.

In the background feedback loop, submit the current target without `at` so the server starts the plan at the next control step.

```python
receipt = r.submit("joint_position", row[None], cameras=[]).meta
print("scheduled", {key: receipt[key] for key in ("control_steps", "plan_end_step", "late_steps")}, flush=True)
print("executed control steps", r.status()["control_steps"], flush=True)
```

`control_steps` counts steps the simulator has already executed. `plan_end_step` is the end of the scheduled plan. Read `control_steps` on subsequent feedback and check the verifier's `late_steps` for missed targets.

When the public spec declares joint targets and proprioception, use the same recorded runner for Standard and Realtime.

```python
from pi_embodied.client import RobotTools

report = RobotTools().run_episode("gen.py", params="params.json")
print(report)
```

The runner starts the archived script through the existing controller manager and returns after the script exits or its episode ends. Standard scripts take native synchronous steps. Realtime scripts use the native scheduling API. Each `controller-runs/<id>/run.json` links to the script and parameter copies with their hashes, the boundary status with its time and source, and the executed simulation time. Construct `rcb_client.Robot()` using the supplied `SIM_URL` so `native_trace` links submitted rows and their public receipts to the saved observations. In `gen.py`, read `os.environ["PI_EMBODIED_PARAMS"]` and decide when to reset.

Use `pi_embodied.actions.compose_action` to keep support control active while changing an operation policy. Both updates take the same latest observation and return their owned columns in the declared order.

```python
row = compose_action(spec["action_types"]["joint_position"], obs, reference,
                     (support_channels, support_update), (arm_channels, arm_update))
reply = r.submit("joint_position", row, cameras=[], video="none")
```

Give every unowned channel an explicit value in `reference`. A duplicate owner raises before either update runs. See `episode_example` in the Standard `robot_spec` result for the step-by-step loop.

With a HumanoidBench spec that declares joint ranges, use `step_smooth(spec, meta, target_rad, fraction=0.10, channels=arm_channels)` from `pi_embodied.actions` to interpolate from the latest measured angles. Pass a channel subset to keep finger tendons and other channels without directly measured angles in the reference row.

When the spec also declares a pelvis IMU and foot and link geometry, `robot_spec` includes a runnable `balance_hold_example`. Create the support update with `pi_embodied.balance.balance_hold(spec, stance_rad)`, where `stance_rad` contains the measured leg angles of a planted stance. Give it ownership of `BALANCE_CHANNELS` in `compose_action`. The support update uses the gravity-leveled center of mass relative to the two feet and the pelvis gyro to adjust ankle pitch and hip roll. The height check uses estimated sole geometry, so start with both feet planted.

For stereo, capture both cameras listed in `robot_spec.stereo_camera_pairs` in one observation and pass its ID, the two camera names and pixel correspondences to `stereo_triangulate`. Read each point's validity, reprojection errors and frame. The HumanoidBench head rig's published calibration uses the pelvis reference at zero joint angles. The result names that reference when it uses the rig calibration. For offline processing, call `pi_embodied.geometry.stereo_triangulate(left_pixels, right_pixels, left_calibration, right_calibration, frame=frame)` with matching OpenCV intrinsics and either world-to-camera extrinsics or OpenGL camera poses expressed in the same metric frame.

Before deciding whether to reset, run a separate offline check with `compare_recorded_actions(previous_run_json, old_policy, new_policy, params="params.json")` from `pi_embodied.replay`. Import the previous policy from its archive and save the exact online policy inputs in `observations.jsonl` with `initial_state.json`. Read the clipped channel changes first. Use `replay` and `compare_actions` on perturbed copies of those observations to test whether a measured input still drives the desired support channel.

Pass dependencies such as `inputs=["lqr.npz"]` to archive them with the script. Open their copies by basename under `PI_EMBODIED_INPUTS`. Save `feedback.jsonl` under `PI_EMBODIED_RUN_DIR` to link the control trace in the run record. When you measure forward displacement, write `progress.json` in the same directory with `forward_m` and a `source` such as `room_camera floor landmarks`. Include `start_step` and `end_step` for the frames if available. The run record reports `progress: null` when no measurement was saved.

Pass `compare_to=report["record"]` when launching the next episode. The comparison reports input changes by hash, changed keys in archived JSON parameters and the target stage's status in both trials. Record `target_stage` and optional `stage` in `progress.json`. Under `stages`, record each assessed stage with `reached`, `source` and an optional `step`. Under `metrics`, record each measurement with `value`, `unit`, `source` and optional `stage`, `window`, step range and `evidence`. Use a stable source to identify the measurement method and use evidence for run-specific references. Deltas require matching units, sources, stages and measurement windows. When a record, assessment or matching measurement is unavailable, the comparison reports `unknown`. The current `resets_left` is taken from the public status when available.

For a recorded controller with a declared RGB camera, attach measurements from saved images with `RobotTools().record_measurements(run_id, measurements, compare_to=previous_run_id)`. Use the run ID in `PI_EMBODIED_RUN_ID` while the script runs or the returned `run_id` afterward. Each entry has an `object`, `metric`, `value`, `unit`, `stage`, `source`, and an `image` path or resource reference. Use the same source, including camera and method, when measuring both runs. Record `None` for occluded or unavailable evidence. The runner saves the evidence image by hash. Use `compare_runs(run_id, compare_to=previous_run_id)` to refresh the comparison after adding measurements. Both calls use saved evidence and consume zero control steps and resets.

### HumanoidBench Walk Realtime

For HumanoidBench's public EFE 2.3 Realtime protocol, read the feedback example from Pi's `robot_spec` tool or ordinary Python.

```python
from pi_embodied.client import RobotTools

print(RobotTools().call("robot_spec")["value"]["realtime_example"])
```

The example's `walk_feedback(r, make_gait)` loop runs your gait implementation against the native client. The gait factory receives the public spec and archived parameters. Implement three operations.

- `estimate` uses leg forward kinematics from `spec["proprio"]` and `spec["links"]`. Estimate touchdown and load transfer from sole geometry and motion. Use a plausible planted foot to estimate body velocity from joint velocities and the gyro, then express it in a horizontal heading frame.
- `support_target` starts in double support and shifts the body's weight before lifting a foot. Keep the support foot anchored and use the stance hip and ankle to control pitch, roll and their rates. Use the recovery phase to reestablish support when tilt grows or feedback skips several steps.
- `swing_target` changes the swing leg alone. Use forward speed error and lateral drift relative to the stance foot to adjust the next landing. Limit the reach and slew of the foot targets. Begin with small positive steps and increase speed after stable transfers.

The loop logs each new executed feedback step, the plan boundary, estimated support and velocity, body attitude, and commanded and estimated actual foot positions. Compare grounded poses in the fixed room camera, using each image's `control_steps` and floor landmarks to measure signed forward displacement. For a fall, use the last stable frame when available. Check the verifier's `held_steps`, `late_steps` and environment verdict separately.

Keep `policy(obs, state, params)` importable and return the action rows and next state. The online example saves the initial state, public spec and exact JSON observations passed to the policy. Retrieve their paths from `report["replay"]`. Follow `robot_spec`'s `realtime_replay_example` to replay two policies on those same inputs, or perturb one input and check the affected action channels. The offline calculation consumes zero resets. Pass the public action bounds to compare raw and clipped commands before committing to another physical episode.

On HumanCLAW Nav Chair, pass these arguments to `submit_actions` to turn left 30 degrees and walk 0.4 m.

```json
{
  "action_type": "skill",
  "actions": [[2, 30.0], [0, 0.4]],
  "cameras": ["ego"],
  "video": "none"
}
```

Pi's tool result shows the executed skills, the change in `pelvis_rise_m` in centimeters, the action budget change and the current `ego` image. A turn of at least 90 degrees, the first interaction after that turn, or a repeated interaction can attach a reference view and the executed skills and body readings between the two frames. Mark a target with `recall_ego` using `{"label":"target seat","role":"target"}` to reuse its view in the comparison. Use `{"reference":"target seat","images":"both"}` to retrieve a pair on demand, including from `RobotTools().call("recall_ego", ...)`. The commanded distances and angles come from the executed rows. The contact state is unknown in the HumanCLAW public feedback. Missing readings are `null`.

## Python cells and controller regression

Harbor gives Pi the task instruction. Pi uses its native system prompt, model profiles and session history, including compaction.

Single-task `prepare` and multi-task `batch` both use the Python REPL. Cells share a working directory, imports, functions, arrays and the preloaded `robot` and `show`. Call an existing Tool directly when available. Use `robot.brief()` for cameras, actions, methods and units, `robot.help("pixel_to_world")` for one Tool's parameters and `robot.capabilities()["spec"]` for the full protocol. The public client's `r.ik(...)` and `r.fk(...)` also reuse the environment's geometry routines.

For a camera with calibrated depth, the following cell measures a pixel in one saved observation. The generated Python methods accept the declared tool arguments and return the tool service's `value`, `images` and `isError`. The preloaded `robot.observe()` and `robot.submit()` return the saved `observation_id` from their own response. Scripts using EFE's native client receive its published result type.

```python
camera = robot.brief()["cameras"][0]  # Choose a depth camera for this measurement.
obs = robot.observe(cameras=[camera], depth=True)
point = robot.pixel_to_world(observation=obs.observation_id, camera=camera, pixels=[[0, 0]])
print(point["value"])
```

`robot.submit_named({"channel_name": value})` resolves names against the public action layout. Capture an observation first or supply a complete reference row. Unspecified held targets come from the available public command state and declared incremental channels start at zero. Check the returned `status`, `before`, `after` and `feedback`. For supported EE actions, `ee_residual` compares the submitted target with measured TCP coordinates in the same frame. `reported_plan_residual` identifies the simulator's planning evidence separately. Check either result's status before using it.

Use `show(result.images[0])` for a selected camera or `show("resource:…")` to reopen a saved view. Image numbers follow the order delivered in that tool result, after reserving slots for user attachments. Action feedback identifies its image by resource ID. When a new batch exceeds the model's limit, earlier tool results keep their text and references. For a large cell, read the `images.jsonl` path in its output to recover every displayed resource ID in order. A skill action requesting ego on a robot with body feedback automatically displays the current ego with its readings, including when the cell assigns the result to a variable.

The cell shows stdout, the last expression, errors and action evidence. A long output includes a path to its complete contents. `resources/repl-cells.jsonl` holds the cell records, and `resources/receipts.jsonl` holds the simulator receipts. Actions submitted with the preloaded robot before a Python exception remain in that cell's feedback.

Harbor preparation defaults to `--trial-kind evaluation`. It starts Pi in an empty output workspace with its own simulator episode and budgets. Use this mode for evaluation scores. A `regression` job launches one recorded controller through `run_episode` in a separate simulator. Add `--trial-kind regression --snapshot /path/to/manifest.json` to the preparation command and omit `--profile`. The manifest specifies `script`, optional `params`, `inputs` for its local dependencies, and a `sha256` mapping for all named files. Place the files beside the manifest under distinct filenames. Harbor stages them in a read-only mount. Check `controller_run.launch` in `harness-result.json` for the launched command and SHA-256 hashes, and use the verifier result for the environment verdict.

## Model profiles

| Profile | Deployment | Images per request | Base URL | Credential environment variable |
| --- | --- | ---: | --- | --- |
| `astra` | Azure Responses, `gpt-6-astra` | 20 | `AZURE_OPENAI_BASE_URL` | `AZURE_OPENAI_API_KEY` |
| `sol` | Azure Responses, `gpt-6.1-sol` | 50 | `AZURE_BASE_URL_1` | `AZURE_API_KEY_1` |
| `terra` | Azure Responses, `gpt-6.1-terra` | 50 | `AZURE_BASE_URL_2` | `AZURE_API_KEY_2` |
| `gemini` | Gemini API, `gemini-4-argon` | 20 | Public Gemini endpoint | `GEMINI_API_KEY` |

Custom profiles accept a literal `url` or the name of an environment variable in `url_env`. Preparation adds an optional fallback when its URL is configured.

The profile file defines each deployment and optional Azure routes for the same model ID. The local relay counts serialized images on every model request, including attachments, retained images from earlier turns and tool results. It keeps the latest explicit user attachments and then the newest remaining images up to the profile limit. Pi's session and the stored EFE artifacts retain the full images. The simulator's per-call frame budget applies independently. [Profile definitions](integrations/embodied/models.json)

## Local verification

From the repository root, install the integration and run its checks.

```sh
npm ci --ignore-scripts
npm run hydrate:model-data
python -m pip install -e './integrations/embodied[efe]' pytest requests
python -m pytest -q integrations/embodied/tests integrations/embodied/handoff/v0.5/test_performance.py
node --experimental-strip-types --test integrations/embodied/tests/image-history.test.ts
npm run test:robo
npm run check
./node_modules/.bin/tsc -p integrations/embodied/tsconfig.json --noEmit
```

The integration tests run stock Pi against local provider and EFE fixtures. They check the wire declarations, body delivery, controller and client action gates, image limits, registry selection and traced actions.

## Contributing

First-time contributors can open a PR against `main` to add, update or remove a Skill or Tool. Include a minimal REPL example and how you checked it. For a Tool that moves the robot, include a measured receipt. [Contribution guide](CONTRIBUTING.md) · [Instructions for coding agents](AGENTS.md)

## Reproducing v0.5

The paper evaluation uses runtime `f4d8fcb8a` from the research repository and its original image. Run the reproduction commands from a checkout containing that commit. The handoff lists the pinned EFE checkout and commands for that evaluation. [v0.5 handoff](integrations/embodied/HANDOFF_V0.5.md) · [Reporting v0.5 metrics](integrations/embodied/handoff/v0.5/PERFORMANCE.md)
