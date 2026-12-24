#!/bin/bash
# still.sh <second in the player> [draft|final] [short] : one finished picture, words included, into build/stills/. Where no frame is rendered yet, the words stand on black.
set -eo pipefail
source "$(dirname "$0")/env.sh"
need node
[ -n "$1" ] || { sed -n 2p "$0"; exit 2; }
short= && [ "$3" = short ] && short=',"short":1'
cd words
node shots.mjs "{\"tag\":\"${2:-draft}\",\"scale\":1$short}" ../build/stills "$(node -p "Math.round($1 * 30)")"
