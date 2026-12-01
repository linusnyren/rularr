#!/usr/bin/env bash
# Codec check for the Apple TV app: a throwaway Jellyfin with generated test files in many formats, asked with the
# app's own device profile (RularrTV/Resources/DeviceProfile.json). Every answer is followed through to the stream
# Jellyfin really sends, which ffprobe checks is something an Apple TV plays (codecs, HDR, subtitles).
#   apple-tv/ci/codec-check.sh            needs only Docker; touches nothing outside its own containers
# Env: JF_IMAGE (default jellyfin/jellyfin:latest), KEEP=1 to leave the containers running afterwards,
#      ROUNDS (default 3) how many times every check runs, EXPORT=<dir> to save every stream exactly as the Apple TV
#      gets it through Rularr (for the app's playback test in the tvOS simulator – see mock-server.js CODEC_DIR).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WORK="${WORK:-$(mktemp -d)}"
JF_IMAGE="${JF_IMAGE:-jellyfin/jellyfin:latest}"
NET=rularr-codec-check
JF=rularr-codec-jf
mkdir -p "$WORK/media" "$WORK/config" "$WORK/cache" "$WORK/out"

cleanup() {
  [ "${KEEP:-}" = 1 ] && return
  docker rm -f "$JF" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  # files written by the containers' users
  docker run --rm -v "$WORK":/w alpine:3.20 rm -rf /w/media /w/config /w/cache /w/out >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "== test files ($WORK/media)"
FF=(docker run --rm -v "$WORK/media":/m -w /m --entrypoint /usr/lib/jellyfin-ffmpeg/ffmpeg "$JF_IMAGE" -hide_banner -loglevel error -y)
V="-f lavfi -i testsrc2=size=640x360:rate=24:duration=6"
A2="-f lavfi -i sine=frequency=440:duration=6:sample_rate=48000"
A6="-f lavfi -i sine=frequency=440:duration=6:sample_rate=48000 -filter_complex [1:a]pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0[a] -map 0:v -map [a]"
X264="-c:v libx264 -preset ultrafast -g 48"
gen() { local name="$1"; shift; [ -s "$WORK/media/$name" ] || "${FF[@]}" "$@" "$name"; echo "  $name"; }

printf 'WEBVTT\n\n00:00:00.500 --> 00:00:05.500\nHello from the codec check\n' > "$WORK/media/sub.vtt"
cat > "$WORK/media/sub.srt" <<'EOF'
1
00:00:00,500 --> 00:00:05,500
Hello from the codec check
EOF
cat > "$WORK/media/sub.ass" <<'EOF'
[Script Info]
ScriptType: v4.00+
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.50,0:00:05.50,Default,,0,0,0,,{\b1}Hello{\b0} from the codec check
EOF

# video codecs and containers
gen v-h264.mp4            $V $A2 $X264 -c:a aac -movflags +faststart
gen v-h264-remux.mkv      $V $A2 $X264 -c:a aac
gen v-h264-10bit.mkv      $V $A2 $X264 -pix_fmt yuv420p10le -profile:v high10 -c:a aac
gen v-h264-interlaced.ts  $V $A2 $X264 -flags +ildct+ilme -x264opts tff=1 -c:a aac
gen v-hevc.mp4            $V $A2 -c:v libx265 -preset ultrafast -tag:v hvc1 -x265-params log-level=error -c:a aac
HDR10="format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc:range=tv"
HLG="format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv"
gen v-hevc10-hdr10.mkv    $V $A2 -vf "$HDR10" -c:v libx265 -preset ultrafast -x265-params "log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:hdr10=1:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400" -c:a aac
gen v-hevc10-hlg.mkv      $V $A2 -vf "$HLG" -c:v libx265 -preset ultrafast -x265-params "log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc" -c:a aac
gen v-hevc12.mkv          $V $A2 -c:v libx265 -preset ultrafast -pix_fmt yuv420p12le -x265-params log-level=error -c:a aac
gen v-av1.mkv             $V $A2 -c:v libsvtav1 -preset 12 -svtav1-params verbosity=0 -c:a aac
gen v-vp9.webm            $V $A2 -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -b:v 500k -c:a libopus
gen v-mpeg2.ts            $V $A2 -c:v mpeg2video -b:v 2M -c:a mp2
gen v-mpeg4.avi           $V $A2 -c:v mpeg4 -q:v 5 -c:a libmp3lame
# audio codecs (H.264 video in MKV)
gen a-aac-51.mkv          $V $A6 $X264 -c:a aac
gen a-ac3-51.mkv          $V $A6 $X264 -c:a ac3
gen a-eac3-51.mkv         $V $A6 $X264 -c:a eac3
gen a-dts-51.mkv          $V $A6 $X264 -c:a dca -strict -2
gen a-truehd-51.mkv       $V $A6 $X264 -c:a truehd -strict -2
gen a-flac-51.mkv         $V $A6 $X264 -c:a flac
gen a-pcm.mkv             $V $A2 $X264 -c:a pcm_s16le
gen a-opus.mkv            $V $A2 $X264 -c:a libopus
gen a-vorbis.mkv          $V $A2 $X264 -c:a libvorbis
gen a-mp3.mkv             $V $A2 $X264 -c:a libmp3lame
# subtitles
gen s-srt.mkv             $V $A2 -i sub.srt -map 0:v -map 1:a -map 2:s $X264 -c:a aac -c:s srt -metadata:s:s:0 language=eng
gen s-ass.mkv             $V $A2 -i sub.ass -map 0:v -map 1:a -map 2:s $X264 -c:a aac -c:s ass -metadata:s:s:0 language=eng
gen s-movtext.mp4         $V $A2 -i sub.srt -map 0:v -map 1:a -map 2:s $X264 -c:a aac -c:s mov_text -metadata:s:s:0 language=eng
# (image subtitles – PGS/DVD – can't be generated with ffmpeg; the burn-in path is checked by the app's UI test)
rm -f "$WORK/media/sub.srt" "$WORK/media/sub.ass" "$WORK/media/sub.vtt"
cp "$WORK/media/v-h264.mp4" "$WORK/media/s-external.mp4" && printf '1\n00:00:00,500 --> 00:00:05,500\nExternal subtitle\n' > "$WORK/media/s-external.en.srt"
# several audio tracks: E-AC-3, TrueHD and AAC (the app lets you switch). The audio ends just before the video: a 6 s
# clip otherwise gets a 21 ms audio-only tail segment, shorter than one E-AC-3 frame (32 ms), which AVPlayer chokes on –
# in a real film that would only be the very last segment.
PAN="pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0"
gen m-multiaudio.mkv      $V -f lavfi -i sine=frequency=440:duration=6:sample_rate=48000 \
                          -filter_complex "[1:a]atrim=0:5.9,asplit=3[x][y][z];[x]$PAN[a0];[y]$PAN[a1]" -map 0:v -map "[a0]" -map "[a1]" -map "[z]" \
                          $X264 -c:a:0 eac3 -c:a:1 truehd -strict -2 -c:a:2 aac \
                          -metadata:s:a:0 language=eng -metadata:s:a:1 language=eng -metadata:s:a:2 language=swe

# every file without its own subtitle gets an external English one – everything is checked with subtitles on
for f in "$WORK"/media/[vam]-*.*; do
  case "$f" in *.srt) continue;; esac
  printf '1\n00:00:00,500 --> 00:00:05,500\nSubtitle for %s\n' "$(basename "$f")" > "${f%.*}.en.srt"
done

echo "== Jellyfin ($JF_IMAGE)"
docker network create "$NET" >/dev/null 2>&1 || true
docker rm -f "$JF" >/dev/null 2>&1 || true
docker run -d --name "$JF" --network "$NET" -v "$WORK/media":/media:ro -v "$WORK/config":/config -v "$WORK/cache":/cache "$JF_IMAGE" >/dev/null

echo "== checking with the app's device profile"
docker run --rm --network "$NET" -v "$HERE":/ci:ro -v "$ROOT/apple-tv/RularrTV/Resources":/res:ro -v "$ROOT/hls.js":/rularr/hls.js:ro -v "$WORK/out":/out \
  -e JF="http://$JF:8096" -e ROUNDS="${ROUNDS:-3}" -e EXPORT="${EXPORT:+/export}" ${EXPORT:+-v "$EXPORT":/export} node:22-alpine sh -c 'apk add -q --no-cache ffmpeg >/dev/null && node /ci/codec-check.js'
