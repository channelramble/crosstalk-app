#!/bin/bash
set -euo pipefail
# The release archive includes the matching SettingPresets next to bin/.
: "${RUNNER_TEMP:?}" "${GITHUB_PATH:?}"
dir=$(mktemp -d "$RUNNER_TEMP/ct-xcodegen.XXXXXXXX")
cd "$dir"
curl --proto '=https' --proto-redir '=https' --fail --silent --show-error --location --retry 2 --max-time 120 \
  https://github.com/yonaskolb/XcodeGen/releases/download/2.46.0/xcodegen.zip -o xcodegen.zip
echo '4d9e34b62172d645eed6457cac13fc222569974098ef4ee9c3368bedf0196806  xcodegen.zip' | shasum -a 256 -c -
unzip -q xcodegen.zip
"$dir/xcodegen/bin/xcodegen" --version | grep -Fx 'Version: 2.46.0'
echo "$dir/xcodegen/bin" >> "$GITHUB_PATH"
