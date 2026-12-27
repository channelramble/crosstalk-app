"""Compare the live message font with GTK at real desktop text scales in isolated X11 sessions."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_hub import clean_env, locks, preview_server


def measure(scale, output):
    from app import Adw, Gio, GLib, Gtk, Window
    from bridge import SessionStore
    from protocol import pair
    from notifications import fits_desktop
    from test_protocol import Memory
    import gi
    gi.require_version("GdkX11", "4.0")
    from gi.repository import GdkX11, Pango
    scratch = Path(tempfile.gettempdir())
    if not scratch.name.startswith("ct-native-preview-"):
        raise RuntimeError("A private test desktop is required")
    store = SessionStore(Memory())
    store.save(pair("http://127.0.0.1:8451", sys.stdin.readline().strip()))
    app = Adw.Application(application_id="app.crosstalk.Linux.Scale", flags=Gio.ApplicationFlags.NON_UNIQUE)
    result = []

    def boot(app):
        window = Window(app, store=store, profile_root=scratch)
        window.set_default_size(1640, 1080)
        window.present()
        busy = False
        deadline = time.monotonic() + 35

        def measured(view, task):
            nonlocal busy
            busy = False
            raw = view.evaluate_javascript_finish(task).to_string()
            if not raw:
                return
            web, size, nominal, text, viewport = json.loads(raw)
            web *= view.get_width() / viewport
            label = Gtk.Label(label=text)
            layout = label.get_layout()
            layout.set_font_description(Pango.FontDescription.from_string(f"Cantarell {nominal * .75}"))
            gtk = layout.get_pixel_size()[0]
            print(f"Desktop {scale}% / nominal {nominal}px / message {size}px / GTK width {gtk} / WebKit width {web}", flush=True)
            if not fits_desktop("OK?") or fits_desktop("W" * 70):
                raise AssertionError("Desktop notification wrapping did not reflect the system font")
            xid = GdkX11.X11Surface.get_xid(window.get_surface())
            subprocess.run(["import", "-window", str(xid), output / f"b-linux-{scale}.png"], check=True, timeout=10)
            result.append(abs(window.appearance()["textScale"] - 1) < .01 and abs(web / gtk - 1) < .10)
            app.quit()

        def read():
            nonlocal busy
            if time.monotonic() > deadline:
                app.quit()
                return False
            if window.bridge and window.bridge.ready and not busy:
                busy = True
                window.view.evaluate_javascript("""(() => {
                  if (!window.ctPreview?.('chat', 'light')) return '';
                  const msg = Array.from(document.querySelectorAll('.msg.agent .md p')).find(el =>
                    el.textContent.includes('I can save the calendar'));
                  if (!msg) return '';
                  const style = getComputedStyle(msg);
                  const nominal = parseFloat(style.getPropertyValue('--p-type')) || 15;
                  const range = document.createRange();
                  range.selectNodeContents(msg);
                  const width = Array.from(range.getClientRects()).reduce((sum, rect) => sum + rect.width, 0);
                  return JSON.stringify([width, parseFloat(style.fontSize), nominal, msg.textContent, innerWidth]);
                })()""", -1, None, None, None, measured)
            return True
        GLib.timeout_add(200, read)
    app.connect("activate", boot)
    app.run(["scale.py"])
    if result != [True]:
        raise AssertionError(f"Message and label sizes were not verified at {scale}%")


def run(output):
    for scale in (100, 130, 200):
        with locks(), tempfile.TemporaryDirectory(prefix="ct-native-preview-", dir="/tmp") as directory:
            scratch = Path(directory)
            with preview_server(scratch) as code:
                config = scratch / "settings.conf"
                config.write_text(f'Xft/DPI {round(96 * 1024 * scale / 100)}\nGtk/FontName "Cantarell 11"\n')
                env = dict(clean_env(), HOME=directory, TMPDIR=directory, GDK_BACKEND="x11", GSK_RENDERER="cairo",
                           LIBGL_ALWAYS_SOFTWARE="1", WEBKIT_DISABLE_DMABUF_RENDERER="1", GTK_A11Y="none")
                if scale == 200:
                    env.update(ADW_DEBUG_HIGH_CONTRAST="1", GTK_THEME="HighContrast", LANGUAGE="ar", LANG="ar_EG.UTF-8")
                subprocess.run(["xvfb-run", "-a", "-s", "-screen 0 1920x1400x24", "dbus-run-session", "--",
                                "bash", "-ec", 'xsettingsd -c "$1" & m=$!; trap "kill $m" EXIT; sleep .5; shift; "$@"',
                                "settings", config, sys.executable, "-B", __file__, str(scale), output],
                               env=env, input=code + "\n", text=True, check=True, timeout=70)


if __name__ == "__main__":
    path = Path(sys.argv[-1]).resolve()
    if len(sys.argv) == 2:
        run(path)
    else:
        measure(int(sys.argv[1]), path)
