"""A real WebKit window and local stand-in page; no account or login keyring is opened."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import faulthandler
import json
import threading
import sys
import subprocess
import tempfile
from pathlib import Path

from app import Adw, Gio, GLib, Window, gi

gi.require_version("GdkX11", "4.0")
from gi.repository import GdkX11
from bridge import SessionStore
from protocol import pair
from test_protocol import Memory, example


class Hub(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path != "/api/pair" or data["code"] != "ABCD-EFGH":
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"token":"example-only"}')

    def do_GET(self):
        if self.path != "/":
            self.send_error(404)
            return
        if getattr(self.server, "down", True):
            self.server.down = False
            self.send_error(503)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        if self.server.legacy:
            self.wfile.write(b"""<!doctype html><p>Opening</p><script>
            const saved = JSON.parse(localStorage.getItem('crosstalk.machines.v1'));
            if (saved.list.length === 1 && saved.list[0].token === "example-only" &&
                !Object.keys(localStorage).includes("crosstalk.machines.v1")) document.title = "Signed in";
            </script><body></body>""")
            return
        self.wfile.write(("""
        <!doctype html><meta charset="utf-8"><script>
        const host = window.crosstalkNative;
        const saved = window.crosstalkNativeSession;
        delete window.crosstalkNativeSession;
        if (!Object.isFrozen(host) || saved.machines[0].token !== 'example-only') throw Error('Missing session');
        const send = message => host.post(JSON.stringify(message));
        window.crosstalkNativeReceive = raw => {
          const m = JSON.parse(raw);
          if (m.t === 'act' && m.act === 'open.garden') {
            send(%s);
          } else if (m.t === 'act' && m.act === 'back') {
            send(%s);
          } else if (m.t === 'act' && m.act === 'chat.settings') {
            send(%s);
          } else if (m.t === 'reply' && m.id === 'a1' && m.value?.button === 'cancel') {
            window.unsent = 'Remember the basil';
            send({t:'connection', machine:'', name:'Studio', state:'closed', active:true});
          } else if (m.t === 'act' && m.act === 'connection.retry' && window.unsent === 'Remember the basil') {
            send({t:'connection', machine:'', name:'Studio', state:'open', active:true});
            setTimeout(() => send(%s), 200);
          }
        };
        send({t:'ready', web:'test'});
        send(%s);
        send(%s);
        send(%s);
        </script><body></body>""" % tuple(map(json.dumps, (
            example("chrome"), {**example("chrome"), "rev": 2, "back": None,
                                "screen": {"id": "rooms", "title": "Chats", "modal": False}},
            example("alert"), example("signed-out-by-home"), example("look"), example("future"), example("list"),
        )))).encode())


def main():
    if len(sys.argv) == 1:
        # WebKit's cache process may still be writing until this process exits.
        with tempfile.TemporaryDirectory(prefix="ct-native-smoke-") as directory:
            for version in ("current", "legacy"):
                subprocess.run([sys.executable, "-B", __file__, directory, version], check=True, timeout=25)
        return
    directory = sys.argv[1]
    app = Adw.Application(application_id="app.crosstalk.Linux.Test", flags=Gio.ApplicationFlags.NON_UNIQUE)
    store = SessionStore(Memory())
    legacy = sys.argv[2] == "legacy"
    stage = "legacy" if legacy else "unavailable"

    def boot(app):
        window = Window(app, store=store, profile_root=Path(directory))
        window.set_default_size(560, 680)
        window.present()

        last = None
        def check():
            nonlocal stage, last
            if stage != last:
                print("Linux smoke:", stage, flush=True)
                last = stage
            if stage == "legacy" and window.whole and window.view.get_title() == "Signed in":
                window.view.evaluate_javascript("localStorage.clear()", -1, None, None, None, None)
                stage = "sign-out"
            elif stage == "unavailable" and window.connection and window.connection.offline():
                window.connection.retry()
                stage = "list"
            elif stage == "list" and window.bridge and window.chats.rows:
                row = window.chats.rows["garden"][1]
                row.get_parent().emit("row-activated", row)
                stage = "room"
            elif stage == "room" and window.headline.get_title() == "Garden planner" and window.small:
                window.split.set_show_content(False)
                stage = "back"
            elif stage == "back" and window.headline.get_title() == "Chats":
                window.open_chat("open.garden")
                stage = "reopened"
            elif stage == "reopened" and window.headline.get_title() == "Garden planner" and window.split.get_show_content():
                window.trailing.get_first_child().emit("clicked")
                stage = "alert"
            elif stage == "alert" and window.get_visible_dialog():
                window.get_visible_dialog().close()
                stage = "offline"
            elif stage == "offline" and window.connection.banner.get_revealed() and not window.connection.offline() and window.chats.query.get_sensitive():
                if not window.profile.state.get("names"):
                    raise RuntimeError("The app has no cached chat names.")
                window.profile.remember(background=True)
                window.connection.retry()
                stage = "expired"
            elif stage == "expired" and window.bridge is None and window.pair_fields:
                address, code = window.pair_fields
                if (address.get_text() != home or store.load() != original or store.replies() != [draft]
                        or not window.profile.state.get("background")):
                    raise AssertionError("The home ending its session discarded saved data")
                code.set_text("ABCD-EFGH")
                code.emit("entry-activated")
                stage = "paired again"
            elif stage == "paired again" and window.bridge and window.bridge.ready:
                if (store.load()["machines"][1:] != [peer] or store.replies() != [draft]
                        or not window.profile.state.get("background")):
                    raise AssertionError("Pairing again discarded another computer, draft or setting")
                print("The home expired, pairing kept its address, and re-pairing retained the peer, draft and setting.", flush=True)
                window.view.evaluate_javascript("""
                    const entry = document.createElement("input");
                    document.body.append(entry);
                    entry.oninput = () => {
                      window.onbeforeunload = e => { e.preventDefault(); e.returnValue = ""; };
                      document.title = "Unsaved";
                    };
                    entry.focus();
                    document.title = "Ready for input";
                """, -1, None, None, None, None)
                stage = "preparing edit"
            elif stage == "preparing edit" and window.view.get_title() == "Ready for input":
                window.view.grab_focus()
                xid = GdkX11.X11Surface.get_xid(window.get_surface())
                subprocess.run(["xdotool", "windowfocus", "--sync", str(xid), "key", "x"], check=True, timeout=3)
                stage = "editing"
            elif stage == "editing" and window.view.get_title() == "Unsaved":
                window.close()
                stage = "discard prompt"
            elif stage == "discard prompt" and window.get_visible_dialog():
                if window.close_timer is not None:
                    raise AssertionError("The close deadline still applies to a person")
                window.get_visible_dialog().close()
                stage = "keep editing"
            elif stage == "keep editing" and not window.closing_view and not window.get_visible_dialog():
                print("A real keystroke triggered beforeunload and Cancel kept the window open.", flush=True)
                window.view.evaluate_javascript(
                    """window.onbeforeunload = null; window.crosstalkNative.post(JSON.stringify({t:'session',machines:[]}))""",
                    -1, None, None, None, None)
                stage = "sign-out"
            elif stage == "sign-out" and window.bridge is None and store.load() is None and isinstance(window.get_content(), Adw.ToolbarView):
                stage = "passed"
                app.quit()
                return False
            return True

        GLib.timeout_add(100, check)
        GLib.timeout_add_seconds(15, lambda: app.quit())

    app.connect("activate", boot)
    # A speculative WebKit connection can be idle while the real request
    # and shutdown wait behind it on a single-threaded server.
    faulthandler.dump_traceback_later(20)
    with ThreadingHTTPServer(("127.0.0.1", 0), Hub) as server:
        server.legacy = legacy
        server.down = not legacy
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            home = f"http://127.0.0.1:{server.server_port}"
            original = pair(home, "ABCD-EFGH")
            if not legacy:
                peer = dict(url="https://shed.invalid", key="https://shed.invalid",
                            name="Garden shed", token="example-peer", home=False)
                original["machines"].append(peer)
            store.save(original)
            if not legacy:
                draft = dict(origin=home, text="Remember the basil", room="garden", id="copy")
                store.replies(add=draft)
            app.run(["smoke.py"])
        finally:
            server.shutdown()
            thread.join()
            faulthandler.cancel_dump_traceback_later()
    if stage != "passed":
        raise RuntimeError(f"The live window stopped at {stage}. Check the bridge and run again.")
    if legacy:
        print("Legacy page authenticated without a persistent credential, used the full window and signed out.")
        return
    print("Recovered from an unavailable hub, opened a chat, went back, reopened it, activated a toolbar item, cancelled an alert, reconnected without reloading and cleared the sign-in.")


if __name__ == "__main__":
    main()
