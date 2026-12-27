#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/ci-hub.sh"
phone reverse --no-rebind tcp:8452 tcp:8452
trap 'phone reverse --remove tcp:8452; cleanup' EXIT
run_test HubSmoke
# Deliberately use a new instrumentation process to check restart and sign-out.
phone shell am force-stop "$app"
run_test RestoreSmoke
phone shell am force-stop "$app"
run_test ColdStartAudit
