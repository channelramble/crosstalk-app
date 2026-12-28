#!/usr/bin/env bash
# Only a hosted test emulator launched by ci-emulator.sh: the app has to put a newer build in its own place, in both ways.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${CT_ANDROID_RUNNER:-} == github-hosted && ${RUNNER_OS:-} == Linux ]] || exit 2
[[ ${ANDROID_SERIAL:-} == emulator-5554 && ${CT_TEST_EMULATOR_PID:-} =~ ^[0-9]+$ ]] || exit 2
phone() { timeout -k 5 90 adb -s "$ANDROID_SERIAL" "$@"; }
[[ $(phone shell getprop ro.kernel.qemu | tr -d '\r') == 1 ]] || exit 2
cd "$(dirname "$0")"
app=app.crosstalk.android
now() { phone shell dumpsys package "$app" | grep -m1 -oE 'versionName=[0-9.]+' | cut -d= -f2; }
hand_over() {
    phone push "$1" /data/local/tmp/next.apk >/dev/null
    phone shell run-as "$app" mkdir -p cache/verified-updates
    phone shell "cat /data/local/tmp/next.apk | run-as $app dd of=cache/verified-updates/next.apk" 2>/dev/null
    phone shell am broadcast -n "$app/.TryUpdate" --es version "$2" --ez now "$3" >/dev/null
}
became() {
    for _ in {1..30}; do
        if [[ $(now) == "$1" ]]; then return 0; fi
        sleep 2
    done
    echo "It is still $(now), not $1." >&2
    phone logcat -d -v brief -t 400 PackageInstaller:V PackageManager:W ActivityTaskManager:I AndroidRuntime:E '*:S' | tail -40 >&2
    return 1
}
phone install -r build/outputs/apk/debug/Crosstalk-debug.apk
phone shell pm grant "$app" android.permission.POST_NOTIFICATIONS
phone shell appops set "$app" REQUEST_INSTALL_PACKAGES allow
phone shell am start -W -n "$app/.MainActivity" >/dev/null

# Tapped for: it goes in with the app on the screen, and a notification leads back.
hand_over build/next/Crosstalk-98.0.0.apk 98.0.0 true
became 98.0.0
since=$SECONDS
for _ in {1..30}; do
    # Not through a pipe: grep would stop reading at the first match, and adb would call that an error.
    notes=$(phone shell dumpsys notification --noredact)
    if [[ $notes == *'Crosstalk 98.0.0 is in'* ]]; then back=yes; break; fi
    sleep 2
done
[[ ${back:-} == yes ]] || {
    echo 'Nothing leads back to the app.' >&2
    phone shell run-as "$app" cat shared_prefs/app-update.xml >&2 || true
    phone logcat -d -v brief -t 400 AndroidRuntime:E BroadcastQueue:I NotificationService:I '*:S' | tail -30 >&2
    exit 1
}
echo 'The app put a newer version in its place when asked to, and says so.'

# By itself: only once the app has been left.
phone shell am start -W -n "$app/.MainActivity" >/dev/null
sleep 4
hand_over build/next/Crosstalk-99.0.0.apk 99.0.0 false
phone shell cmd jobscheduler run -f "$app" 7 || true
sleep 12
[[ $(now) == 98.0.0 ]] || { echo 'It went in while the app was on the screen.' >&2; exit 1; }
# Android lets an app replace itself unasked only when its last time was 30 seconds ago.
while (( SECONDS - since < 45 )); do sleep 2; done
phone shell input keyevent KEYCODE_HOME
# It waits two minutes after the app was left. Here that wait is cut short, once the app has asked Android for it.
for _ in {1..15}; do
    job=$(phone shell cmd jobscheduler run -f "$app" 7 2>&1 || true)
    if [[ $job == *'Running job'* ]]; then waits=yes; break; fi
    sleep 2
done
[[ ${waits:-} == yes ]] || {
    echo 'Left, the app plans nothing.' >&2
    phone shell run-as "$app" cat shared_prefs/app-update.xml >&2 || true
    phone shell appops get "$app" REQUEST_INSTALL_PACKAGES >&2 || true
    phone shell dumpsys activity activities | grep -m3 -E 'ResumedActivity|state=' >&2 || true
    phone logcat -d -v brief -t 300 AndroidRuntime:E ActivityTaskManager:I JobScheduler:W '*:S' | tail -30 >&2
    exit 1
}
became 99.0.0
[[ $(phone shell am start -W -n "$app/.MainActivity") == *'Status: ok'* ]]
sleep 4
phone shell pidof "$app" >/dev/null
phone exec-out screencap -p > build/pictures/a-android-updated.png
echo 'It went in by itself after the app was left, and the new version starts.'
