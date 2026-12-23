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
  <sub>Both simulator recordings play at 4.8× speed. Times show total task duration. <a href="https://henryliu0405.github.io/robo-pi/dev/">Watch both runs on a shared timeline</a></sub>
</p>

<a name="replay-a-real-trial"></a><a name="terminal-ui"></a>

## Get started

Install the CLI on **macOS or Linux** with Git and curl.

```sh
curl -fsSL https://henryliu0405.github.io/robo-pi/install.sh | sh
```

The installer puts `robo-pi` in `~/.local/bin`. It uses Node.js 22.19+ and npm if available, or installs a private copy on x64 and Arm64. Follow any PATH instructions it prints for your current terminal.

Open the terminal UI from any folder.

```sh
robo-pi
```

**Run your model on an EFE task.** Start Docker with Compose v2 and Buildx, or Podman with Compose. Then follow these steps in the [terminal UI](integrations/embodied/tui/README.md#first-live-task).

1. **Models** → **Use existing Pi login** or **Sign in with ChatGPT**. You can also run `robo-pi login` before opening the UI. To use an API key, enter the provider, model ID, base URL and key, then select **Save and use**. Typed keys are saved locally in plaintext with owner-only permissions (`0600`). The optional **Test connection** sends a request that may cost money.
2. **Environments** → **Prepare environment**. Robo-Pi sets up Python, installs Harbor, downloads the pinned EFE tasks and builds the agent image.
3. **Choose an EFE task** → search for `metaworldplus-reach-i00-standard` → press **Enter** to select it. Review the command, then press **Enter** to run or **p** to prepare without calling the model.

**Try a replay first.** Choose **Replay a recorded trial** or open the **RoboCasa365 kitchen task** directly. Playback needs no Python, GPU, simulator or API key.

```sh
robo-pi replay demo
```

Go to **cell 28** for the arm’s first move, or start there with `robo-pi replay demo --step 49`. Compare the Python in the center with the camera view and action receipt on the right. Press `?` for controls.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tui-replay-dark.png">
    <img src="docs/assets/tui-replay-light.png" width="880" alt="Robo-Pi Replay at cell 28 of 66, with the Python trajectory, kitchen camera and receipt for 60 control steps.">
  </picture>
</p>

<details>
<summary>Use your own Python environment</summary>

To use an existing Python 3.12+ virtual environment for the Library, analysis and EFE tasks, activate it and run

```sh
python -m pip install "$HOME/.local/share/robo-pi/current/repo/integrations/embodied[efe]"
export ROBO_PI_PYTHON="$(command -v python)"
robo-pi doctor
```

For live tasks, follow the [EFE quickstart](integrations/embodied/GUIDE.md#run-an-external-skill-and-tool-on-an-efe-task).

</details>

<details>
<summary>Update or remove the CLI</summary>

| Command | What it does |
| --- | --- |
| `robo-pi --version` | Show the installed Git revision. |
| `robo-pi update` | Install the latest `main` revision after checking that replay starts. |
| `robo-pi uninstall` | Remove the managed CLI and its private runtime. Keep your runs and Pi settings. |

The installer uses the repository lockfile with npm lifecycle scripts disabled. It stores the checkout under `~/.local/share/robo-pi`. Keep your own code and runs outside that directory. If needed, it adds `~/.local/bin` to your Bash or Zsh startup files. Set `ROBO_PI_NO_MODIFY_PATH=1` before installation to manage PATH yourself.

</details>

### From source

For development or the [live EFE quickstart](integrations/embodied/GUIDE.md#run-an-external-skill-and-tool-on-an-efe-task), use a checkout with Node.js 22.19+ and npm.

```sh
git clone https://github.com/HenryLiu0405/robo-pi.git
cd robo-pi
npm ci --ignore-scripts
bin/robo-pi
```

Use the same setup screens, or follow the [Python quickstart](integrations/embodied/GUIDE.md#run-a-custom-tool-on-a-recorded-observation) for offline development.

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

**Key findings**

1. Robo-Pi used fewer input tokens on most tasks. A few failed trials accounted for most of the time saved.
2. A robot harness can support more physical interactions with fewer model calls.
3. A tool’s value depends on how well the model can replace it with its own code.
4. Success rates alone cannot tell us whether more reasoning improves robot control.

[Research blog](https://henryliu0405.github.io/robo-pi/blog/) · [Methods and data](https://henryliu0405.github.io/robo-pi/methods/)

<a name="local-verification"></a>

## Contributing

We welcome contributions from the robotics and AI research communities.

- **Skills & Tools** — Share new robot capabilities and reusable strategies.
- **Harness design** — Explore better ways for models to interact with robots.
- **Evaluation** — Add benchmarks, environments and analysis methods.
- **Research** — Share experimental findings, failure cases and insights into robot agent behavior.

### How to contribute

- **Have an implementation?** Fork the repository, push your changes to a branch and [open a pull request](https://github.com/HenryLiu0405/robo-pi/compare) against `main`. First-time contributors can submit directly without opening an issue or seeking prior approval.
- **Have an idea, a research finding or a bug to report?** [Open an issue](https://github.com/HenryLiu0405/robo-pi/issues/new/choose). Choose **Contribution Proposal** to suggest a change or share findings, or **Bug Report** to report a problem.

[Contribution guide](CONTRIBUTING.md) · [Local checks](integrations/embodied/GUIDE.md#local-verification) · [Coding agent instructions](AGENTS.md)

## Acknowledgements and license

Robo-Pi builds on [Pi](https://github.com/earendil-works/pi) by Mario Zechner and contributors. [Embodied First Exam](https://github.com/mll-lab-nu/embodied-first-exam) provides the simulators and verifiers. [Freehand](https://arxiv.org/abs/2612.02442) explores a related approach for digital tasks.

[MIT license](LICENSE)
