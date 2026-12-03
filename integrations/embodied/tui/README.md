# Robo-Pi TUI

Terminal screens for Robo-Pi — The minimal harness for robots. `replay` walks through a recorded trial step by step:
what the model thought, the Python cell it ran, the Tools it called, the actions it sent and what the simulator
measured afterwards. `watch` shows the same panes for a trial that is still running, with its budgets.
`doctor` checks what this machine can run and names the next fix.

```sh
npm run robo -- replay integrations/embodied/tui/fixtures/trials/c3_3a-retrieve-meat
npm run robo -- replay path/to/harbor/trial      # a Harbor trial, its agent/pi-embodied, or a local --output dir
npm run robo -- watch path/to/harbor/job-or-trial  # follows a running trial; esc or ctrl+c stops watching only
npm run robo -- doctor                           # runs python -m pi_embodied doctor --json
bin/robo-pi doctor --theme light                 # the same launcher without npm
```

Inside Pi, `/robo replay DIR` and `/robo doctor` open the same screens when Pi loads
`integrations/embodied/tui/extension.ts` as an extension (`pi -e integrations/embodied/tui/extension.ts`).
Press `?` for keys and `g` for the glossary.

## Layout

| Path | What it holds |
| --- | --- |
| `main.ts` | Standalone launcher: interactive mode in the alternate screen, or `--print` for one frame. |
| `launch.ts` | Argument parsing and loading the model a screen needs. Shared with `extension.ts`. |
| `extension.ts` | The `/robo` command for Pi. |
| `app.ts` | Routing, key handling, the play timer and image placement. |
| `screens/` | One file per screen. A screen is a pure function of (data, state, context) to `{ lines, images }`. |
| `components/` | Panes and widgets the screens compose: panel, timeline, transcript, evidence, scrubber, camera, overlays. |
| `data/` | Loaders. `trial.ts` reads a trial directory, `evidence.ts` links actions to receipts and frames, `live.ts` tails a running trial and reads its budgets, `player.ts` replays a finished trial into a new directory for dev mode, `doctor.ts` runs or reads a doctor report. |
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

## Dev mode and print mode

`--dev` resolves paths against this folder, so fixtures work from anywhere:

```sh
npm run robo:dev -- replay fixtures/trials/c3_3a-retrieve-meat --theme light
npm run robo:dev -- doctor fixtures/doctor/macbook-pro.json
npm run robo:dev -- replay fixtures/trials/c3_3a-retrieve-meat --print --width 160 --height 44 --step 49
npm run robo:dev -- watch fixtures/trials/c3_3a-retrieve-meat --play            # the fixture "runs" again at 30x
npm run robo:dev -- watch fixtures/trials/c3_3a-retrieve-meat --play --step 60 --print
```

`watch --play` writes a finished trial into a temporary directory in the order and at the times its files record,
then watches that directory, so the live view needs no simulator. `--step N` starts once N steps exist. The
temporary directory is removed on exit. Budgets come only from recorded fields (receipt feedback, model-requests.jsonl,
the observation spec, and the profile in config.json, job.json or manifest.json); a field the trial lacks reads
"unknown".

`--print` writes one frame of ANSI to stdout and exits.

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
python -m pytest -q integrations/embodied/tests/test_doctor.py
```

Each snapshot in `test/snapshots/` holds the visible text of one frame, then the same frame with every style change
written as `{fg bg}` token names. Camera pixels show as `img`. Review the diff before you accept it: a color that
changes token is a change in meaning.

## Glossary

Terms live in `glossary.ts` as `{ term, definition }` entries. Append one, keep it to one or two sentences a
newcomer can read without robotics background, and say where the term appears in Robo-Pi when that helps.
