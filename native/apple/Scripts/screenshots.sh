#!/bin/bash
# Retain the old command shape, but capture an isolated app running the production web bundle.
set -euo pipefail
target=${2:?Pass the old app path (ignored), an output directory, and iphone or ipad}
platform=${3:?Pass iphone or ipad}
case "$platform" in iphone|ipad) ;; *) exit 1 ;; esac
exec python3 -B "$(dirname "$0")/preview.py" "$platform" --pictures "$target"
