#!/bin/sh
# Runs in native/apple before every `xcodegen generate`: the version all apps share, and the icon of the iPhone and its watch.
# For a build on your own device (docs/APPS.md) also the name from CT_NAME and the team you chose in Xcode.
# Both are kept for the next time, in a file Git ignores.
set -e
test -s ../VERSION
name=$CT_NAME
test -n "$name" || name=$(sed -n 's/^CT_BUNDLE_SUFFIX = \.//p' Version.xcconfig 2>/dev/null || true)
case "$name" in
  *[!A-Za-z0-9-]*) echo "CT_NAME can have letters, digits and hyphens." >&2; exit 1 ;;
esac
team=$(cat Crosstalk.xcodeproj/project.pbxproj Version.xcconfig 2>/dev/null |
  sed -n 's/.*DEVELOPMENT_TEAM = \([A-Z0-9]\{10\}\);\{0,1\}$/\1/p' | head -n 1)
{
  printf 'MARKETING_VERSION = %s\n' "$(cat ../VERSION)"
  test -z "$name" || printf 'CT_BUNDLE_SUFFIX = .%s\n' "$name"
  test -z "$team" || printf 'DEVELOPMENT_TEAM = %s\n' "$team"
} > Version.xcconfig.new
mv Version.xcconfig.new Version.xcconfig
xcrun swift Scripts/icon.swift ../../web/public/icon-square-1024.png iOSIcons.xcassets/AppIcon.appiconset/icon.png
cp iOSIcons.xcassets/AppIcon.appiconset/icon.png Watch/Assets.xcassets/AppIcon.appiconset/icon.png
