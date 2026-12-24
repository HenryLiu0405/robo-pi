#!/bin/bash
# take.sh <L|S|B|P|Q|E> [draft|final] [first frame] [last frame] : renders one take, or some frames of it, into build/<draft|final>/<take>/ and puts the exact brand colours back, into g/ there.
# RESUME=1 keeps the frames that are already there, so a stopped render goes on where it was.
set -eo pipefail
source "$(dirname "$0")/env.sh"
need ba uv node

take=$1 quality=${2:-draft}
case $take in
	L) first=0 last=263 samples=96 ;;
	S) first=264 last=419 samples=96 ;;
	B) first=0 last=554 samples=96 ;;
	P) first=0 last=269 samples=64 ;;
	Q) first=0 last=239 samples=64 ;;
	E) first=0 last=149 samples=96 ;;
	*) sed -n 2,3p "$0"; exit 2 ;;
esac
# The whole take is always set up, so that a part of it looks the same as in an unbroken render.
end=$last first=${3:-$first} last=${4:-$last}
case $quality in
	final) width=3840 height=2160 steps=8 chunk=12 ;;
	draft) width=1280 height=720 steps=4 chunk=60 samples=20 ;;
	*) sed -n 2,3p "$0"; exit 2 ;;
esac
out="$FILM/build/$quality/$take"
mkdir -p "$out"

blender() { (cd scene && ba --session robo-pi-film "$@"); }
trap 'blender session.shutdown > /dev/null 2>&1 || true' EXIT
there() { [ -s "$(printf '%s/frame_%04d.png' "$out" "$1")" ] && [ -s "$(printf '%s/mask_acc%04d.png' "$out" "$1")" ]; }
all_there() { for ((q = $1; q <= $2; q++)); do there $q || return 1; done; }

if [ -z "$RESUME" ]; then
	for ((q = first; q <= last; q++)); do
		n=$(printf %04d $q)
		rm -f "$out/frame_$n.png" "$out/g/frame_$n.png" "$out/mask_acc$n.png" "$out/mask_ink$n.png"
	done
fi

# bake.js writes the camera's path last, so that file shows whether the scene was set up.
rm -f "scene/cam_${take}_0.json"
log=$(blender script bake.js --root "$STAGE" --module_paths "$STAGE" --timeout_ms 600000 \
	--params "{\"take\":\"$take\",\"f0\":0,\"f1\":$end,\"samples\":$samples,\"steps\":$steps,\"dir\":\"$out\"}" 2>&1) || true
[ -s "scene/cam_${take}_0.json" ] || { echo "$log"; echo "The scene was not set up."; exit 1; }
node words/cameras.mjs

for ((f = first; f <= last; f += chunk)); do
	t=$((f + chunk - 1 < last ? f + chunk - 1 : last))
	for try in 1 2; do
		all_there $f $t && break
		log=$(blender render.sequence --out_dir "$out" --frame_start $f --frame_end $t --frame_step 1 --width $width --height $height --samples $samples 2>&1) || true
	done
	all_there $f $t || { echo "$log"; echo "Frames $f to $t are not complete."; exit 1; }
	echo "take $take: frame $t of $last"
done
uv run tools/grade.py "$out"
