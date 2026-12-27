"""Optional 20-minute Linux memory measurement, including WebKit subprocesses."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_hub import isolated_server, locks


def sample():
    # Sum RSS for the entire process tree. PSS discounts pages shared by
    # WebKit and the UI where the kernel permits reading smaps_rollup.
    children = {}
    for proc in Path("/proc").glob("[0-9]*"):
        try:
            lines = (proc / "status").read_text().splitlines()
            parent = next(int(row.split()[1]) for row in lines if row.startswith("PPid:"))
            children.setdefault(parent, []).append(int(proc.name))
        except (OSError, StopIteration):
            pass
    pids = [os.getpid()]
    for pid in pids:
        pids.extend(children.get(pid, ()))
    rss = pss = count = 0
    for pid in pids:
        directory = Path("/proc") / str(pid)
        try:
            rss += next(int(row.split()[1]) for row in (directory / "status").read_text().splitlines()
                        if row.startswith("VmRSS:"))
            pss += next(int(row.split()[1]) for row in (directory / "smaps_rollup").read_text().splitlines()
                        if row.startswith("Pss:"))
            count += 1
        except (OSError, StopIteration):
            pass
    if len(pids) < 2:
        raise RuntimeError("Missing WebKit subprocesses")
    return {"processes": len(pids), "RSS MiB": round(rss / 1024, 1),
            "PSS MiB": round(pss / 1024, 1) if count == len(pids) else "unavailable"}


def measure():
    from app import Adw, Gio, GLib, Window
    from bridge import SessionStore
    from live_test import Memory, connect_test_hub
    saved, _ = connect_test_hub()
    store = SessionStore(Memory())
    store.save(saved)
    app = Adw.Application(application_id="app.crosstalk.Linux.Memory", flags=Gio.ApplicationFlags.NON_UNIQUE)
    started = None
    last = -1
    done = False

    def activated(app):
        window = Window(app, store=store, profile_root=Path(tempfile.gettempdir()))
        window.present()
        opened = False
        busy = False

        def observed(view, task):
            nonlocal busy, started, last, done
            busy = False
            if not view.evaluate_javascript_finish(task).to_boolean():
                if started:
                    app.quit()
                return
            now = time.monotonic()
            started = started or now
            elapsed = int(now - started)
            if elapsed // 60 != last:
                last = elapsed // 60
                print(elapsed, "s", sample(), flush=True)
            if elapsed >= 1200:
                done = True
                app.quit()

        def poll():
            nonlocal opened, busy
            if busy or not window.bridge or not window.bridge.ready:
                return True
            if not opened:
                for info, row in window.chats.rows.values():
                    if info["title"] == "Window garden":
                        row.get_parent().emit("row-activated", row)
                        opened = True
                        break
            elif window.headline.get_title() == "Window garden":
                busy = True
                window.view.evaluate_javascript("""(() => {
                   const box = document.querySelector('textarea[aria-label="Message"]');
                   if (!box) return false;
                   if (!window.sent) {
                     if (!box.value) {
                       Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'LONG_STEP');
                       box.dispatchEvent(new Event('input', {bubbles:true}));
                     } else {
                       const send = document.querySelector('button[aria-label="Send"]:enabled');
                       if (send) {window.sent = true; send.click()}
                     }
                   }
                   return Boolean(document.querySelector('button.send.stop'));
                })()""", -1, None, None, None, observed)
            return True
        GLib.timeout_add_seconds(1, poll)
        GLib.timeout_add_seconds(1240, app.quit)

    app.connect("activate", activated)
    app.run(["memory.py"])
    if not done:
        raise RuntimeError("A reply didn't stay active for the full measurement.")


def run():
    with locks(), tempfile.TemporaryDirectory(prefix="ct-native-test-", dir="/tmp") as directory:
        with isolated_server(Path(directory)) as (env, _):
            env.update(GDK_BACKEND="x11", GSK_RENDERER="cairo", LIBGL_ALWAYS_SOFTWARE="1",
                       WEBKIT_DISABLE_DMABUF_RENDERER="1", GTK_A11Y="none")
            subprocess.run(["xvfb-run", "-a", "dbus-run-session", "--", "/usr/bin/python3",
                            "-B", __file__, "--measure"], env=env, check=True, timeout=1260)


if __name__ == "__main__":
    if sys.argv[1:] == ["--measure"]:
        measure()
    else:
        run()
