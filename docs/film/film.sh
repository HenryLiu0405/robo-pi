#!/bin/bash
# film.sh [full|short] [draft|final] : puts the words on the rendered takes and adds the score, into build/. "final" writes 4K and 1080p.
set -eo pipefail
source "$(dirname "$0")/env.sh"
need node ffmpeg

cut=${1:-full} quality=${2:-draft}
# Film seconds, then the seconds the player shows: 24 frames count as one second and 30 play in one.
case $cut in
	full) end=68.125 length=54.5 short= ;;
	short) end=29.375 length=23.5 short=',"short":1' ;;
	*) sed -n 2p "$0"; exit 2 ;;
esac
# A score made again with sound/make.sh comes before the one in the repository.
score=(-i "$FILM/sound/$cut.m4a") audio=(-c:a copy)
[ -s "build/$cut.wav" ] && score=(-i "$FILM/build/$cut.wav") audio=(-c:a aac -b:a 320k -ar 48000)

colours="out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int"
params="setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709"
tags=(-color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv)
sound=(-map 1:a "${audio[@]}" -t $length -movflags +faststart)
cd words
if [ "$quality" = final ]; then
	x264=(-c:v libx264 -preset medium -tune grain -aq-mode 3 -g 60 -bf 2)
	# A little noise keeps the sky's gradient from breaking into bands.
	node film.mjs "{\"tag\":\"final\",\"scale\":2$short}" 0 $end 3 0 | ffmpeg -y -v error -f image2pipe -framerate 30 -c:v png -i - "${score[@]}" \
		-filter_complex "[0:v]split[a][b];[a]scale=$colours,format=yuv420p,noise=c0s=4:allf=t,$params[k];[b]scale=1920:1080:$colours,format=yuv420p,noise=c0s=3:allf=t,$params[h]" \
		-map '[k]' "${x264[@]}" -crf 20 -profile:v high -level 5.1 "${tags[@]}" "${sound[@]}" "$FILM/build/robo-pi-film-$cut-4k.mp4" \
		-map '[h]' "${x264[@]}" -crf 18 -profile:v high -level 4.1 "${tags[@]}" "${sound[@]}" "$FILM/build/robo-pi-film-$cut-1080p.mp4"
else
	node film.mjs "{\"tag\":\"draft\",\"scale\":1$short}" 0 $end 3 95 | ffmpeg -y -v error -f image2pipe -framerate 30 -c:v mjpeg -i - "${score[@]}" \
		-map 0:v -vf "scale=$colours,format=yuv420p,$params" -c:v libx264 -preset veryfast -crf 19 -profile:v high "${tags[@]}" "${sound[@]}" "$FILM/build/robo-pi-film-$cut-draft.mp4"
fi
ls -l "$FILM"/build/robo-pi-film-$cut-*.mp4
