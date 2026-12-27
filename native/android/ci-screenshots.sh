#!/usr/bin/env bash
# Run only on an isolated, disposable CI phone. Never select a physical device.
set -euo pipefail
cd "$(dirname "$0")"
mapfile -t phones < <(adb devices | awk '$1 ~ /^emulator-[0-9]+$/ && $2 == "device" {print $1}')
if [ "${#phones[@]}" != 1 ] || [ "$(adb -s "${phones[0]}" shell getprop ro.kernel.qemu | tr -d '\r')" != 1 ]; then
    echo "A single booted Android emulator is required." >&2
    exit 1
fi
phone() { adb -s "${phones[0]}" "$@"; }
phone install -r build/outputs/apk/debug/Crosstalk-debug.apk
phone install -r build/outputs/apk/androidTest/debug/Crosstalk-debug-androidTest.apk
phone shell wm dismiss-keyguard
mkdir -p build/pictures
for scheme in light dark; do
    night=no
    if [ "$scheme" = dark ]; then night=yes; fi
    phone shell cmd uimode night "$night"
    sleep 2
    result="$(phone shell am instrument -w -e class app.crosstalk.android.Screenshots -e scheme "$scheme" app.crosstalk.android.test/androidx.test.runner.AndroidJUnitRunner)"
    printf '%s\n' "$result"
    grep -q '^OK (' <<<"$result"
    for screen in list chat; do
        file="phase1-android-$screen-$scheme.png"
        phone exec-out run-as app.crosstalk.android cat "files/$file" > "build/pictures/$file"
        file -b "build/pictures/$file" | grep -q 'PNG image data'
    done
done
