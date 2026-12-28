#!/bin/bash
# The way in from the internet for Claude Duet's connector (main.go), for each system Crosstalk runs on:
#   hub/door/build.sh OUT [darwin-arm64 darwin-x64 linux-x64 linux-arm64]
# OUT/crosstalk-door-<system> is what a release carries and the hub fetches (hub/src/door.ts). Needs Go (go.mod says which).
set -euo pipefail
out="${1:?where to put them}"; shift
[ $# -gt 0 ] || set -- darwin-arm64 darwin-x64 linux-x64 linux-arm64
mkdir -p "$out"; out="$(cd "$out" && pwd)"
cd "$(dirname "$0")"
version="$(sed -n 's/^export const DOOR_VERSION = "\(.*\)";$/\1/p' ../src/door.ts)"
[ -n "$version" ] || { echo "hub/src/door.ts says no DOOR_VERSION" >&2; exit 1; }
for target in "$@"; do
  os="${target%-*}"; arch="${target#*-}"
  [ "$arch" = x64 ] && arch=amd64
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -ldflags "-s -w -X main.Version=$version" -o "$out/crosstalk-door-$target" .
  echo "$out/crosstalk-door-$target"
done
