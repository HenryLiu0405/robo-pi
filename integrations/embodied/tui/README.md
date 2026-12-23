# Robo-Pi TUI

Terminal screens for Robo-Pi — The minimal harness for robots. Home lists the ways in, with the time and prerequisite of
each. `replay` walks through a recorded trial step by step: what the model thought, the Python cell it ran, the
Tools it called, the actions it sent and what the simulator measured afterwards. `watch` shows the same panes and budgets for a running trial. `doctor` checks what this machine
can run and names the next fix. The Library browses the Skills, Tools, model profiles and runs, and records what
the next run should include. `run` is a form over every `pi_embodied` run path that previews the exact command,
shows what blocks it, and runs it.

After [installing the CLI](../../../README.md#get-started), run `robo-pi` from any folder. From a
[source checkout](../../../README.md#from-source), use `bin/robo-pi` in place of `robo-pi`.

```sh
robo-pi                            # Home
robo-pi login                      # Reuse Pi's ChatGPT login or sign in with a browser
robo-pi models                     # Configure and select a model
robo-pi environments               # Prepare the local environment
robo-pi run                        # New run (also run batch and run local)
robo-pi skills                     # Library (also tools and runs)
robo-pi doctor                     # Check this machine
robo-pi replay demo                # Bundled kitchen trial
robo-pi replay path/to/trial       # Harbor trial or recorded cell
robo-pi watch path/to/job-or-trial # Follow a running trial
```

Inside Pi, `/robo`, `/robo skills`, `/robo run`, `/robo replay DIR`, `/robo watch DIR` and `/robo doctor` open the same screens when Pi loads
`integrations/embodied/tui/extension.ts` as an extension (`pi -e integrations/embodied/tui/extension.ts`).
Press `?` for keys and `g` for the glossary.

## First live task

**1. Connect a model.** From Home, press `m` for **Models**.

**ChatGPT subscription.** Choose **Use existing Pi login** or **Sign in with ChatGPT**. From the terminal,
`robo-pi login` selects the existing login and opens Pi’s browser sign-in only if needed. Add `--use-pi` to
skip browser sign-in entirely or `--model ID` to select a model available to your account.

Pi manages the shared login in `~/.pi/agent/auth.json` or the directory set by `PI_CODING_AGENT_DIR`.
Robo-Pi saves a reference in the model profile. Only short-lived access goes to the EFE task.
If your image predates subscription support, rebuild it with **Prepare environment**.

**API key.** Use `← →` to pick a template or **+ New profile**.
Choose OpenAI Responses, Azure Responses or Gemini. Enter a profile name, deployment or model ID, base URL
and API key. Press `Enter` to edit a field and again to keep it. Use `Ctrl+U` to clear it or `Esc` to cancel.
**Test connection** sends a small request that may incur provider charges. **Save and use** sets the default
for future runs without sending a request.

Robo-Pi saves profiles in `~/.robo-pi/models.json` and typed API keys in `~/.robo-pi/model-credentials.json`.
Both files are owner-only (`0600`). Keys are plaintext. To manage credentials in your shell instead,
use a [custom profile file](../GUIDE.md#configure-the-model) with `robo-pi run --profiles my-models.json`.

**2. Prepare the environment.** Start Docker with Compose v2 and Buildx, or Podman with a Compose frontend.
Open **Environments** (`e` from Home), choose your engine and select **Prepare environment**. Leave both
paths blank for automatic setup, or supply an existing EFE checkout and an `agent-image.json` manifest.

Automatic setup prepares Python 3.12+ and Harbor 0.23.0, fetches MetaWorld+, RoboCasa365, RoboDojo and
HumanoidBench from [EFE revision `1d2b88129`](https://github.com/mll-lab-nu/embodied-first-exam/commit/1d2b88129a18da4eae5e9867113d02f7462410b0),
and builds the agent image. It uses a private copy of uv if Python and uv are unavailable. The first build
can take several minutes. If the engine is unavailable, start it and select **Retry preparation**.
Robo-Pi keeps the completed Python and EFE setup under `~/.robo-pi/environment`.

**3. Choose and review a task.** Select **Choose an EFE task**. Use `← →` to filter by benchmark, type
`metaworldplus reach standard` to search and press `Enter` on `metaworldplus-reach-i00-standard`.
Review the model, task, checks and command in **New run**. Press `p` to stage the job without running
the simulator or calling the model, or `Enter` to start a live trial. Live trials may incur provider charges.
For later runs, open `robo-pi run` and press `/` to browse tasks. Press `Tab` in the picker to type an exact ID.

## Layout

| Path | What it holds |
| --- | --- |
| `main.ts` | Standalone launcher: interactive mode in the alternate screen, or `--print` for one frame. |
| `launch.ts` | Argument parsing and loading the model a screen needs. Shared with `extension.ts`. |
| `extension.ts` | The `/robo` command for Pi. |
| `app.ts` | Routing, key handling, the play timer and image placement. |
| `screens/` | One file per screen. A screen is a pure function of (data, state, context) to `{ lines, images }`. |
| `components/` | Panes and widgets the screens compose: panel, timeline, transcript, evidence, scrubber, camera, overlays. |
| `data/` | Loaders. `trial.ts` reads a trial directory, `evidence.ts` links actions to receipts and frames, `live.ts` tails a running trial and reads its budgets, `player.ts` replays a finished trial into a new directory for dev mode, `doctor.ts` runs or reads a doctor report, `inventory.ts` runs or reads `pi_embodied inventory`, `runs.ts` finds run directories, `selection.ts` holds the next run's selection and `workspace.ts` the data Home and Library share. `newrun.ts` is the New run form, its argv and its checks; `process.ts` runs the commands. |
| `theme/` | The palette and dark/light detection. |
| `keybindings.ts`, `glossary.ts` | Key ids with their defaults, and the glossary terms. |
| `fixtures/` | Trials and doctor reports for dev mode and tests. Each folder has a README saying where it came from. |
| `test/` | Snapshot, loader and theme tests. |

## Adding a screen or component

1. Write the screen in `screens/` as a function that returns a `ScreenFrame` for a given width and height. Keep
   it free of I/O so print mode and snapshots render exactly what the terminal shows.
2. Add a route in `app.ts` and a loader branch in `launch.ts`.
3. Add any new key to `ROBO_KEYBINDINGS` in `keybindings.ts` and match it by id in `app.ts`. Never compare raw
   key strings.
4. Add a fixture if the screen needs data, and add snapshots for it in `test/snapshot.test.ts`.

A component takes the theme and a width and returns lines. It never pads past its width; `components/text.ts`
has `fit`, `wrap` and `spread` for that.

## Home, Library and the runs folder

Home includes model and environment setup. **Run a live EFE task** opens New run. Browse counts come from
`python -m pi_embodied inventory --json`, the readiness strip in the footer from `doctor --json`; both run in the
background and the screens show a loading state until they answer.

Recent runs and the Runs tab list the bundled c3_3a trial plus every run directory found under the runs folder:
`--runs DIR`, else `ROBO_PI_RUNS`, else `~/.robo-pi/runs`. A run directory is a Harbor trial (with
`agent/pi-embodied/`), its `agent/pi-embodied` folder, or a `pi_embodied local --output` directory; the search goes
six folders deep to include `run-*/batch/TASK/jobs/TASK/TRIAL`. The quick starts save runs here automatically.
Use `bin/robo-pi replay demo` to open the bundled trial or `bin/robo-pi analyze demo` to inspect its metrics.
Runs, Replay and Watch distinguish errors and unscored trials from genuine failures. See the
[verdicts and comparison rules](../GUIDE.md#analyze-and-compare-runs).

The Library has one key model on every tab, after k9s: `/` filters, `enter` opens the detail pane (or a run in
Replay), `esc` goes back one level, `tab` moves to the next tab and `space` includes or excludes the selected
Skill or Tool, or picks the model profile. `--skill DIR` and `--tool DIR` add your bundles to the lists.

### The selection for the next run

The Library writes to one `RunSelection` in `data/selection.ts`, kept in the app model while you move between
screens. It stores the stage flags of `pi_embodied prepare` and `batch`, not a copy of the catalogue, so a New run
screen can read it directly and `selectionFlags` turns it into those flags:

```ts
interface RunSelection {
	skills: { include: string[]; exclude: string[] };                 // --include-skill / --exclude-skill, group or method
	tools: { include: string[]; exclude: string[]; bundles: string[] }; // --include-tool / --exclude-tool, --tool DIR
	profile: string | null;                                            // --profile NAME
}
```

An empty selection means the defaults: every packaged method and every official Tool, as `inventory` reports
them. Python stays the authority on what a selection resolves to (`inventory` and `prepare` call the same
`select_methods` and registry code); the TUI only shows the effect of each flag on the listed items.

## New run

`robo-pi run`, Home's "Run a live EFE task" and `n` in the Library open the same form. Its kinds are the three
ways `pi_embodied` runs: a single task (`prepare`, then `harbor run --yes --config OUTPUT/job.json`), a batch
(`batch`, which runs Harbor itself) and a recorded cell (`local`, no simulator, model or key). The form has a row
for every stage flag, grouped as in `__main__.py`: task and trial, model (hidden for regression), Skills, Tools,
environment and grounding. Rarely used flags sit in collapsed "Advanced" rows. The Library's selection fills the
Skill and Tool flags and the profile. Pass `--profiles my-models.json` or set `ROBO_PI_PROFILES` to use your
own model list in the Library, Doctor and the form. Editing **Profiles file** in the form refreshes the choices
and the required environment variables. The TUI remembers the checkout and image prepared in **Environments**.
For the manual quickstart, keep `EFE_ROOT` and `RUN_ROOT` exported so the form can find your tasks and
`$RUN_ROOT/image/agent-image.json`.

The right pane is the exact command, one flag per line, as a POSIX shell would run it from the folder Robo-Pi
started in; `$EFE_ROOT` and `~/` stay unexpanded, so no variable's value is shown. `data/newrun.ts` builds the
argv as a pure function (`runArgs`, `commandPlan`), and `test/newrun.test.ts` parses it with the real argparse
parser and compares the flag set, so the form cannot drift from `pi_embodied`.

Under the command, Checks lists every blocker with its fix: from the form (no task, regression without
`--snapshot`, required Skill reading with nothing readable, an output folder that exists), from the inventory (a
profile's unset variables, by name) and from the doctor (Docker, Harbor, model data). A blocker marked "live run"
only stops running the trial, so `p` still stages the job.

Keys: `↑↓` field, `← →` choose, `e` or `space` edit, expand or add, `backspace` removes a list item, `tab`
scrolls the command pane, `enter` runs, `p` prepares only. The recorded cell's code opens in pi-tui's Editor
(`enter` new line, `esc` done). A run streams its output with a spinner and the elapsed time; `ctrl+c` asks,
then interrupts the process group. A recorded cell opens in Replay when it succeeds; a trial offers Replay and
the `bin/robo-pi watch OUTPUT/jobs` command for the live view.

## Dev mode and print mode

`--dev` resolves paths against this folder, so fixtures work from anywhere:

```sh
npm run robo:dev -- replay fixtures/trials/c3_3a-retrieve-meat --theme light
npm run robo:dev -- doctor fixtures/doctor/macbook-pro.json
npm run robo:dev -- home --inventory fixtures/inventory/default.json \
  --doctor-report fixtures/doctor/macbook-pro.json --runs fixtures/trials
npm run robo:dev -- skills --inventory fixtures/inventory/default.json --select verify-the-lift --print
npm run robo:dev -- replay fixtures/trials/c3_3a-retrieve-meat --print --width 160 --height 44 --step 49
npm run robo:dev -- watch fixtures/trials/c3_3a-retrieve-meat --play            # the fixture "runs" again at 30x
npm run robo:dev -- watch fixtures/trials/c3_3a-retrieve-meat --play --step 60 --print
```

`watch --play` writes a finished trial into a temporary directory in the order and at the times its files record,
then watches that directory, so the live view needs no simulator. `--step N` starts once N steps exist. The
temporary directory is removed on exit. Budgets come only from recorded fields (receipt feedback, model-requests.jsonl,
the observation spec, and the profile in config.json, job.json or manifest.json); a field the trial lacks reads
"unknown".

`--print` writes one frame of ANSI to stdout and exits, after the inventory and doctor have answered. `--select`
picks the selected item: a Home entry (`replay`, `local`, `doctor`, `live`, a tab or a run name) or a Library row
(`method:NAME`, `tool:NAME`, `profile:NAME`; the tab's kind is assumed without a prefix).

Camera frames are PNG or JPEG files and follow `--images`. Use a terminal with a graphics protocol: Ghostty,
Kitty, WezTerm or iTerm2 (Warp works too). There `auto`, the default, sends the real frame file through the Kitty
graphics protocol or iTerm2 inline images (`--images kitty`, `--images iterm2`; `TERM=xterm-kitty` also counts
as Kitty). The image gets at most as many cells as its own pixels fill, so the terminal only ever scales it down.

The block-character thumbnail (`--images halfblock`) is a low-resolution fallback for truecolor terminals without
a graphics protocol, such as Alacritty, VS Code's terminal or anything inside tmux. It averages the frame down to
two samples per cell, so it shows where things are, not what they look like. Terminals without truecolor, like
Apple Terminal, get a caption instead (`--images text`). The `/robo` command inside Pi always uses the fallback,
because Pi's overlays do not place images.

## Theme rules

- One meaning per color, on every screen: `cell` is a Python cell, `call` a Tool call, `action` something sent to
  the robot, `ok` something measured and fine, `error` a blocker, `skill` a Skill read or a warning, `accent`
  the model and keyboard focus. The tokens are documented in `theme/palette.ts`.
- Use tokens through `theme.fg` and `theme.bg`, never raw escape codes, so both themes and 256-color terminals work.
- Check both themes. The theme tests require every meaning color to reach 4.5:1 on the background and 4:1 on the
  selection bar.
- The theme comes from `--theme`, then `ROBO_PI_THEME`, then the terminal background (OSC 11), then
  `COLORFGBG`, then dark.

## Tests and snapshots

```sh
npm run test:robo                              # snapshots, loaders, theme detection and contrast
ROBO_UPDATE_SNAPSHOTS=1 npm run test:robo      # accept the current frames
ROBO_PI_PYTHON=.venv/bin/python npm run test:robo  # also the argparse round trip and a real recorded-cell run
python -m pytest -q integrations/embodied/tests/test_doctor.py integrations/embodied/tests/test_inventory.py
```

Each snapshot in `test/snapshots/` holds the visible text of one frame, then the same frame with every style change
written as `{fg bg}` token names. Camera pixels show as `img`. Review the diff before you accept it: a color that
changes token is a change in meaning.

## Glossary

Terms live in `glossary.ts` as `{ term, definition }` entries. Append one, keep it to one or two sentences a
newcomer can read without robotics background, and say where the term appears in Robo-Pi when that helps.
