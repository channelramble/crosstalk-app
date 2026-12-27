"""Exercise the real web build against a dedicated, temporary web/e2e/hub.ts."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import urllib.request

from app import Adw, Gdk, Gio, GLib, Gtk, Window, gi
from bridge import SessionStore
from protocol import NoRedirect, pair
from notifications import Notifications
from desktop import Desktop
from test_protocol import Memory

HOME = "http://127.0.0.1:8451"

gi.require_version("GdkX11", "4.0")
from gi.repository import GdkX11


def drag_source(directory, destination, x, y):
    """Another X11 client offers a file URI, just like a file manager."""
    authority = Path(os.environ.get("XAUTHORITY", ""))
    if (not authority.parent.name.startswith("xvfb-run.") or not authority.is_file()
            or Path.home() != directory or os.environ.get("GDK_BACKEND") != "x11"):
        raise RuntimeError("Pointer tests require the isolated xvfb-run desktop.")
    sample = directory / "Planting plan.txt"
    sample.write_text("Plant thyme outside.")
    Gtk.init()
    loop = GLib.MainLoop()
    window = Gtk.Window(decorated=False, default_width=180, default_height=96)
    label = Gtk.Label(label=sample.name)
    window.set_child(label)
    source = Gtk.DragSource(actions=Gdk.DragAction.COPY)
    data = GLib.Bytes.new((sample.as_uri() + "\r\n").encode())
    source.set_content(Gdk.ContentProvider.new_for_bytes("text/uri-list", data))
    source.connect("drag-begin", lambda *_: print("External GTK file drag began", flush=True))
    source.connect("drag-end", lambda *_: loop.quit())
    label.add_controller(source)
    window.present()
    xid = str(GdkX11.X11Surface.get_xid(window.get_surface()))
    # Leave both GTK main loops free for XDND negotiation and data transfer.
    # Cross the drag threshold inside the source before entering the chat.
    pointer = subprocess.Popen([
        "xdotool", "sleep", "0.4", "windowmove", xid, "20", "160", "windowraise", xid,
        "mousemove", "--window", xid, "30", "40", "sleep", "0.15", "mousedown", "1", "sleep", "0.15",
        "mousemove", "--window", xid, "80", "40", "sleep", "0.2",
        "mousemove", "--window", xid, "140", "40", "sleep", "0.15",
        "mousemove", "--window", destination, str(int(x) - 60), y, "sleep", "0.25",
        "mousemove", "--window", destination, x, y, "sleep", "0.5", "mouseup", "1",
    ])
    timeout = GLib.timeout_add_seconds(10, loop.quit)
    loop.run()
    if pointer.wait(timeout=4) or not GLib.MainContext.default().find_source_by_id(timeout):
        raise RuntimeError("X11 file drag did not finish")
    GLib.source_remove(timeout)
    window.destroy()


def connect_test_hub():
    directory = Path(tempfile.gettempdir())
    state = json.loads((directory / "crosstalk-browser-state-8451.json").read_text())
    workspace = Path(state["workspaceRoot"])
    if workspace.parent.resolve() != directory.resolve() or not workspace.name.startswith("crosstalk-browser-"):
        raise RuntimeError("Start an isolated browser test hub first.")

    def post(path, body):
        request = urllib.request.Request(HOME + path, json.dumps(body).encode(), {
            "Authorization": "Bearer " + state["token"], "Content-Type": "application/json",
        })
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=10) as stream:
            return json.load(stream)

    saved = pair(HOME, post("/api/pairing-codes", {})["code"])
    post("/api/chats", {"name": "Window garden", "provider": "codex", "permissionMode": "ask"})
    return saved, pair(HOME, post("/api/pairing-codes", {})["code"])


class TestPortal:
    """Capture portal calls in memory. No desktop or system lock service is contacted."""
    def __init__(self):
        self.authenticated = self.attempted = self.answered = self.withdrawn = False

    def post(self, group, serial, note, accepted):
        accepted()
        if "approval" in note:
            self.current = (group, serial)
            self.attempted = True
            self.service.activate(group, serial, "approve")

    def locked(self, route, key):
        if self.attempted and not self.authenticated and route.startswith("#/room/") and key == "":
            self.authenticated = True
            self.answered = True
            self.service.activate(*self.current, "approve")

    def remove(self, group):
        if self.answered and group == self.current[0]:
            self.withdrawn = True


TEST = """
(scenario => {
  // At document start the host has handed off the session. Test storage after the bridge consumes it.
  if (!window.crosstalkNativeReceive) return 'waiting for the bridge';
  if ('crosstalkNativeSession' in window || localStorage.getItem('crosstalk.machines.v1') ||
      localStorage.getItem('crosstalk.conn.v1')) return 'unexpected storage';
  const paper = document.documentElement.dataset.theme === 'paper';
  if (window.chatHash && location.hash !== window.chatHash) {
    if (paper) location.hash = window.chatHash;
    else document.querySelector('[data-theme-tile="paper"]')?.click();
    return 'choosing theme';
  }
  const form = document.querySelector('textarea[aria-label="Message"]');
  if (!form) return 'waiting for composer';
  const draft = 'Plant basil indoors';
  const saved = Object.keys(localStorage).filter(k => k.startsWith('crosstalk.draft.'));
  if (scenario === 'reconnected') {
    if (document.documentElement.dataset.nativeRevision !== '2') return 'waiting for new page';
    if (!paper || form.value !== draft) return 'waiting for draft after update';
    const sent = document.querySelectorAll('.msg.human[data-mid]');
    if (sent.length > 1) return 'duplicate message';
    return sent.length === 1 && sent[0].textContent.includes('ASK_RUN:make') ? 'passed' : 'waiting for history';
  }
  if (scenario === 'cleared') {
    if (!paper && !form.value && !saved.length && !localStorage.getItem('crosstalk.theme.v1')) return 'passed';
    return 'storage was not cleared';
  }
  if (scenario === 'restore') {
    if (!paper || form.value !== draft) return 'waiting for saved draft and theme';
    return 'restored';
  }
  function type(text) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(form, text);
    form.dispatchEvent(new Event('input', {bubbles:true}));
  }
  if (!window.attached) {
    const control = document.querySelector('button[aria-label="Remove folder Garden"]');
    if (!control) return 'waiting for folder attachment';
    if (!window.checkedFolder) return 'check unpacked folder';
    control.click();
    window.attached = true;
    return 'removed unpacked folder';
  }
  if (!window.checkedDrop) {
    const dropped = document.querySelectorAll('button[aria-label="Remove Planting plan.txt"]');
    if (!dropped.length) return 'waiting for external file drop';
    if (dropped.length !== 1 || document.querySelector('.msg.human[data-mid]')) return 'invalid drop';
    if (form.value !== 'Share basil') return 'drop replaced the existing draft';
    dropped[0].click();
    window.checkedDrop = true;
    return 'external file reached the unsent draft once';
  }
  if (!window.started) {
    if (form.value !== "Share basil") return 'waiting for shared draft';
    window.started = true;
    type('ASK_RUN:make');
    return 'draft';
  }
  const send = document.querySelector('button[aria-label="Send"]:enabled');
  if (send && !window.sent) {
    window.sent = true;
    send.click();
    return 'sent';
  }
  if (document.body.innerText.includes('Decision: accept') && !window.chatHash) {
    window.chatHash = location.hash;
    location.hash = '#/settings/device';
    return 'received decision';
  }
  if (window.chatHash && paper) {
    if (form.value !== draft) type(draft);
    if (saved.some(k => localStorage.getItem(k) === draft)) return 'ready for update';
    return 'waiting for draft';
  }
  return 'waiting';
})
"""


def run_window(scenario, directory, saved, listener):
    app = Adw.Application(application_id="app.crosstalk.Linux.Test", flags=Gio.ApplicationFlags.NON_UNIQUE)
    store = SessionStore(Memory())
    store.save(saved)
    stage = "connecting"
    start = time.monotonic()
    opened = None
    portal = TestPortal()
    script = TEST + "(" + json.dumps(scenario) + ")"
    restarted = False

    def boot(app):
        nonlocal stage
        if scenario == "save":
            # A second paired test device is in the background while this window is active.
            portal.service = Notifications(app, portal.locked, portal=portal, authenticated=lambda: portal.authenticated)
            portal.service.sync(listener["machines"])
        app.desktop = Desktop(app, lambda owner: Window(owner, store=store, profile_root=directory))
        # The synthetic background device above owns the only notification stream in this test.
        app.notices = None
        window = app.desktop.open_window()
        second = None
        busy = False
        drag = None

        def result(view, task):
            nonlocal stage, busy, script, restarted, drag
            busy = False
            try:
                value = view.evaluate_javascript_finish(task).to_string()
            except GLib.Error:
                if restarted:  # Navigation replaces the script's execution context.
                    return
                raise
            if value != stage and value != "waiting":
                stage = value
                print("Linux live test:", scenario, value, flush=True)
            if stage == "check unpacked folder":
                copies = list(directory.glob("crosstalk-browser-*/**/Garden/notes/basil.txt"))
                if any(file.read_text() == "Plant seeds" for file in copies):
                    view.evaluate_javascript("window.checkedFolder = true", -1, None, None, None, None)
            elif stage == "removed unpacked folder":
                xid = str(GdkX11.X11Surface.get_xid(window.get_surface()))
                drag = subprocess.Popen([sys.executable, "-B", __file__, "drag-source", xid,
                                         str(window.get_width() * 3 // 4), str(window.get_height() // 2)],
                                        stdin=subprocess.DEVNULL)
            elif stage == "ready for update":
                if restarted or not portal.withdrawn or window.recoveries or store.replies():
                    return
                print("All shared text, folder and drop receipts retired their private copies.", flush=True)
                request = urllib.request.Request("http://127.0.0.1:8452/api/test/restart", data=b"")
                with urllib.request.build_opener(NoRedirect()).open(request, timeout=4) as response:
                    if response.status != 202 or json.load(response)["revision"] != 2:
                        raise RuntimeError("Unexpected fixture revision")
                restarted = True
                script = TEST + "('reconnected')"
                stage = "waiting for new page"
            elif stage == "restored":
                stage = "signing out"
                # Logout tears down the web process. Don't wait for a JavaScript reply.
                view.evaluate_javascript("window.crosstalkNative.post(JSON.stringify({t:'session', machines:[]}))",
                                         -1, None, None, None, None)
            elif stage in ("unexpected storage", "storage was not cleared", "invalid drop",
                           "drop replaced the existing draft"):
                app.quit()
            elif stage == "passed":
                if scenario == "save" and not portal.withdrawn:
                    stage = "waiting for withdrawal"
                    return
                GLib.timeout_add(600, app.quit)

        def check():
            nonlocal stage, busy, second, opened, drag
            if drag:
                if drag.poll() is None:
                    return True
                if drag.returncode:
                    stage = "external file drag failed"
                    app.quit()
                    return False
                drag = None
            if scenario == "restore" and stage == "signing out":
                if window.bridge is None and not store.load() and isinstance(window.get_content(), Adw.ToolbarView):
                    stage = "passed"
                    app.quit()
                return True
            if busy or stage == "passed" or not window.bridge or not window.chats.rows or window.view.is_loading():
                return True
            if stage == "connecting" and scenario == "save" and not portal.service.streams[""].ready:
                return True
            if stage == "connecting" and scenario == "restore":
                if window.headline.get_title() == "Window garden":
                    stage = "restored chat"
                return True
            if stage == "connecting":
                for info, row in window.chats.rows.values():
                    if info["title"] == "Window garden":
                        window.open_chat("focus.search")
                        if not (window.chats.query.has_focus() or window.chats.query.get_focus_child()):
                            raise RuntimeError("Search did not get the keyboard focus.")
                        opened = time.monotonic()
                        print("First usable list (180 ms polling):", round((opened - start) * 1000), "ms", flush=True)
                        row.get_parent().emit("row-activated", row)
                        stage = "chat opened"
                        break
            elif stage == "chat opened" and scenario == "save" and window.headline.get_title() == "Window garden":
                print("Room header (180 ms polling):", round((time.monotonic() - opened) * 1000), "ms", flush=True)
                second = app.desktop.open_window(True)
                stage = "second window"
            elif stage == "second window":
                if second is not window and second.bridge and second.headline.get_title() == "Window garden":
                    second.close()
                    window.present()
                    app.desktop.shortcuts()
                    stage = "shortcuts"
            elif stage == "shortcuts" and (app.desktop.shortcut_window or window.get_visible_dialog()):
                (app.desktop.shortcut_window or window.get_visible_dialog()).close()
                stage = "desktop"
            elif stage == "desktop" and not window.get_visible_dialog():
                app.desktop.portals.preferences(window)
                stage = "desktop open"
            elif stage == "desktop open" and window.get_visible_dialog():
                window.get_visible_dialog().close()
                from unittest.mock import patch
                sample = directory / "Garden"
                (sample / "notes").mkdir(parents=True)
                (sample / "notes" / "basil.txt").write_text("Plant seeds")
                files = Gdk.FileList.new_from_array([Gio.File.new_for_path(str(sample))])
                with patch("app.question", side_effect=lambda win, title, body, actions, reply: reply("upload")):
                    if not window.drop_folders(None, files, 0, 0):
                        raise RuntimeError("The folder wasn't accepted by the chat.")
                window.compose("Share basil")
                stage = "shared"
            elif stage != "chat opened" or window.headline.get_title() == "Window garden":
                busy = True
                window.view.evaluate_javascript(script, -1, None, None, None, result)
            return True
        GLib.timeout_add(180, check)
        GLib.timeout_add_seconds(40 if scenario == "save" else 18, app.quit)

    app.connect("activate", boot)
    app.run(["live_test.py"])
    if scenario == "save" and stage == "passed" and not portal.withdrawn:
        raise RuntimeError("The paired notification was not accepted and withdrawn.")
    if stage != "passed":
        raise RuntimeError(f"The Linux {scenario} test stopped at {stage}. Check the test hub and try again.")


def main():
    directory = Path(tempfile.gettempdir())
    if os.environ.get("CROSSTALK_LINUX_TEST_HUB") != "isolated" or not directory.name.startswith("ct-native-test-"):
        raise RuntimeError("Run this check with native/test_hub.py linux.")
    if len(sys.argv) == 1:
        saved = connect_test_hub()
        # A fresh process for each launch prevents memory-only state from passing the test.
        for scenario in ("save", "restore", "cleared"):
            subprocess.run([sys.executable, "-B", __file__, scenario], input=json.dumps(saved),
                           text=True, check=True, timeout=44 if scenario == "save" else 21)
    elif sys.argv[1] == "drag-source":
        drag_source(directory, *sys.argv[2:])
    else:
        run_window(sys.argv[1], directory, *json.load(sys.stdin))


if __name__ == "__main__":
    main()
