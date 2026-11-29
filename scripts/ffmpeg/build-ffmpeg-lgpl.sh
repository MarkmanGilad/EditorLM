#!/usr/bin/env bash
# Minimal LGPL ffmpeg for EditorLM transcription: read common audio/video containers, decode
# their usual audio codecs, measure silence and level, and write mono 16 kHz FLAC.
# Clips: AAC (native LGPL encoder) for sound, and stream copy for video without any video encoder.
# No GPL or non-free parts, no external libraries, no network protocols, no ffprobe.
#
# Usage: build-ffmpeg-lgpl.sh <ffmpeg-version> <expected-sha256-of-tarball> <output-dir> [sample-recording]
# The caller must supply the tarball SHA-256 from a verified release; the build refuses otherwise.
set -euo pipefail
version="${1:?ffmpeg version required, for example 7.1.1}"
expected="${2:?expected tarball SHA-256 required}"
output="${3:?output directory required}"
[[ "$version" =~ ^[0-9]+(\.[0-9]+){1,2}$ ]] || { echo "invalid release version" >&2; exit 2; }
sample="${4:-}"
if [[ -n "$sample" ]]; then
  [[ -f "$sample" && -r "$sample" ]] || { echo "recording missing" >&2; exit 2; }
  sample="$(cd "$(dirname "$sample")" && pwd)/$(basename "$sample")"
fi
[[ "$expected" =~ ^[a-f0-9]{64}$ ]] || { echo "invalid SHA-256" >&2; exit 2; }
# Resolve the output before changing into the temporary build tree, which is deleted on exit.
mkdir -p "$output"
output="$(cd "$output" && pwd)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
tarball="ffmpeg-${version}.tar.xz"
curl --fail --location --proto '=https' --tlsv1.2 --output "$work/$tarball" "https://ffmpeg.org/releases/${tarball}"
actual="$( (sha256sum "$work/$tarball" 2>/dev/null || shasum -a 256 "$work/$tarball") | cut -d' ' -f1)"
[[ "$actual" == "$expected" ]] || { echo "tarball SHA-256 mismatch: $actual" >&2; exit 3; }
tar -xJf "$work/$tarball" -C "$work"
cd "$work/ffmpeg-${version}"

demuxers="mov,matroska,ogg,mp3,wav,flac,aac,avi,asf"
decoders="aac,aac_latm,mp3,mp3float,mp2,opus,vorbis,flac,alac,ac3,eac3,wmav1,wmav2,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s32le,pcm_f32le,pcm_u8,pcm_alaw,pcm_mulaw"
parsers="aac,aac_latm,mpegaudio,opus,vorbis,flac,ac3,h264,hevc,mpeg4video,vp8,vp9,av1"
muxers="flac,null,mp4,mov,ipod,matroska,webm"
bsfs="aac_adtstoasc,extract_extradata,vp9_superframe"
filters="aresample,aformat,anull,asetpts,silencedetect,volumedetect"

./configure \
  --prefix="$work/install" \
  --disable-gpl --disable-nonfree --disable-autodetect \
  --disable-everything --disable-doc --disable-network --disable-debug \
  --disable-ffplay --disable-ffprobe --enable-ffmpeg --enable-small \
  --disable-avdevice --disable-swscale --disable-postproc \
  --enable-protocol=file,pipe \
  --enable-demuxer="$demuxers" --enable-decoder="$decoders" --enable-parser="$parsers" \
  --enable-filter="$filters" \
  --enable-encoder=flac,aac,pcm_s16le --enable-muxer="$muxers" --enable-bsf="$bsfs" \
  ${FFMPEG_EXTRA_CONFIGURE:-}

make -j"$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)"
binary="ffmpeg"; [[ -f ffmpeg.exe ]] && binary="ffmpeg.exe"
# The measuring commands write to the null muxer, whose default audio encoder is pcm_s16le.
"./$binary" -hide_banner -encoders | grep -q ' pcm_s16le ' || { echo "pcm_s16le encoder missing for the null output" >&2; exit 5; }
cp "$binary" "$output/"
cp COPYING.LGPLv2.1 "$output/LICENSE-ffmpeg-LGPL-2.1.txt"
{ echo "ffmpeg ${version}, source https://ffmpeg.org/releases/${tarball} (sha256 ${expected})"; ./"$binary" -hide_banner -buildconf; } > "$output/BUILD-ffmpeg.txt"
# The build must state LGPL; refuse any GPL or non-free configuration.
"./$binary" -hide_banner -L > "$work/runtime-license.txt"
tr '\r\n' '  ' < "$work/runtime-license.txt" | tr -s ' ' | grep -F 'under the terms of the GNU Lesser General Public License' > /dev/null \
  || { echo "not an LGPL build" >&2; exit 4; }
# Acceptance on a real recording (optional 4th argument): the packaged binary must read it,
# measure silence and level, and produce a FLAC piece, exactly as EditorLM runs it.
if [[ -n "$sample" ]]; then
  packaged="$output/$binary"
  "$packaged" -hide_banner -nostdin -i "$sample" -vn -map 0:a:0 -af silencedetect=noise=-50dB:d=0.4 -f null - 2>/dev/null \
    || { echo "silence measurement failed on the sample" >&2; exit 6; }
  "$packaged" -hide_banner -nostdin -ss 0 -t 5 -i "$sample" -vn -map 0:a:0 -af volumedetect -f null - 2>&1 | grep -q max_volume \
    || { echo "level measurement failed on the sample" >&2; exit 7; }
  "$packaged" -hide_banner -nostdin -y -ss 0 -t 5 -i "$sample" -vn -map 0:a:0 -ac 1 -ar 16000 -c:a flac -f flac "$work/piece.flac" 2>/dev/null \
    && [[ -s "$work/piece.flac" ]] || { echo "piece extraction failed on the sample" >&2; exit 8; }
  "$packaged" -v error -xerror -nostdin -progress pipe:1 -protocol_whitelist pipe -f flac -i pipe:0 \
    -map 0:a:0 -af asetpts=N/SR/TB -ac 1 -ar 16000 -c:a pcm_s16le -f null - < "$work/piece.flac" > "$work/meter.txt"
  awk -F= '/^out_time_us=/ && $2+0>0 { measured=1 } /^progress=end/ { finished=1 } END { exit !(measured && finished) }' "$work/meter.txt"
  echo "sample accepted: $sample"
fi
ls -l "$output/$binary"
