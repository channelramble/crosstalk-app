#!/usr/bin/env bash
# One paired session for both system appearances. Hosted by native/test_hub.py.
set -euo pipefail
source "$(dirname "$0")/ci-hub.sh"
mkdir -p build/pictures
status=0
# Graphics crashes on a second WebView launch are isolated on hosted CI.
# Local full runs still exercise the original single paired session.
pass="${CT_ANDROID_PREVIEW_PASS:-all}"
for scheme in light dark; do
    [[ "$pass" == all || "$pass" == "$scheme" || ( "$pass" == themes && "$scheme" == light ) ]] || continue
    night=no
    if [ "$scheme" = dark ]; then night=yes; fi
    phone shell cmd uimode night "$night"
    sleep 2
    run_test LivePreviews -e scheme "$scheme" -e audit yes -e pass "$pass" || status=1
    scenes=(list chat sheet settings custom console)
    if [[ "$pass" == themes ]]; then scenes=(console custom)
    elif [[ "$pass" == light ]]; then scenes=(list chat sheet settings notice ended)
    elif [[ "$scheme" == light ]]; then scenes+=(notice ended); fi
    for scene in "${scenes[@]}"; do
        file="a-android-$scene-$scheme.png"
        if [[ ! -s "build/pictures/$file" ]] && ! collect_picture "$scene-$scheme"; then
            collect_picture "diagnostic-$scene-$scheme" || true
            echo "Missing $scene in $scheme mode." >&2
            status=1
        fi
    done
done

if [[ "$pass" == light || "$pass" == themes || "$pass" == dark ]]; then exit "$status"; fi
phone shell cmd uimode night yes
# This is the disposable API 35 emulator only. Restore its original settings
# before the separate smoke test, including when a scanner check fails.
previous_font="$(phone shell settings get system font_scale | tr -d '\r')"
previous_contrast="$(phone shell settings get secure contrast_level | tr -d '\r')"
previous_motion="$(phone shell settings get global animator_duration_scale | tr -d '\r')"
restore_setting() {
    if [[ "$3" == null ]]; then phone shell settings delete "$1" "$2"
    else phone shell settings put "$1" "$2" "$3"; fi
}
restore_accessibility() {
    restore_setting system font_scale "$previous_font"
    restore_setting secure contrast_level "$previous_contrast"
    restore_setting global animator_duration_scale "$previous_motion"
    phone shell cmd locale set-app-locales "$app" --user 0
    cleanup
}
trap restore_accessibility EXIT
for scale in 1.3 2.0; do
    [[ "$pass" == all || "$pass" == "scale${scale/./}0" ]] || continue
    phone shell settings put system font_scale "$scale"
    sleep 2
    run_test TextScaleAudit -e scale "$scale" -e pass "$pass" || status=1
done
if [[ "$pass" == scale* ]]; then exit "$status"; fi
phone shell settings put system font_scale 2.0
phone shell settings put secure contrast_level 1.0
phone shell settings put global animator_duration_scale 0.0
phone shell cmd locale set-app-locales "$app" --user 0 --locales ar
sleep 2
run_test AccessibilityAudit -e pass "$pass" || status=1
for scene in accessibility-dark accessibility-chat-dark; do
    if [[ ! -s "build/pictures/a-android-$scene.png" ]] && ! collect_picture "$scene"; then
        echo "Missing $scene picture." >&2
        status=1
    fi
done
exit "$status"
