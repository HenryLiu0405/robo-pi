#!/bin/bash
# make.sh full|short : makes the score again, into build/<full|short>.wav, which film.sh then uses. The first run downloads 455 MB of orchestra samples.
set -eo pipefail
source "$(dirname "$0")/../env.sh"
need node uv
case $1 in full | short) ;; *) sed -n 2p "$0"; exit 2 ;; esac
cd sound
node step.mjs
uv run get_samples.py
uv run score.py "$1" "../build/$1.wav"
