# The Robo-Pi film

This folder makes the Robo-Pi film: a 54.5 second film and a 23.5 second short cut, in 4K and 1080p at 30 frames a second.
Its one message is the last line on screen: Robo-Pi, the minimal harness for robots.

Everything is code.
Blender renders the scenes, a web page draws the words on top, and Python writes the score.
To change the film, edit the files below and run the scripts again.

## What you need

- macOS or Linux, [Node.js](https://nodejs.org) 22 or newer, [uv](https://docs.astral.sh/uv/), `ffmpeg` and `curl`.
- [baku](https://github.com/anomalyco/baku) 0.7.5, which contains Blender 5.3 and is started as `ba`. You only need it to render scenes, not to change words.

## Make the film

```bash
cd docs/film
./setup.sh                                          # once: downloads the robot model, the fonts and a browser
for t in L S B P Q E; do ./take.sh $t; done         # draft scenes, 1280 x 720
./film.sh full                                      # build/robo-pi-film-full-draft.mp4
./film.sh short                                     # build/robo-pi-film-short-draft.mp4
```

Add `final` to render in 4K: `./take.sh L final` for every take, then `./film.sh full final`.
The 4K scenes take hours, so look at a draft first.
If a render stops, `RESUME=1 ./take.sh B final` keeps the frames that are already there.

`./still.sh 20` makes one finished picture, 20 seconds into the film, in `build/stills/`.
Add `draft short` or `final short` for the short cut.
Where a scene is not rendered yet, the words stand on black, so you can check a caption without Blender.

`uv run tools/jumps.py build/robo-pi-film-full-draft.mp4` lists sudden changes between two frames.
Anything on that list that is not a cut is a fault.

## What to change where

| To change | Edit | Then run |
| --- | --- | --- |
| Captions, their size, place and moment | `words/film.js` | `./still.sh`, `./film.sh` |
| When each part starts, the speed labels, what the short cut keeps | `words/timeline.js` | `./film.sh` |
| Colours of the words | `words/film.css` | `./film.sh` |
| Colours of the block, the logo and the motion paths | `scene/brand.json` | `./take.sh` |
| What the computer types in the opening | `words/screen.html` | `./setup.sh`, `./take.sh L` |
| The camera, the light and the movement in a scene | the scene's file in `scene/` | `./take.sh` |
| How fast the robot builds the tower | `scene/timing.js` | `node tools/speedcheck.mjs`, `./take.sh B` |
| The recordings on the panels | `footage/`, see below | `./setup.sh`, `./take.sh Q` |
| The score | `sound/score.py` | `sound/make.sh full`, `sound/make.sh short` |

## The film from start to end

The code counts 24 frames as one second, but the finished film plays 30 frames a second.
A time in the player is therefore 0.8 times the time in the code.
The music runs at 120 beats a minute in the player, and every cut sits on a beat.

| In the player | In the code | Take | Picture | Scene file |
| --- | --- | --- | --- | --- |
| 0 to 8 s | 0 to 10 | L | A block named "Coding harness" turns into "Robot-use harness" | `opening.js` |
| 8 to 14 s | 10 to 17.5 | L, then S from 11 | The block becomes the logo, and the name appears | `logo.js` |
| 14 to 32.5 s | 17.5 to 40.625 | B | The model writes code and the robot builds a tower | `tower.js`, `stage.js` |
| 32.5 to 41.5 s | 40.625 to 51.875 | P | The same model with two harnesses | `pair.js`, `room.js` |
| 41.5 to 49.5 s | 51.875 to 61.875 | Q | Three models, then many tasks | `models.js`, `room.js` |
| 49.5 to 54.5 s | 61.875 to 68.125 | E | The logo, the name and the address | `logo.js` |

`scene/common.js` holds the robot, the materials and the camera, and `scene/bake.js` sets a take up.
`tools/grade.py` puts the exact brand colours back after a render, because Blender's film curve shifts them.
If you move the start of a part, change the same time at the top of `sound/score.py`.

## Speed labels

All robot pictures come from simulation, and most play faster than real time.
The label in the corner says how much faster, counted in the robot's own time without the model's thinking time.

- Tower: the run was recorded at 25 steps a second. The film shows 50 steps a second in the first program (2×) and 100 in the other five (4×). `node tools/speedcheck.mjs` compares the real speed with the label.
- Three models: `tools/footage.py` plays the recordings at 6×.
- Many tasks: `tools/footage.py` plays the recordings at 5×. The simulator already left pictures out of some long ones, so the label says 5×+.

If you change a speed, change its label in `words/timeline.js` too.

## Recordings

The simulator recordings on the panels of take Q are not in this repository.
Without them `setup.sh` draws a plain placeholder on each panel, and everything else works the same.
To use recordings, put them here and run `./setup.sh` again:

- `footage/models/1.mp4`, `2.mp4` and `3.mp4`: the three model panels, from left to right.
- `footage/tasks/001.mp4`, `002.mp4` and on: the field of tasks, in the order of the cells in `scene/tasks.json`.

If the models change, change their names in `words/film.js`.

## Where things come from

- The robot's motion in `scene/motion.json` is a recorded run of the tower task. The arms follow the recorded steps. The blocks' positions are worked out from the grippers and the task's layout.
- The code on screen, in `words/data.json`, is the program the model wrote in that run.
- The two towers in `pictures/` are from the runs shown on the [Robo-Pi website](https://henryliu0405.github.io/robo-pi/).
- The scores, 54 and 67 solved of 237 attempts each, are from the [research blog](https://henryliu0405.github.io/robo-pi/blog/).
- The robot model is from the [RoboDojo benchmark](https://huggingface.co/datasets/RoboDojo-Benchmark/RoboDojo) (Apache-2.0). `setup.sh` downloads it.
- The fonts are Nunito and Red Hat Mono (SIL Open Font License 1.1). `setup.sh` downloads them.
- The recorded notes in the score are from [VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE) (CC0 1.0, `sound/VSCO-2-CE-LICENSE.txt`). `sound/make.sh` downloads them. The other sounds are synthesized in `sound/music.py` and `sound/band.py`.
