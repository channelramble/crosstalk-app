#!/usr/bin/env bash
# Makes the emulator that every Android check on GitHub starts (ci-emulator.sh), for the previews and for a release.
# Its screen is part of the checks: on a narrower one the pairing form goes on below the edge, where they don't look.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${CT_ANDROID_RUNNER:-} == github-hosted && ${RUNNER_OS:-} == Linux ]] || exit 2
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
# The emulator wants over 7 GB free for the phone's storage, whatever size it's given. None of this is used here.
sudo rm -rf "$ANDROID_HOME/ndk" /usr/share/dotnet /opt/hostedtoolcache/CodeQL /opt/ghc /usr/local/.ghcup
df -h "$HOME"
# avdmanager and the emulator look for it in different folders here unless they're told.
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
image='system-images;android-35;google_apis;x86_64'
sdkmanager emulator "$image"
echo no | avdmanager create avd -n preview -k "$image" --device pixel_6
# A phone's layout, 384 dp wide, with less work for the software renderer.
config="$ANDROID_AVD_HOME/preview.avd/config.ini"
sed -i -E 's/^hw.lcd.width *=.*/hw.lcd.width=720/;s/^hw.lcd.height *=.*/hw.lcd.height=1560/;s/^hw.lcd.density *=.*/hw.lcd.density=300/;s/^skin.name *=.*/skin.name=720x1560/' "$config"
grep -qx 'hw.lcd.density=300' "$config"
