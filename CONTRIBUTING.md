# Contributing to Robo-Pi

Open a pull request against `main` to add, change or remove a Skill, Tool or integration. First-time contributors can submit directly. To try a bundle in your own project, pass `--skill DIRECTORY` or `--tool DIRECTORY` when preparing a trial. [Select Skills and Tools](integrations/embodied/GUIDE.md#select-skills-and-tools)

## Skills and Tools

Include the smallest Python REPL call that exercises your change and tell reviewers how you checked the result. A Tool can ship on its own. If Pi needs help choosing when to use it or interpreting its output, add those instructions to a Skill. For a Tool that moves the robot, include the measured receipt. [Helping Robo-Pi use your Tool](integrations/embodied/GUIDE.md#helping-robo-pi-use-your-tool)

Use a recorded observation to check the interface locally. To measure how Pi uses the extension, run an EFE task and report the task ID, Robo-Pi commit, Skill and Tool selection, and verifier result. [Recorded observation quickstart](README.md#run-a-custom-tool-on-a-recorded-observation) · [EFE trial quickstart](README.md#run-an-external-skill-and-tool-on-an-efe-task)

## Before opening a PR

Run the checks relevant to your change. For changes to the Pi runtime, also run `npm run check` and `./test.sh` from the repository root. If a coding agent helps with the change, start it from the root so it reads the project instructions. [Local verification](README.md#local-verification) · [Coding agent instructions](AGENTS.md)

## Terminal UI

The `replay` and `doctor` screens live in `integrations/embodied/tui`. Its guide covers the folder layout, adding a screen or component, dev mode with fixtures, the theme rules, updating snapshots and adding glossary terms. [TUI guide](integrations/embodied/tui/README.md)

## Issues

For a bug, include the instructions or REPL call, what you expected and what happened. For an EFE trial, include its task ID and the relevant call or receipt. Use a contribution proposal if you want to discuss a change before implementing it. [Open an issue](https://github.com/HenryLiu0405/robo-pi/issues/new/choose)
