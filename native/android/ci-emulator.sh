#!/usr/bin/env bash
# Run one stage per fresh emulator. A failed renderer must not take the next
# check down with it, or leave adb waiting for an unrelated device to appear.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${CT_ANDROID_RUNNER:-} == github-hosted && ${RUNNER_OS:-} == Linux ]] || exit 2
case "${1:-}" in
    live|preview|release|update) stage="$1" ;;
    light|themes|dark|accessibility|scale130|scale200)
        stage=preview
        export CT_ANDROID_PREVIEW_PASS="$1"
        ;;
    *) exit 2 ;;
esac
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
export ANDROID_AVD_HOME="$HOME/.android/avd"
export ANDROID_SERIAL=emulator-5554
folder=native/android/build/pictures
mkdir -p "$folder"
ulimit -c 0
# A hosted runner can reset /dev/kvm permissions after an emulator exits.
# Grant only the test user access immediately before each fresh boot.
sudo setfacl -m "u:$(id -un):rw" /dev/kvm
[[ -r /dev/kvm && -w /dev/kvm ]] || { echo 'KVM is unavailable for this emulator boot.' >&2; exit 1; }
# The emulator's own software GLES (swiftshader) draws every pass but one: on the
# light console theme it crashes in its drawing code. ANGLE on the software
# Vulkan device draws that theme, but is too slow for the longer passes.
gpu=swiftshader
if [[ ${CT_ANDROID_PREVIEW_PASS:-} == themes ]]; then gpu=swangle; fi
emulator -avd preview -port 5554 -wipe-data -skin 720x1560 -no-window -no-audio \
    -gpu "$gpu" -feature -Vulkan -no-snapshot -no-boot-anim &
export CT_TEST_EMULATOR_PID=$!
stop_emulator() {
    if kill -0 "$CT_TEST_EMULATOR_PID" 2>/dev/null; then
        timeout 8 adb emu kill || kill "$CT_TEST_EMULATOR_PID" 2>/dev/null || true
        for _ in {1..20}; do
            kill -0 "$CT_TEST_EMULATOR_PID" 2>/dev/null || break
            sleep 1
        done
        kill -KILL "$CT_TEST_EMULATOR_PID" 2>/dev/null || true
    fi
    wait "$CT_TEST_EMULATOR_PID" || true
}
trap stop_emulator EXIT
timeout 360 bash -c '
    until timeout 10 adb shell getprop sys.boot_completed 2>/dev/null | grep -q 1; do
        kill -0 "$CT_TEST_EMULATOR_PID" || exit 1
        sleep 3
    done'
timeout 15 adb shell svc power stayon true
timeout 15 adb shell settings put system screen_off_timeout 3600000
timeout 15 adb shell input keyevent KEYCODE_WAKEUP
timeout 15 adb shell wm dismiss-keyguard
timeout 15 adb shell wm size
timeout 15 adb shell wm density
timeout 60 adb shell am start -W -a android.intent.action.MAIN -c android.intent.category.HOME >/dev/null
sleep 8
if [[ "$stage" == release ]]; then
    bash native/android/ci-installed.sh
    exit 0
fi
if [[ "$stage" == update ]]; then
    bash native/android/ci-update.sh
    exit 0
fi
set -- android
if [[ "$stage" == preview ]]; then set -- "$@" --pictures "$folder"; fi
status=0
python3 native/test_hub.py "$@" 2>&1 | tee "$folder/android-${CT_ANDROID_PREVIEW_PASS:-$stage}.log" || status=1
# Hosted software rendering sometimes loses the whole emulator during
# the sixth capture. Retry only a lost device, once, with a new fixture hub
# and no earlier pictures eligible to satisfy the capture assertions.
pass=${CT_ANDROID_PREVIEW_PASS:-}
if [[ "$status" != 0 && ( "$pass" == light || "$pass" == themes || "$pass" == dark ) && -z "${CT_ANDROID_REBOOTED:-}" ]] &&
    ! grep -Eq 'FAILURES!!!|AssertionError|Error in [A-Za-z]|Process crashed' "$folder/android-$pass.log" &&
    { ! kill -0 "$CT_TEST_EMULATOR_PID" 2>/dev/null || grep -Eq 'adb: device offline|device .* not found' "$folder/android-$pass.log"; }; then
    echo "Lost the $pass preview emulator. Starting the complete appearance check once on a clean device."
    trap - EXIT
    stop_emulator
    previous=$(mktemp -d "${RUNNER_TEMP:?}/ct-lost-device.XXXXXXXX")
    case "$pass" in
        themes) captures=("$folder"/a-android-{custom,console}-light.png) ;;
        light) captures=("$folder"/a-android-{list,chat,sheet,settings,notice,ended}-light.png) ;;
        dark) captures=("$folder"/a-android-*-dark.png) ;;
    esac
    for file in "${captures[@]}"; do
        if [[ -f "$file" ]]; then mv "$file" "$previous/"; fi
    done
    mv "$folder/android-$pass.log" "$folder/android-$pass-lost-device.log"
    export CT_ANDROID_REBOOTED=1
    exec bash native/android/ci-emulator.sh "$pass"
fi
if [[ "$stage" == preview && -z "${CT_ANDROID_PREVIEW_PASS:-}" ]]; then
    bash native/android/ci-installed.sh || status=1
fi
exit "$status"
