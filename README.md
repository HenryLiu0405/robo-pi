<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/robo-pi-header-dark.svg">
    <img src="docs/assets/robo-pi-header-light.svg" width="412" alt="Robo-Pi — The minimal harness for robots">
  </picture>
</h1>

<p align="center">
  <a href="https://henryliu0405.github.io/robo-pi/"><img src="docs/assets/nav/website.svg" height="28" alt="Website"></a>
  <a href="https://henryliu0405.github.io/robo-pi/blog/"><img src="docs/assets/nav/blog.svg" height="28" alt="Blog"></a>
  <a href="#get-started"><img src="docs/assets/nav/get-started.svg" height="28" alt="Get started"></a>
  <a href="integrations/embodied/GUIDE.md"><img src="docs/assets/nav/docs.svg" height="28" alt="Docs"></a>
  <a href="#contributing"><img src="docs/assets/nav/contribute.svg" height="28" alt="Contribute"></a>
</p>

**Robo-Pi gives a vision-language model (VLM) one persistent Python session to control a robot.** The model plans the motion. Robo-Pi executes it at the robot’s control rate and reports what happened.

Bring your own models, Skills and Tools. Robo-Pi builds on [Pi](https://github.com/earendil-works/pi) without changing its core packages.

## See Robo-Pi in action

**Can two robot arms build a three-level tower?** In these RoboDojo simulations, Gemini 4 Argon had the same prompt and reasoning effort. Only the harness changed.

<p align="center">
  <a href="https://henryliu0405.github.io/robo-pi/dev/">
    <img src="docs/assets/tower-comparison.webp" width="880" alt="Generic Pi timed out at 60:02 with the tower down. Robo-Pi placed the green roof and passed verification at 29:41.">
  </a>
  <br>
  <sub>Selected frames from one pair of trials, sped up independently. <a href="https://henryliu0405.github.io/robo-pi/dev/">Watch both runs on a shared timeline</a></sub>
</p>

<a name="replay-a-real-trial"></a><a name="terminal-ui"></a>

## Get started

Replay a recorded **RoboCasa365 kitchen task** in your terminal. You need Git and Node.js 22.19+ for playback. No GPU, simulator or API key required.

```sh
git clone https://github.com/HenryLiu0405/robo-pi.git
cd robo-pi
npm ci --ignore-scripts
bin/robo-pi replay demo
```

Go to **cell 28** for the arm’s first move. Compare the Python in the center with the camera view and action receipt on the right. Press `?` for controls.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tui-replay-dark.png">
    <img src="docs/assets/tui-replay-light.png" width="880" alt="Robo-Pi Replay at cell 28 of 66, with the Python trajectory, kitchen camera and receipt for 60 control steps.">
  </picture>
</p>

<a name="two-ways-in"></a><a name="run-a-custom-tool-on-a-recorded-observation"></a>
<a name="evaluate-on-efe"></a><a name="analyze-and-compare"></a>

| Next step | Walkthrough |
| :--- | :--- |
| Try your own Tool without a simulator | [Run a Python function on a recorded observation](integrations/embodied/GUIDE.md#run-a-custom-tool-on-a-recorded-observation) |
| Run your model on a robot task | [Reach a target in MetaWorld+ with an external Skill and Tool](integrations/embodied/GUIDE.md#run-an-external-skill-and-tool-on-an-efe-task) |
| Evaluate on Embodied First Exam (EFE) | [Run a batch of tasks](integrations/embodied/GUIDE.md#run-a-batch) |
| Compare two agents offline | [Inspect actions, success rates, latency and token usage](integrations/embodied/GUIDE.md#analyze-and-compare-runs) |

## How it works

**Two loops, two clocks.** A model can spend seconds planning a grasp. A controller may need to adjust it many times a second.

![The model exchanges Python code and results with a persistent session. A controller exchanges actions and observations with the robot at each control step.](docs/assets/control-loops.svg)

- **Slow loop.** The model calls one tool, `python(code)`. Variables, functions and observations persist between calls. When the cell finishes, the model sees its output, images and receipts.
- **Fast loop.** A trajectory or controller runs at the robot’s control rate. In realtime tasks, a background controller can keep moving the robot between model turns.

Both loops share one action gate. By default, the model must receive a Skill’s full text before the first move. While a controller is running, only that controller can move the robot.

**Inside cell 28.** The model planned 45 steps of motion and 15 steps holding still, then read the measured joint positions.

```python
traj_to_front = make_joint_traj(q0, q_front, n_move=45, n_hold=15, grip=-1.0)
res_front = robot.execute_joint_trajectory(
    actions=traj_to_front,
    cameras=['robot0_agentview_center', 'robot0_eye_in_hand'], depth=True
)
prop_front = robot.read_proprioception()
```

The [simulator receipt](integrations/embodied/tui/fixtures/trials/c3_3a-retrieve-meat/agent/pi-embodied/resources/receipts.jsonl#L3) confirms **60 of 60 steps** executed in **3.0 seconds** of simulated time. Explore the [terminal UI](integrations/embodied/tui/README.md) or run `bin/robo-pi analyze demo` with Python 3.12+ for an offline report.

<a name="skills"></a>

## Extend Robo-Pi

| Component | What you can change |
| :--- | :--- |
| [Models](integrations/embodied/GUIDE.md#model-profiles) | Connect a language or vision-language model through the OpenAI Responses or Gemini API. |
| [Skills](integrations/embodied/GUIDE.md#select-skills-and-tools) | Choose from [35 Skills in 8 groups](integrations/embodied/skills/general), write your own, or run without Skills. |
| [Tools](integrations/embodied/examples/policies/tools.py) | Wrap a Python function or inference service. Try the VLA, WAM, VLN and RL policy examples. |
| [Controllers](integrations/embodied/GUIDE.md#humanoidbench-walk-realtime) | Use measured joint positions and balance feedback to adjust the next action. |
| [Evaluation](integrations/embodied/GUIDE.md#inspect-the-trial) | Trace the path from a Skill or Tool call to an action, its receipt and the verifier’s result. |

<a name="run-an-external-skill-and-tool-on-an-efe-task"></a>

<details>
<summary>Run an EFE task with your own OpenAI Responses deployment</summary>

Save this example as `my-models.json`, replacing the deployment ID and limits. Set `MY_MODEL_BASE_URL` to the base URL without `/responses` and keep `MY_MODEL_API_KEY` in your shell.

```json
{
  "my-model": {
    "model": "my-deployed-model-id", "api": "openai-responses", "auth": "bearer",
    "url_env": "MY_MODEL_BASE_URL", "key_env": "MY_MODEL_API_KEY",
    "context_window": 131072, "max_output_tokens": 16384, "max_images": 20
  }
}
```

In the [EFE quickstart](integrations/embodied/GUIDE.md#run-an-external-skill-and-tool-on-an-efe-task), replace `--profile astra` with `--profiles my-models.json --profile my-model`.

</details>

## Research

**[How much harness does a robot need?](https://henryliu0405.github.io/robo-pi/blog/)** We tested Gemini 4 Argon across four EFE benchmarks in simulation.

| Question | What we found |
| :--- | :--- |
| How many input tokens did it use? | Robo-Pi succeeded in **67 of 237** attempts and Codex in **66 of 237**. Robo-Pi averaged [43% of Codex’s input tokens per attempt](https://henryliu0405.github.io/robo-pi/blog/#fig-rebuild). |
| Can the model handle execution on its own? | Without [action execution helpers](https://henryliu0405.github.io/robo-pi/blog/#core), the model solved **15 fewer tasks** across 144 valid pairs. |
| Do Skills help? | Without [the 35 Skills](https://henryliu0405.github.io/robo-pi/blog/#skills), the model solved **15 fewer tasks** across 166 valid pairs. |

The first comparison covers 79 tasks at three reasoning levels. The other two each compare a modified version with full Robo-Pi on a 180-task suite. [Methods, exclusions and data](https://henryliu0405.github.io/robo-pi/methods/#noise)

<a name="local-verification"></a>

## Contributing

Open a PR against `main`. Include the smallest Python call that exercises your change and a measured receipt if the Tool moves the robot. A Tool can stand alone. [Pair it with a Skill](integrations/embodied/GUIDE.md#helping-robo-pi-use-your-tool) if the model needs help deciding when to call it or how to use its output.

[Contribution guide](CONTRIBUTING.md) · [Local checks](integrations/embodied/GUIDE.md#local-verification) · [Coding agent instructions](AGENTS.md)

## Acknowledgements and license

Robo-Pi builds on [Pi](https://github.com/earendil-works/pi) by Mario Zechner and contributors. [Embodied First Exam](https://github.com/mll-lab-nu/embodied-first-exam) provides the simulators and verifiers. [Freehand](https://arxiv.org/abs/2612.02442) explores a related approach for digital tasks.

[MIT license](LICENSE)
