#!/bin/bash
# setup.sh : downloads the robot model and the fonts, and makes the pictures and tables the scenes read. Run it once, and again after changing footage/, words/screen.html or tools/opening_arms.py.
set -eo pipefail
source "$(dirname "$0")/env.sh"
need node npm uv ffmpeg ffprobe curl

npm install --ignore-scripts
npx playwright-core install chromium-headless-shell

# The arm of the simulated robot, from the RoboDojo benchmark (Apache-2.0), at a fixed revision.
X5=https://huggingface.co/datasets/RoboDojo-Benchmark/RoboDojo/resolve/7289160159f99f9a65d3dc56921b053e14676326/Assets/Robots/x5
mkdir -p scene/assets/x5/meshes scene/frames/pair scene/frames/screen
get() {
	[ -s "scene/assets/x5/$1" ] && return
	curl -fL --retry 3 -o "scene/assets/x5/$1.part" "$X5/$1"
	mv "scene/assets/x5/$1.part" "scene/assets/x5/$1"
}
get X5A.urdf
for n in base_link link1 link2 link3 link4 link5 link6 link7 link8; do get "meshes/$n.STL"; done
for n in camera camera_base; do get "meshes/$n.glb"; done
uv run tools/cameras.py
uv run tools/font.py
uv run tools/opening_arms.py

# The two towers of take P, enlarged so that they stay smooth on a 4K panel.
for n in pi-standing pi-fallen robo-pi-finished; do
	ffmpeg -y -v error -i "pictures/$n.jpg" -vf scale=1920:1440:flags=lanczos "scene/frames/pair/$n.png"
done
(cd words && node screen.mjs ../scene/frames/screen 150)
uv run tools/footage.py
echo "ready: ./take.sh L"
