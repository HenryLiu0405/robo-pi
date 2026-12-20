<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/robo-pi-logo-dark.svg">
    <img src="docs/assets/robo-pi-logo-light.svg" alt="Robo-Pi logo" width="96" height="96">
  </picture>
</p>

<h1 align="center">Robo-Pi — The minimal harness for robots</h1>

<p align="center">
  <a href="#replay-a-real-trial">Replay a trial</a> · <a href="#analyze-and-compare">Analyze and compare</a> · <a href="#two-ways-in">Quick starts</a> · <a href="#terminal-ui">Terminal UI</a> · <a href="integrations/embodied/GUIDE.md">Developer guide</a>
</p>

<!-- Add the homepage and research post links here when published. -->

Plug any model into a robot. Robo-Pi is [Pi](https://github.com/earendil-works/pi), unmodified, with Pi's built-in tools switched off. The model gets one tool: a Python REPL that stays open for the whole episode, with the robot already connected. A small execution layer underneath handles the part a model cannot write for itself: it gates every action, returns a receipt for each one, and runs the model's controllers at the robot's rate. Everything else, from perception to geometry to planning, is left to the model or to optional Skills and Tools.

- **Same success, fewer tokens.** With Gemini 4 Argon on the same 79 tasks at three reasoning efforts, Robo-Pi solved 67 of 237 attempts and Codex 66, at 43% of Codex's input tokens per attempt.
- **One tool.** The model writes Python in a persistent session. Functions, variables and observations it creates stay there for the next cell.
- **Your model plugs in as a Tool.** A VLA, world-action model, VLN model or RL policy registers as a Python function or an HTTP call, and the language model decides when to call it.
- **Every action is gated and receipted.** All action paths go through one function, so a Tool's actions pass the same gate as the model's own.
- **A controller at the robot's rate.** Trajectories and model-written controllers run at the control step, inside a cell or, in realtime tasks, in the background.

All results are from simulated robots on the [Embodied First Exam (EFE)](#evaluate-on-efe) benchmarks.

## Replay a real trial

Watch a simulated robot retrieve meat from a kitchen in RoboCasa365. Step through the camera frames, Python cells and action receipts from a recorded run. From the repository root with Node 22.19+ installed, run these commands. Playback needs no model key, simulator or GPU.

```sh
npm ci --ignore-scripts
bin/robo-pi replay demo
```

Press `?` for playback controls. To inspect the same trial with Python 3.12+ alone, run `bin/robo-pi analyze demo`. The recording contains 67 model requests, 66 Python cells and 15 action submissions covering 916 control steps.

## Two ways in

<a name="run-a-custom-tool-on-a-recorded-observation"></a>

### You build robot models: run your Tool on a recording

Wrap a VLA, world-action model, VLN model or RL policy as a Tool. This runs one cell in the same persistent Python worker the model uses, on a recorded observation, with no simulator, model credential or weights. Python 3.12 or newer, from the repository root:

```sh
python -m pip install -e ./integrations/embodied
export EXAMPLES=integrations/embodied/examples
export ROBO_PI_RUNS="${ROBO_PI_RUNS:-$HOME/.robo-pi/runs}"
mkdir -p "$ROBO_PI_RUNS"
export RUN_ROOT="$(mktemp -d "$ROBO_PI_RUNS/run-XXXXXXXX")"
cp -R "$EXAMPLES/policies" "$RUN_ROOT/my-policies"
python -m pi_embodied local --tool "$RUN_ROOT/my-policies" \
  --observation "$EXAMPLES/observation.json" --output "$RUN_ROOT/recorded" \
  --code 'import json
from pathlib import Path
obs = json.loads(Path("observation.json").read_text())
proposal = robot.call("demo_rl", {"position": obs["position"], "goal": obs["goal"]})
print(proposal["value"])'
```

A Tool bundle is a `tools.py` with a `register(add)` function. Each registration gives a name, a description, a JSON schema and a handler that runs inference locally or calls your service. This is the RL policy from the bundled examples:

```python
import numpy as np
from pi_embodied.registry import Tool
from pi_embodied.schemas import obj

XYZ = {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3}

def policy(ctx, args):
    delta = np.clip((np.asarray(args["goal"]) - args["position"]) * 8, -1, 1)
    return {"action_type": "ee_delta", "actions": [[*delta, 0.0]]}

def register(add):
    add(Tool("demo_rl", "Propose one normalized ee_delta row from measured position and goal.",
             obj({"position": XYZ, "goal": XYZ}, "position", "goal"), policy))
```

The bundled [example Tools](integrations/embodied/examples/policies/tools.py) cover a VLA, a world-action model, a VLN model and an RL policy. A Tool that acts goes through the same gate and receipts as the model's own actions. [Full walkthrough](integrations/embodied/GUIDE.md#run-a-custom-tool-on-a-recorded-observation) · [Helping Robo-Pi use your Tool](integrations/embodied/GUIDE.md#helping-robo-pi-use-your-tool)

<a name="run-an-external-skill-and-tool-on-an-efe-task"></a>

### You build agents or language models: point a model profile at Robo-Pi

Robo-Pi supports OpenAI Responses and Gemini. Save this Responses example as `my-models.json` in the repository root. Replace `my-deployed-model-id` with your deployment ID and set the token and image limits to match it. Keep the API key in your shell.

```json
{
  "my-model": {
    "model": "my-deployed-model-id",
    "api": "openai-responses",
    "auth": "bearer",
    "url_env": "MY_MODEL_BASE_URL",
    "key_env": "MY_MODEL_API_KEY",
    "context_window": 131072,
    "max_output_tokens": 16384,
    "max_images": 20
  }
}
```

Use Bash on Linux x86-64 with Python 3.12+, Node 22.19+ and Docker with Compose v2 and Buildx. For another Responses endpoint, change the base URL and leave off `/responses`.

The quickstart downloads the MetaWorld+ tasks and staging files from [EFE commit `1d2b88129`](https://github.com/mll-lab-nu/embodied-first-exam/commit/1d2b88129a18da4eae5e9867113d02f7462410b0), the revision used for Robo-Pi v0.5. If you set `EFE_ROOT` to an existing compatible checkout, the commands use it without changing its revision.

```bash
python -m pip install -e './integrations/embodied[efe]'
npm ci --ignore-scripts
npm run hydrate:model-data
export ROBO_PI_RUNS="${ROBO_PI_RUNS:-$HOME/.robo-pi/runs}"
mkdir -p "$ROBO_PI_RUNS"
export RUN_ROOT="$(mktemp -d "$ROBO_PI_RUNS/run-XXXXXXXX")"
if [ -z "${EFE_ROOT:-}" ]; then
  export EFE_ROOT="$RUN_ROOT/embodied-first-exam"
  git init -q "$EFE_ROOT"
  git -C "$EFE_ROOT" remote add origin https://github.com/mll-lab-nu/embodied-first-exam.git
  git -C "$EFE_ROOT" fetch --depth 1 --filter=blob:none origin 1d2b88129a18da4eae5e9867113d02f7462410b0
  git -C "$EFE_ROOT" sparse-checkout set scripts tasks/metaworldplus docs images/monitor ci_checks/benchmarks
  git -C "$EFE_ROOT" checkout -q --detach FETCH_HEAD
fi

export MY_MODEL_BASE_URL=https://api.openai.com/v1
read -rs -p "Model API key (hidden) " MY_MODEL_API_KEY
printf '\n'
export MY_MODEL_API_KEY

python -m pi_embodied doctor --profiles my-models.json --task metaworldplus-reach-i00-standard
python -m pi_embodied image-context --tag pi-embodied:extensions --output "$RUN_ROOT/image"
docker build --tag pi-embodied:extensions --file "$RUN_ROOT/image/Containerfile" "$RUN_ROOT/image"
python -m pi_embodied prepare --environment docker \
  --efe-root "$EFE_ROOT" --task metaworldplus-reach-i00-standard \
  --profiles my-models.json --profile my-model \
  --agent-image "$RUN_ROOT/image/agent-image.json" --output "$RUN_ROOT/reach"
```

Doctor checks the selected task and the names of the required environment variables. On the first run, the image check can report a missing image until the build finishes. `prepare` writes `job.json` and `manifest.json` under `$RUN_ROOT/reach`. The next command starts the simulator and uses your model credentials.

```sh
harbor run --yes --config "$RUN_ROOT/reach/job.json"
```

Run `bin/robo-pi analyze "$RUN_ROOT/reach"` to see the verdict and [inspect the evidence](integrations/embodied/GUIDE.md#inspect-the-trial). A model or simulator error can leave a zero in `verifier/reward.txt`. The report keeps that value and labels the trial `ERROR` so it stays out of the success rate.

The built-in profiles (`astra`, `sol`, `terra`, `gemini`) are in [models.json](integrations/embodied/models.json). [Full walkthrough with an external Skill and Tool](integrations/embodied/GUIDE.md#run-an-external-skill-and-tool-on-an-efe-task) · [Model profiles](integrations/embodied/GUIDE.md#model-profiles)

## How it works

Robo-Pi runs two loops on two clocks.

- **Slow loop.** The model thinks for seconds to minutes, then sends Python to its one tool. Each call runs as a cell in a persistent worker process, so variables, functions and imports survive between cells. A cell is synchronous: when it sends an action, the code waits for the simulator's reply and can read the receipt straight away. Cells have no timeout of their own; the trial deadline bounds them.
- **Fast loop.** Code runs at the robot's control step inside a cell, as a trajectory or through `robot.run_episode("gen.py")` with a model-written controller. In standard tasks the simulator waits while the model thinks. In realtime tasks it does not, so the model can start a controller in the background that keeps acting between turns, then stop it.
- **Gate and receipts.** Every action path goes through one function. The first action is refused until a Skill's full text has reached the model in a request, so reading a method and acting happen in different turns. A running controller owns movement, so actions from any other source are refused. Every action gets a receipt.
- **Nothing is pushed to the model.** It sees receipts and images in the tool result when its cell ends, or by asking in a later cell.

```mermaid
flowchart LR
    M["Language model<br/>(any provider)"] -- "python(code)" --> C["Persistent Python cell<br/>state survives between cells"]
    C -- "output, receipts, images<br/>when the cell ends" --> M
    C -- "actions, run_episode" --> G{"Action gate<br/>one path for every action"}
    B["Background controller<br/>(realtime tasks only)"] -- "actions" --> G
    C -. "start / stop" .-> B
    G -- "rows at the control step" --> S["Robot<br/>EFE simulator"]
    S -- "receipt + observation" --> C
    S -- "observation" --> B
```

Freehand ([Zeng et al., 2026](https://arxiv.org/abs/2612.02442)) makes the same bet for digital tasks: give the model a shell, its own memory and a meter, and let it decide the rest. Robo-Pi applies it to a robot, up to the actuator: the slow, reversible work goes to the model, and the fast, irreversible execution side stays in the runtime.

<a name="terminal-ui"></a>

## Terminal UI

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tui-home-dark.png">
    <img src="docs/assets/tui-home-light.png" alt="Robo-Pi TUI home: start-here actions, skills, tools, models and recent runs, with a replay preview of a recorded trial." width="800">
  </picture>
</p>

A terminal interface built on Pi's own TUI: start a run, follow the model's cells, Tool calls and receipts live, and step back through any finished trial. The features introduced in PRs [#2](https://github.com/HenryLiu0405/robo-pi/pull/2), [#3](https://github.com/HenryLiu0405/robo-pi/pull/3), [#4](https://github.com/HenryLiu0405/robo-pi/pull/4) and [#5](https://github.com/HenryLiu0405/robo-pi/pull/5) are now available on `main`.

```sh
bin/robo-pi                                   # Home
bin/robo-pi skills                            # Library: Skills, Tools, models and runs
bin/robo-pi run                               # New run: a single task, a batch or a recorded cell
bin/robo-pi run local                         # run the demo_rl Tool on the recording, then open Replay
bin/robo-pi replay demo                       # recorded RoboCasa365 trial
bin/robo-pi run --profiles my-models.json     # use the same profiles as the quick start
bin/robo-pi runs                              # browse saved trials, including batch results
bin/robo-pi watch path/to/harbor/jobs              # follow a running trial live
npm run robo -- doctor                        # what this machine can run, and the next fix
```

The quick starts save runs under `~/.robo-pi/runs` by default. Set `ROBO_PI_RUNS` or pass `--runs DIR` to browse another folder. In the same shell, New run picks up `$RUN_ROOT/image/agent-image.json` after the image build.

Inside Pi, `pi -e integrations/embodied/tui/extension.ts` adds the `/robo` command, with `/robo skills`, `/robo run`, `/robo replay DIR` and `/robo doctor`. Press `?` for keys and `g` for the glossary.

## Skills

[35 method notes in 8 groups](integrations/embodied/skills/general) that the model opens with `read_method()` when a step needs one: alignment and placement, articulated controls, dynamic sequences, grasp and transport, navigation and support, perception and localization, tool and material use, and whole-body realtime control. Skills are optional: select, add, replace or drop them per run with `--general-skills`, `--skill`, `--include-skill` and `--exclude-skill`, and choose when reading is required with `--skill-reading`. [Select Skills and Tools](integrations/embodied/GUIDE.md#select-skills-and-tools)

<a name="evaluate-on-efe"></a>

## Evaluate on EFE

Tasks come from the Embodied First Exam simulators, and each task's own verifier grades the final simulator state. Stage one task with `prepare` and run it with `harbor run`, as in the agent quick start above, or stage and run a sequence:

```sh
python -m pi_embodied batch --environment docker --efe-root "$EFE_ROOT" \
  --profiles my-models.json --profile my-model \
  --agent-image "$RUN_ROOT/image/agent-image.json" --output "$RUN_ROOT/batch" \
  --task metaworldplus-reach-i00-standard --task metaworldplus-assembly-i00-standard
```

Add `--prepare-only` to inspect the manifests first, or `--environment podman` on a Podman worker. Each job manifest records the EFE commit, task digest, image and bundle hashes. Each trial records model requests, cells, Tool calls and receipts next to the verifier result. [Evidence in a trial](integrations/embodied/GUIDE.md#run-an-external-skill-and-tool-on-an-efe-task)

## Analyze and compare

Use the saved files to see which Skills reached the model, which Tools it called and which actions the simulator acknowledged. The commands run offline with the Python standard library.

```sh
bin/robo-pi analyze demo
bin/robo-pi analyze "$RUN_ROOT/batch" --json
bin/robo-pi compare path/to/baseline path/to/experiment
```

Only `PASSED` and `FAILED` trials count toward success rate. Reports list `ERROR` and `UNSCORED` separately. Comparisons pair unique trials by task, seed and task digest. Each row shows how many pairs have both measurements. A dash means the evidence is missing. [Metrics, pricing and exclusions](integrations/embodied/GUIDE.md#analyze-and-compare-runs)

<a name="local-verification"></a>

Local checks:

```sh
npm ci --ignore-scripts
npm run hydrate:model-data
python -m pip install -e './integrations/embodied[efe]' pytest requests
python -m pytest -q integrations/embodied/tests
node --experimental-strip-types --test integrations/embodied/tests/image-history.test.ts
npm run test:robo
npm run check
```

## Repository layout

| Path | What it holds |
| --- | --- |
| [`integrations/embodied/`](integrations/embodied) | Robo-Pi: the Pi extension that registers `python(code)`, and the `pi_embodied` Python package |
| [`integrations/embodied/pi_embodied/`](integrations/embodied/pi_embodied) | REPL worker, robot client, gate and receipts, Tools, controllers, trial staging and the CLI |
| [`integrations/embodied/skills/general/`](integrations/embodied/skills/general) | The 35 method notes |
| [`integrations/embodied/examples/`](integrations/embodied/examples) | Example Tools, an example Skill and a recorded observation |
| [`integrations/embodied/models.json`](integrations/embodied/models.json) | Model profiles |
| [`integrations/embodied/tests/`](integrations/embodied/tests) | Integration tests against local provider and EFE fixtures |
| [`packages/`](packages) | Upstream Pi, unchanged |

## Built on Pi

Robo-Pi keeps [Pi](https://github.com/earendil-works/pi)'s packages as they are and adds only the embodied integration. Pi's minimal core is the starting point: Robo-Pi switches off Pi's built-in tools, registers `python(code)` as the only tool, and adds the runtime pieces a model cannot write for itself. For Pi itself (the coding agent, providers, the TUI library and the SDK), see the [upstream README](https://github.com/earendil-works/pi#readme) and the package READMEs under [`packages/`](packages).

## Contributing

Open a PR against `main` to add, change or remove a Skill or Tool. Include the smallest REPL call that exercises it and, for a Tool that moves the robot, a measured receipt. [Contribution guide](CONTRIBUTING.md) · [Instructions for coding agents](AGENTS.md)

## Credits

- [Pi](https://github.com/earendil-works/pi) by Mario Zechner and contributors, the agent Robo-Pi is built on (MIT).
- The Embodied First Exam (EFE) simulators and verifiers, which every result here runs on.
- [Freehand: The Bitter Lesson Comes to Agent Harnesses](https://arxiv.org/abs/2612.02442) (Zeng et al., 2026), the same argument for digital tasks.

MIT licensed. See [LICENSE](LICENSE).
