"""Exercise the production web build in the Linux window on an isolated X11 display."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from app import Adw, Gio, GLib, Window, gi
from bridge import SessionStore
from protocol import pair
from test_protocol import Memory

gi.require_version("GdkX11", "4.0")
from gi.repository import GdkX11

SCENES = ("list", "chat", "sheet", "settings", "custom", "console")
STEPS = [(scene, scheme) for scheme in ("light", "dark") for scene in SCENES]
# Resize the real light chat while it is on screen, before any theme switch.
STEPS.insert(2, ("chat", "light"))


class PreviewWindow(Window):
    # In a real session DEFAULT follows the desktop. On this private
    # display the test supplies the desktop preference. An explicit theme
    # can override it temporarily, but cannot change the preference.
    platform_scheme = Adw.ColorScheme.FORCE_LIGHT
    page_appearance = None

    def apply_scheme(self, *_):
        desired = self.platform_scheme if self.scheme == Adw.ColorScheme.DEFAULT else self.scheme
        if self.style.get_color_scheme() != desired:
            self.style.set_color_scheme(desired)

    def update_theme(self, data):
        self.page_appearance = (data["mode"], data["scheme"])
        super().update_theme(data)

    def matches(self, scene, scheme):
        mode = {"custom": "theme", "console": "web"}.get(scene, "platform")
        return self.style.get_dark() == (scheme == "dark") and self.page_appearance == (mode, scheme)


def main():
    destination = Path(sys.argv[1]).resolve()
    scratch = Path(tempfile.gettempdir())
    if not scratch.name.startswith("ct-native-preview-") or not (scratch / "crosstalk-browser-state-8451.json").is_file():
        raise RuntimeError("Start the preview with native/test_hub.py.")
    store = SessionStore(Memory())
    store.save(pair("http://127.0.0.1:8451", sys.stdin.readline().strip()))
    app = Adw.Application(application_id="app.crosstalk.Linux.Preview", flags=Gio.ApplicationFlags.NON_UNIQUE)
    index = 0

    def boot(app):
        style = Adw.StyleManager.get_default()
        style.set_color_scheme(Adw.ColorScheme.FORCE_LIGHT)
        window = PreviewWindow(app, store=store, profile_root=scratch)
        window.set_default_size(1220, 922)
        window.present()
        busy = False
        until = time.monotonic() + 30
        settled = 0

        def picture_preview(xid):
            nonlocal busy
            busy = True
            icon = Path(__file__).resolve().parents[2] / "web/public/icon-1024.png"
            dialog = window.files.preview_picture("Crosstalk.png", Gio.File.new_for_path(str(icon)),
                                                 lambda: window.files.save_as("Crosstalk.png", lambda _: None))

            def snap():
                nonlocal busy, settled
                if dialog != window.get_visible_dialog() or dialog.get_width() < 800 or dialog.get_height() < 600:
                    raise AssertionError("Expected a full-size picture preview")
                target = destination / "a-linux-preview-light.png"
                subprocess.run(["import", "-window", str(xid), str(target)], check=True, timeout=10)
                print("Captured", target.name, dialog.get_width(), dialog.get_height(), flush=True)
                dialog.close()
                settled = time.monotonic() + .65
                busy = False
                return False
            GLib.timeout_add(750, snap)

        def captured(view, result):
            nonlocal busy, index, until, settled
            busy = False
            if not view.evaluate_javascript_finish(result).to_boolean():
                return
            scene, scheme = STEPS[index]
            if not window.matches(scene, scheme):
                return
            if not window.chats.rows or (scene == "sheet") != window.modal or (scene == "console") != window.whole:
                return
            if scene == "sheet" and (not window.last_bar or window.last_bar["screen"]["id"] != "room"
                                     or window.headline.get_title() != "Garden planner"):
                return
            # Xvfb contains only this test. Even here, capture the app's XID exclusively.
            xid = GdkX11.X11Surface.get_xid(window.get_surface())
            if not xid:
                raise RuntimeError("The test window has not opened.")
            narrow = index == 2
            if narrow and (not window.small or window.get_width() >= 720 or not window.split.get_show_content()):
                return
            target = destination / ("b-linux-narrow.png" if narrow else f"a-linux-{scene}-{scheme}.png")
            subprocess.run(["import", "-window", str(xid), str(target)], check=True, timeout=10)
            print("Captured", target.name, "GTK dark", style.get_dark(), "page", window.page_appearance, flush=True)
            index += 1
            if index == len(STEPS):
                app.quit()
                return
            until = time.monotonic() + 18
            if index in (2, 3):
                size = ("560", "850") if index == 2 else ("1220", "922")
                subprocess.run(["xdotool", "windowsize", str(xid), *size], timeout=5, check=True)
                settled = time.monotonic() + .7
                if index == 3:
                    busy = True
                    GLib.timeout_add(750, picture_preview, xid)
            elif STEPS[index][1] != scheme:
                window.platform_scheme = Adw.ColorScheme.FORCE_DARK
                window.apply_scheme()

        def step():
            nonlocal busy
            if time.monotonic() > until:
                print("Preview timeout", STEPS[index], "GTK dark", style.get_dark(),
                      "page", window.page_appearance, "sheet", window.modal, flush=True)
                app.quit()
                return False
            if time.monotonic() < settled or busy or not window.bridge or not window.bridge.ready:
                return True
            busy = True
            script = ("Boolean(window.ctPreview?.(..." + json.dumps(STEPS[index]) +
                      ") && document.documentElement.dataset.scheme === " + json.dumps(STEPS[index][1]) + ")")
            window.view.evaluate_javascript(script, -1, None, None, None, captured)
            return True

        GLib.timeout_add(140, step)

    app.connect("activate", boot)
    app.run(["previews.py"])
    if index != len(STEPS):
        raise RuntimeError("Preview stopped at " + "-".join(STEPS[index]) + ". Check the web build and the test hub.")


if __name__ == "__main__":
    main()
