"""The app's own WebKit data, never the desktop browser's profile."""
import json
import os
from pathlib import Path
import tempfile
import subprocess

from gi.repository import GLib, WebKit


def sandbox_available():
    # Ubuntu 24.04 can reject bwrap's uid mapping. WebKit aborts the process on
    # this error, so report it before creating a WebView, while GTK still works.
    knob = Path("/proc/sys/kernel/apparmor_restrict_unprivileged_userns")
    if not knob.exists() or Path("/.flatpak-info").exists():
        return True
    try:
        if knob.read_text().strip() == "0":
            return True
        result = subprocess.run(
            ["/usr/bin/bwrap", "--unshare-user", "--ro-bind", "/", "/", "/usr/bin/true"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=4, check=False,
        )
        return result.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


class Profile:
    def __init__(self, root=None):
        data = (root or Path(GLib.get_user_data_dir())) / "crosstalk"
        cache = (root or Path(GLib.get_user_cache_dir())) / "crosstalk"
        for folder in (data, cache):
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.pending = data / "clear-web-data"
        self.path = data / "window.json"
        try:
            saved = json.loads(self.path.read_text())
        except (OSError, ValueError):
            saved = {}
        self.state = saved if isinstance(saved, dict) else {}
        self.network = WebKit.NetworkSession.new(str(data / "website"), str(cache / "cache"))

    def remember(self, **fields):
        if self.pending.exists() or all(self.state.get(k) == v for k, v in fields.items()):
            return
        self.state.update(fields)
        try:
            with tempfile.NamedTemporaryFile(dir=self.path.parent, mode="w", delete=False) as temp:
                json.dump(self.state, temp)
            os.replace(temp.name, self.path)
        except OSError:
            # A full disk must not prevent the app from opening.
            return

    def clear(self, complete):
        # If the user closes the app halfway through, repeat before the next
        # sign-in. Keep the WebKit network session alive until it confirms.
        try:
            self.pending.touch(mode=0o600)
            self.state.clear()
            self.path.unlink(missing_ok=True)
        except OSError:
            complete(False)
            return

        def finished(manager, result):
            try:
                if not manager.clear_finish(result):
                    complete(False)
                    return
                self.pending.unlink(missing_ok=True)
            except (GLib.Error, OSError):
                complete(False)
                return
            complete(True)

        self.network.get_website_data_manager().clear(WebKit.WebsiteDataTypes.ALL, 0, None, finished)
