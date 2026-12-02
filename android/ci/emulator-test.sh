#!/bin/bash
# The Android UI tests on a local emulator (KVM) – built first, then run, so Gradle and the emulator never use
# memory at the same time (this server has 8 GB):
#   android/ci/emulator-test.sh build                 build the app and the test APK (Gradle stops afterwards)
#   android/ci/emulator-test.sh phone|tv              the walkthrough against the mock server (port 8686, 10.0.2.2 from the emulator)
#   LIVE_URL=http://10.0.2.2:8585 LIVE_USER=… LIVE_PASS=… android/ci/emulator-test.sh phone|tv
#                                                     real titles from the real Rularr (credentials only passed to the test)
# Screenshots → android/build/shots-<avd>/
set -u
MODE="${1:-phone}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
if [ "$MODE" = build ]; then
  docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -e GRADLE_USER_HOME=/gradle -v rularr-gradle:/gradle -v "$ROOT/android:/src" rularr-android-build \
    ./gradlew assembleDebug assembleDebugAndroidTest --no-daemon --console=plain -q -Dorg.gradle.jvmargs=-Xmx1536m 2>&1 | grep -vE "^w: |warning:"
  exit ${PIPESTATUS[0]}
fi
AVD="$MODE"
[ -f "$ROOT/android/app/build/outputs/apk/debug/app-debug.apk" ] || { echo "build first: $0 build"; exit 1; }
CLASS=WalkthroughTest; [ -n "${LIVE_URL:-}" ] && CLASS=LiveTest
[ -z "${LIVE_URL:-}" ] && { docker rm -f rularr-mock >/dev/null 2>&1; docker run -d --rm --name rularr-mock --network host -v "$ROOT/apple-tv/ci:/ci:ro" node:22-alpine node /ci/mock-server.js 8686 >/dev/null; }
EPORT=5554; APORT=5037; [ "$AVD" = tv ] && { EPORT=5564; APORT=5047; }
docker run --rm --device /dev/kvm --network host -e AVD="$AVD" -e ANDROID_ADB_SERVER_PORT=$APORT -e ANDROID_SERIAL=emulator-$EPORT -e EPORT=$EPORT -e CLASS="$CLASS" -e LIVE_URL="${LIVE_URL:-}" -e LIVE_USER="${LIVE_USER:-}" -e LIVE_PASS="${LIVE_PASS:-}" -e LIVE_TITLES="${LIVE_TITLES:-}" \
  -v "$ROOT/android:/src" rularr-android-emu bash -c '
    set -u
    export PATH="$PATH:$ANDROID_HOME/emulator"
    emulator -avd "$AVD" -port "$EPORT" -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 1536 -cores 4 > /tmp/emu.log 2>&1 &
    timeout 180 adb wait-for-device || { echo "EMULATOR DID NOT START:"; tail -30 /tmp/emu.log; exit 1; }
    for i in $(seq 1 120); do [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d "\r")" = 1 ] && break; sleep 2; done
    [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d "\r")" = 1 ] || { echo "EMULATOR DID NOT BOOT:"; tail -30 /tmp/emu.log; exit 1; }
    echo "booted: Android $(adb shell getprop ro.build.version.release | tr -d "\r") ($AVD)"
    for s in window_animation_scale transition_animation_scale animator_duration_scale; do adb shell settings put global $s 0; done
    adb shell settings put secure immersive_mode_confirmations confirmed     # the one-time "Viewing full screen" hint
    adb install -r -g app/build/outputs/apk/debug/app-debug.apk >/dev/null && adb install -r -g app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk >/dev/null || { echo "INSTALL FAILED"; exit 1; }
    ARGS=(-e class "io.rularr.app.$CLASS" -e mockUrl http://10.0.2.2:8686)
    # live: quoted for the device shell (a password can contain anything)
    q() { printf "'"'"'%s'"'"'" "$(printf %s "$1" | sed "s/'"'"'/'"'"'\\\\'"'"''"'"'/g")"; }
    [ -n "$LIVE_TITLES" ] && ARGS+=(-e liveTitles "$(q "$LIVE_TITLES")")
    [ -n "$LIVE_URL" ] && ARGS+=(-e liveUrl "$(q "$LIVE_URL")" -e liveUser "$(q "$LIVE_USER")" -e livePass "$(q "$LIVE_PASS")")
    adb shell am instrument -w "${ARGS[@]}" io.rularr.app.test/androidx.test.runner.AndroidJUnitRunner > /tmp/instr.txt 2>&1
    grep -vE "^\s*at (androidx|org\.junit|java\.|android\.|kotlin)" /tmp/instr.txt | grep -vE "^INSTRUMENTATION_STATUS: (stream|numtests|current|id|class|test)=" | head -40
    adb logcat -d | grep -E "PROBE:|LIVE |live playback" | sed "s/^.*System.out: //" | tail -30
    mkdir -p build; adb logcat -d | grep -iE "ExoPlayer|MediaCodec|CCodec|Codec2|HlsSampleStream|DataSource|Loader:|PlaybackException|buffering" | grep -vE " V | D " | tail -60 > "build/player-$AVD.log"
    rm -rf "build/shots-$AVD"; adb pull /sdcard/Android/data/io.rularr.app/files/shots "build/shots-$AVD" >/dev/null 2>&1
    chown -R '"$(id -u):$(id -g)"' /src/build 2>/dev/null
    adb emu kill >/dev/null 2>&1
    grep -q "^OK (" /tmp/instr.txt'
rc=$?
docker rm -f rularr-mock >/dev/null 2>&1
ls "$ROOT/android/build/shots-$AVD" 2>/dev/null | tr '\n' ' '; echo
exit $rc
