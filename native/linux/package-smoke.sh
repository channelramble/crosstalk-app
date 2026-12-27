#!/bin/bash
# Run the installed package on a new CI display, without a signed-in profile.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]] || exit 2
if [[ $1 == flatpak ]]; then
  flatpak --user remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
  flatpak --user install --noninteractive --no-related flathub org.gnome.Platform//50
  flatpak --user install --noninteractive --bundle "$2"
  command=(flatpak --user run --env=GDK_BACKEND=x11 --env=GTK_A11Y=atspi app.crosstalk.Linux)
elif [[ $1 == deb ]]; then
  command=(/usr/bin/crosstalk-desktop)
else
  exit 2
fi
export GDK_BACKEND=x11 GSK_RENDERER=cairo GTK_A11Y=atspi LIBGL_ALWAYS_SOFTWARE=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export FLATPAK_USER_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/flatpak"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export XDG_DATA_HOME="$scratch/data"
mkdir -m 700 "$XDG_DATA_HOME"
xvfb-run -a dbus-run-session -- /usr/bin/python3 -B "$(dirname "$0")/installed.py" --pairing "${command[@]}"
