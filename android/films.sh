#!/usr/bin/env bash
# CI only: made-up films for PlayTest, drawn by ffmpeg: a clock over a test picture, silent, 40 s (one is larger), the four codecs a player meets most
# and the sound that no browser decodes.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p films
make () { # <file> <sample rate> <arguments>
  local file=$1 rate=$2; shift 2
  ffmpeg -loglevel error -y -f lavfi -i testsrc=s=320x176:r=10 -f lavfi -i "anullsrc=r=$rate:cl=stereo" -t 40 -g 20 "$@" "films/$file"
}
make film.mp4 44100 -c:v libx264 -profile:v main -pix_fmt yuv420p -crf 38 -c:a aac -b:a 32k -movflags +faststart
make film.webm 48000 -c:v libvpx -b:v 60k -c:a libopus -b:a 16k
make film.mkv 48000 -c:v libx264 -profile:v main -pix_fmt yuv420p -crf 38 -c:a ac3 -b:a 128k
# larger than a player reads ahead, and films.py sends it hardly faster than it plays: what plays then really comes from the peer
ffmpeg -loglevel error -y -f lavfi -i testsrc2=s=320x176:r=10,noise=alls=60:allf=t -f lavfi -i "anullsrc=r=44100:cl=stereo" -t 150 -g 20 \
  -c:v libx264 -preset veryfast -profile:v main -pix_fmt yuv420p -b:v 2M -minrate 2M -maxrate 2M -bufsize 2M -x264-params nal-hrd=cbr -c:a aac -b:a 32k -movflags +faststart -f mp4 films/film.large
ls -l films
