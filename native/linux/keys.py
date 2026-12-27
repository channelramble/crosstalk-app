"""Press real X11 keys with two differently ordered command lists and WebKit focus."""
import subprocess
from test_protocol import example
from widgets import Chats
from app import Adw, Gio, GLib, Gtk, WebKit, Window, gi

gi.require_version("GdkX11", "4.0")
from gi.repository import GdkX11


class KeyWindow(Adw.ApplicationWindow):
    bind_commands = Window.bind_commands
    reset_shortcuts = Window.reset_shortcuts
    system_key = Window.system_key

    def __init__(self, app, commands):
        super().__init__(application=app, default_width=520, default_height=360)
        self.modal = self.terminal = False
        self.shortcuts = None
        self.commands = [{"items": [{"key": k, "act": a} for k, a in commands]}]
        self.pressed = []
        self.view = WebKit.WebView(network_session=WebKit.NetworkSession.new_ephemeral())
        self.view.load_html("<!doctype html><input autofocus>", None)
        self.set_content(self.view)
        self.bind_commands(self.commands)
        keys = Gtk.EventControllerKey()
        keys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        keys.connect("key-pressed", self.system_key)
        self.add_controller(keys)
        self.present()

    def open_chat(self, action):
        self.pressed.append(action)


def stable_rows(app, complete):
    window = Adw.ApplicationWindow(application=app, default_width=540, default_height=600)
    chats = Chats(lambda *_: None, lambda *_: None)
    window.set_content(chats)
    window.present()
    data = example("list")
    section = data["sections"][0]
    template = section["rows"][0]
    rows = [dict(template, id=str(i), title=f"Chat {i}", selected=False) for i in range(300)]
    data["sections"] = [dict(section, rows=rows)]
    chats.draw(data)
    def check_rows():
        original = {key: (row, row.get_child()) for key, (_, row) in chats.rows.items()}
        chats.query.grab_focus()
        chats.query.set_text("garden plans")
        # Delayed search echo and an update to just one visible row.
        chats.draw(dict(data, search=dict(data["search"], value="gar"),
                        sections=[dict(section, rows=[dict(rows[0], time="1m ago"), *rows[1:]])]))
        if chats.query.get_text() != "garden plans":
            raise AssertionError("A delayed page echo replaced a focused query")
        changed = [k for k, (_, row) in chats.rows.items() if row.get_child() != original[k][1]]
        if changed != ["0"]:
            raise AssertionError("An unrelated row was redrawn")
        row = original["4"][0]
        if not row.grab_focus() or window.get_focus() != row:
            raise AssertionError("Could not establish row focus before updating the list")
        chats.draw(dict(data, sections=[dict(section, rows=rows[1:])]))
        if window.get_focus() != row:
            raise AssertionError("Retiring an earlier row defocused the fourth survivor")
        if any(r != original[k][0] for k, (_, r) in chats.rows.items()):
            raise AssertionError("Retiring an earlier row replaced a survivor")
        print("300 chats: one update, one deletion, search text, row identity and focus preserved.", flush=True)
        window.close()
        complete()
        return False

    # No window manager runs on this X11 display. Request focus explicitly,
    # then let GTK process FocusIn and complete layout before using the list.
    xid = str(GdkX11.X11Surface.get_xid(window.get_surface()))
    subprocess.run(["xdotool", "windowfocus", "--sync", xid], check=True, timeout=4)
    GLib.timeout_add(450, check_rows)


def main():
    app = Adw.Application(application_id="app.crosstalk.Linux.Keys", flags=Gio.ApplicationFlags.NON_UNIQUE)
    passed = []

    def check(app):
        a = KeyWindow(app, [("mod+shift+y", "approve"), ("mod+1", "chats"), ("mod+shift+j", "deny")])
        b = KeyWindow(app, [("mod+1", "chats"), ("mod+3", "bookmarks")])

        def press(w, key):
            w.present()
            w.view.grab_focus()
            xid = str(GdkX11.X11Surface.get_xid(w.get_surface()))
            subprocess.run(["xdotool", "windowfocus", "--sync", xid, "key", "--clearmodifiers", key],
                           check=True, timeout=4)
            return False

        def finished():
            print("Two windows, real key presses:", a.pressed, b.pressed, flush=True)
            passed.append(a.pressed == ["chats", "chats", "approve", "deny"] and b.pressed == ["chats"]
                          and not any(name.startswith("command") for name in a.list_actions()))
            stable_rows(app, lambda: (passed.append(True), app.quit()))
            return False

        GLib.timeout_add(1200, press, a, "ctrl+1")
        GLib.timeout_add(1650, press, b, "ctrl+1")
        GLib.timeout_add(2100, lambda: b.close())
        GLib.timeout_add(2500, press, a, "ctrl+1")
        GLib.timeout_add(2950, press, a, "ctrl+shift+y")
        GLib.timeout_add(3350, press, a, "ctrl+shift+j")
        GLib.timeout_add(3750, lambda: a.bind_commands(b.commands))
        GLib.timeout_add(4150, press, a, "ctrl+shift+y")
        GLib.timeout_add(4550, press, a, "ctrl+shift+j")
        GLib.timeout_add(5100, finished)
        GLib.timeout_add_seconds(12, app.quit)
    app.connect("activate", check)
    app.run(["keys.py"])
    if not passed or not passed[0]:
        raise AssertionError("Per-window keyboard isolation failed")
    if len(passed) != 2:
        raise AssertionError("The list interaction fixture did not complete")


if __name__ == "__main__":
    main()
