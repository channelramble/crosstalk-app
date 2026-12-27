#!/usr/bin/env bash
# Invoked by native/test_hub.py, which provisions a fresh local hub and sends a
# single-use fixture code over stdin. Do not place that code on a command line.
set -euo pipefail
cd "$(dirname "$0")"
# First, because "adb shell" would read what waits on stdin.
IFS= read -r code || true
serial="$(adb devices | awk '$1 ~ /^emulator-[0-9]+$/ && $2 == "device" {print $1}')"
if [[ ! "$serial" =~ ^emulator-[0-9]+$ ]] || [ "$(adb -s "$serial" shell getprop ro.kernel.qemu | tr -d '\r')" != 1 ]; then
    echo "A single booted disposable Android emulator is required." >&2
    exit 1
fi
phone() {
    if [[ -n "${CT_TEST_EMULATOR_PID:-}" ]]; then
        kill -0 "$CT_TEST_EMULATOR_PID" 2>/dev/null || return 1
        local seconds=30
        if [[ "$1" == install ]]; then seconds=90; fi
        if [[ "$1 ${2:-} ${3:-}" == "shell am instrument" ]]; then seconds=300; fi
        timeout -k 5 "$seconds" adb -s "$serial" "$@"
    else
        adb -s "$serial" "$@"
    fi
}
[[ "$code" =~ ^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$ ]] || { echo 'Expected a test pairing code on stdin.' >&2; exit 1; }
app=app.crosstalk.android
phone install -r build/outputs/apk/debug/Crosstalk-debug.apk
phone install -r build/outputs/apk/androidTest/debug/Crosstalk-debug-androidTest.apk
phone shell wm dismiss-keyguard
phone reverse --no-rebind tcp:8451 tcp:8451
cleanup() {
    phone shell run-as "$app" rm -f cache/test-hub-code
    phone reverse --remove tcp:8451
}
trap cleanup EXIT
phone shell run-as "$app" mkdir -p cache
printf '%s' "$code" | phone shell -T run-as "$app" dd of=cache/test-hub-code
unset code
# Read complete fixture captures as soon as the test reports them. A later
# failing scene or instrumentation timeout must not discard earlier pictures.
collect_picture() {
    local scene="$1" file="a-android-$1.png"
    [[ "$scene" =~ ^((list|chat|sheet|settings|custom|console|notice|ended|accessibility|accessibility-chat)-(light|dark)|diagnostic-[a-z-]+)$ ]] || return 1
    mkdir -p build/pictures
    if phone exec-out run-as "$app" cat "files/$file" </dev/null > "build/pictures/$file.part" &&
            file -b "build/pictures/$file.part" | grep -q 'PNG image data'; then
        mv "build/pictures/$file.part" "build/pictures/$file"
        phone shell run-as "$app" rm "files/$file" </dev/null
    else
        rm -f "build/pictures/$file.part"
        return 1
    fi
}
capture_progress() {
    local line
    while IFS= read -r line || [[ -n "$line" ]]; do
        printf '%s\n' "$line"
        if [[ "$line" =~ Fixture:\ Captured\ ([a-z-]+) ]]; then
            collect_picture "${BASH_REMATCH[1]}" || true
        fi
    done
}
run_test() {
    local test="$1" result attempt
    shift
    for attempt in 1 2; do
        result="$(phone shell am instrument -w -e isolatedHub yes -e class "$app.$test" "$@" "$app.test/androidx.test.runner.AndroidJUnitRunner" | capture_progress)" || true
        printf '%s\n' "$result"
        if grep -q '^OK (1 test)' <<<"$result"; then return 0; fi
        # Keep the platform exit reason and source locations, never intents, heap
        # dumps or arbitrary log messages that might include an authentication field.
        phone shell dumpsys activity exit-info "$app" | sed -nE 's/.* reason=([0-9]+ [^(]*\([A-Z_ ]+\)).*/Android exit: \1/p' | head -6 >&2 || true
        phone logcat -d -b crash -b main -v raw -t 500 AndroidRuntime:E TestRunner:E '*:S' |
            grep -Eo '([[:alnum:]_.]+(Exception|Error)\b|at app\.crosstalk\.android\.[[:alnum:]_.$]+\([[:alnum:]_.]+:[0-9]+\))' |
            tail -30 >&2 || true
        # An emulator still finishing installation can kill the instrumentation
        # process before JUnit starts. Never retry a test that began or paired.
        if [[ "$attempt" != 1 || "$result" != *"shortMsg=Process crashed."* ||
              "$result" == *"app.crosstalk.android."* || "$result" == *"Fixture:"* ]] ||
              ! phone shell run-as "$app" test -s cache/test-hub-code; then
            return 1
        fi
        echo 'Instrumentation exited before the first fixture ran. Waiting for the emulator to settle.' >&2
        sleep 8
    done
    return 1
}
