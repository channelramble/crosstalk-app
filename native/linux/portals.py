"""Optional desktop facilities. Only ask for background or shortcut access after opt-in."""
import secrets

from gi.repository import Adw, Gio, GLib

from files import message
from notifications import BUS, OBJECT

GLOBAL = "org.freedesktop.portal.GlobalShortcuts"
BACKGROUND = "org.freedesktop.portal.Background"


class Portals:
    def __init__(self, desktop):
        self.desktop = desktop
        self.bus = desktop.app.get_dbus_connection()
        self.session = None
        self.held = False
        self.started = False
        self.supports_keys = False
        self.generation = 0
        if self.bus:
            def checked(bus, result):
                try:
                    self.supports_keys = bool(bus.call_finish(result).unpack()[0])
                except GLib.Error:
                    self.supports_keys = False
            self.bus.call(BUS, OBJECT, "org.freedesktop.DBus.Properties", "Get",
                          GLib.Variant("(ss)", (GLOBAL, "version")), GLib.VariantType.new("(v)"),
                          Gio.DBusCallFlags.NONE, 3000, None, checked)
            self.bus.signal_subscribe(BUS, GLOBAL, "Activated", OBJECT, None, Gio.DBusSignalFlags.NONE, self.activated)

    def request(self, interface, method, signature, args, options, done):
        if not self.bus:
            done({})
            return
        token = "ct" + secrets.token_hex(10)
        options["handle_token"] = GLib.Variant("s", token)
        path = OBJECT + "/request/" + self.bus.get_unique_name()[1:].replace(".", "_") + "/" + token
        generation = self.generation
        sub = None

        def finish(result):
            nonlocal sub
            if sub is not None:
                self.bus.signal_unsubscribe(sub)
                sub = None
                if self.generation == generation:
                    done(result)

        def reply(bus, sender, path, iface, signal, params):
            code, values = params.unpack()
            finish(values if code == 0 else {})

        def requested(bus, result):
            try:
                bus.call_finish(result)
            except GLib.Error:
                finish({})

        sub = self.bus.signal_subscribe(BUS, "org.freedesktop.portal.Request", "Response", path, None,
                                        Gio.DBusSignalFlags.NONE, reply)
        self.bus.call(BUS, OBJECT, interface, method, GLib.Variant(signature, (*args, options)),
                      GLib.VariantType.new("(o)"), Gio.DBusCallFlags.NONE, 15000, None, requested)

    def restore(self):
        if self.started:
            return
        self.started = True
        state = self.desktop.profile.state
        self.desktop.shell.set_tray(bool(state.get("tray")))
        if state.get("background") or state.get("autostart"):
            self.background(True, bool(state.get("autostart")), lambda _: None)
        if state.get("shortcut"):
            self.bind(True, lambda _: None)

    def reset(self):
        self.generation += 1
        self.started = False
        self.stop_shortcut()
        self.desktop.shell.set_tray(False)
        if self.desktop.profile.state.get("autostart"):
            self.background(False, False, lambda _: None)
            self.generation += 1
        self.hold(False)

    def hold(self, enabled):
        if self.held != enabled:
            self.held = enabled
            if enabled:
                self.desktop.app.hold()
            else:
                self.desktop.app.release()

    def background(self, enabled, autostart, done):
        def accepted(reply):
            if not self.started:
                return
            if "background" in reply:
                self.hold((enabled or autostart) and reply["background"])
                self.desktop.profile.remember(background=self.held, autostart=bool(reply.get("autostart")))
                self.desktop.refresh_settings()
            else:
                self.hold(previous)
            done(self.held == (enabled or autostart) and reply.get("autostart") == autostart)

        previous = self.held
        if enabled or autostart:
            # Keep a headless launch alive until the request has completed.
            self.hold(True)
        self.request(BACKGROUND, "RequestBackground", "(sa{sv})", ("",), {
            "commandline": GLib.Variant("as", ["crosstalk-desktop", "--background"]),
            "reason": GLib.Variant("s", "Receive Crosstalk notifications after the last window closes."),
            "autostart": GLib.Variant("b", autostart),
        }, accepted)

    def activated(self, bus, sender, path, interface, signal, values):
        session, action, *_ = values.unpack()
        if session == self.session and action == "open":
            self.desktop.open_window()

    def stop_shortcut(self):
        if self.session:
            self.bus.call(BUS, self.session, "org.freedesktop.portal.Session", "Close", None, None,
                          Gio.DBusCallFlags.NONE, 3000, None, None)
            self.session = None

    def bind(self, enabled, done):
        self.stop_shortcut()
        if not enabled:
            self.desktop.profile.remember(shortcut=False)
            done(True)
            return

        def bound(reply):
            ok = any(key == "open" for key, _ in reply.get("shortcuts", []))
            if not ok:
                self.stop_shortcut()
            self.desktop.profile.remember(shortcut=ok)
            done(ok)

        def created(reply):
            self.session = reply.get("session_handle")
            if not self.session:
                bound({})
                return
            shortcuts = [("open", {"description": GLib.Variant("s", "Show Crosstalk")})]
            self.request(GLOBAL, "BindShortcuts", "(oa(sa{sv})sa{sv})",
                         (self.session, shortcuts, ""), {}, bound)
        self.request(GLOBAL, "CreateSession", "(a{sv})", (), {
            "session_handle_token": GLib.Variant("s", "ct" + secrets.token_hex(10)),
        }, created)

    def preferences(self, window):
        dialog = Adw.PreferencesDialog(title="Desktop integration")
        page = Adw.PreferencesPage()
        group = Adw.PreferencesGroup(title="Desktop", description="To find chats from GNOME, turn on Crosstalk in Settings → Search.")
        page.add(group)
        dialog.add(page)
        rows = {}

        def update():
            for key, (row, handler) in rows.items():
                with row.handler_block(handler):
                    row.set_active(bool(self.desktop.profile.state.get(key)))
                row.set_sensitive(True)

        def finished(ok):
            update()
            if not ok:
                message(window, "Couldn’t change this setting",
                        "Check the permissions for Crosstalk in your desktop settings.")

        def changed(row, prop, key):
            for widget, _ in rows.values():
                widget.set_sensitive(False)
            if key == "tray":
                self.desktop.profile.remember(tray=row.get_active())
                self.desktop.shell.set_tray(row.get_active())
                finished(True)
            elif key == "shortcut":
                self.bind(row.get_active(), finished)
            else:
                start = rows["autostart"][0].get_active()
                keep = rows["background"][0].get_active()
                self.background(keep or (key == "autostart" and start), start and (keep or key == "autostart"), finished)

        for name, title in (("background", "Receive notifications with all windows closed"),
                            ("autostart", "Start when I sign in"), ("shortcut", "Global keyboard shortcut"),
                            ("tray", "Show an icon in the system tray")):
            if name == "tray" and not self.desktop.shell.watcher:
                continue
            if name == "shortcut" and not self.supports_keys:
                continue
            row = Adw.SwitchRow(title=title)
            rows[name] = row, row.connect("notify::active", changed, name)
            group.add(row)
        update()
        dialog.present(window)
