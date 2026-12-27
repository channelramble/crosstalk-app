#!/usr/bin/env bash
# Only a hosted test emulator launched by ci-emulator.sh, never a connected device.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${CT_ANDROID_RUNNER:-} == github-hosted && ${RUNNER_OS:-} == Linux ]] || exit 2
[[ ${ANDROID_SERIAL:-} == emulator-5554 && ${CT_TEST_EMULATOR_PID:-} =~ ^[0-9]+$ ]] || exit 2
kill -0 "$CT_TEST_EMULATOR_PID"
phone() { timeout -k 5 90 adb -s "$ANDROID_SERIAL" "$@"; }
[[ $(phone shell getprop ro.kernel.qemu | tr -d '\r') == 1 ]] || exit 2
cd "$(dirname "$0")"
apk=build/outputs/apk/release/Crosstalk-release-unsigned.apk
[[ -s $apk ]]
tools="$ANDROID_HOME/build-tools/36.0.0"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
unzip -Z1 "$apk" > "$scratch/entries"
if grep -qE '^assets/(fixtures/|demo[.]html)' "$scratch/entries"; then
    echo 'Release package contains development chats.' >&2
    exit 1
fi
grep -qx 'assets/legacy.js' "$scratch/entries"
# The original APK and the actual signing job are independent of this disposable key.
"$JAVA_HOME/bin/keytool" -genkeypair -keystore "$scratch/test.p12" -storetype PKCS12 \
    -alias smoke -keyalg RSA -keysize 2048 -validity 1 -dname 'CN=Disposable test' -storepass transient -keypass transient
"$tools/apksigner" sign --ks "$scratch/test.p12" --ks-key-alias smoke --ks-pass pass:transient \
    --out "$scratch/launch.apk" "$apk"
"$tools/apksigner" verify "$scratch/launch.apk"
app=app.crosstalk.android
# The preview stage has the two debug packages with a different signature.
if phone shell pm path "$app.test" | grep -q package:; then phone uninstall "$app.test"; fi
if phone shell pm path "$app" | grep -q package:; then phone uninstall "$app"; fi
phone install "$scratch/launch.apk"
phone shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER \
    -n "$app/.MainActivity" > "$scratch/activity"
grep -q 'Status: ok' "$scratch/activity"
for attempt in {1..10}; do
    sleep 2
    phone shell uiautomator dump /data/local/tmp/ct-installed.xml >/dev/null || continue
    phone exec-out cat /data/local/tmp/ct-installed.xml > "$scratch/window"
    if grep -q 'Connect to Crosstalk' "$scratch/window" && grep -q 'Pairing code' "$scratch/window"; then
        ! grep -q 'Explore sample chats' "$scratch/window" || exit 1
        phone shell pidof "$app" >/dev/null
        echo 'Android release copy installed and reached the pairing form.'
        phone uninstall "$app"
        exit 0
    fi
done
echo 'The installed app did not reach the pairing form. On the screen:' >&2
grep -oE 'text="[^"]+"' "$scratch/window" >&2 || echo 'nothing with words' >&2
exit 1
