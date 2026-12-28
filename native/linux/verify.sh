#!/bin/bash
# Run in a disposable Linux environment with web/dist already built.
set -euo pipefail
pictures="${1:-pictures}"
export PYTHONDONTWRITEBYTECODE=1
(cd native/linux && /usr/bin/python3 -B -m unittest -v test_protocol test_updates test_selfupdate ReviewFiles test_review_notes test_review_lifecycle test_review_compat test_review_shell)
export GDK_BACKEND=x11 GSK_RENDERER=cairo LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 GTK_A11Y=none
xvfb-run -a dbus-run-session -- /usr/bin/python3 -B native/linux/keys.py
xvfb-run -a dbus-run-session -- /usr/bin/python3 -B native/linux/smoke.py
python3 native/test_hub.py linux
python3 native/test_hub.py linux --pictures "$pictures"
