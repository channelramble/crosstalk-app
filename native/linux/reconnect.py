"""A cold page can fail to load. A warm conversation remains usable offline."""
from gi.repository import Adw, Gio, GLib, Gtk
from widgets import box, button
from files import question
from protocol import computer_name, peer_label


class Connection:
    def __init__(self, window):
        self.window = window
        self.waiting = self.retry_timer = None
        self.delay = 2
        self.active = ""
        self.room = None
        self.stack = Gtk.Stack()
        self.stack.add_named(window.view, "workspace")
        self.page = Adw.StatusPage(icon_name="network-offline-symbolic")
        self.stack.add_named(self.page, "offline")
        self.banner = Adw.Banner(button_label="Try again")
        self.banner.connect("button-clicked", lambda *_: self.retry())
        window.right.add_top_bar(self.banner)
        window.right.set_content(self.stack)
        self.monitor = Gio.NetworkMonitor.get_default()
        self.network = self.monitor.connect("network-changed", lambda _, up: self.wake() if up else None)
        self.foreground = window.connect("notify::is-active", lambda *_: self.wake() if window.is_active() else None)

    def wake(self):
        if self.offline() or self.banner.get_revealed():
            self.retry()

    def stop(self):
        self.timers_off()
        self.monitor.disconnect(self.network)
        self.window.disconnect(self.foreground)

    def timers_off(self):
        for timer in (self.waiting, self.retry_timer):
            if timer:
                GLib.source_remove(timer)
        self.waiting = self.retry_timer = None

    def offline(self):
        return self.stack.get_visible_child_name() == "offline"

    def opening(self):
        if self.offline():
            return
        window = self.window
        self.timers_off()
        page = Adw.StatusPage(title="Opening Crosstalk…", description="Connecting to " + self.name(),
                              icon_name="network-server-symbolic")
        old = self.stack.get_child_by_name("opening")
        if old:
            self.stack.remove(old)
        self.stack.add_named(page, "opening")
        self.stack.set_visible_child_name("opening")
        window.chats.offline(window.profile.state.get("names", []))
        window.split.set_show_content(True)
        self.waiting = GLib.timeout_add(8000, self.lost)

    def name(self):
        home = self.window.bridge.home
        return GLib.markup_escape_text(self.window.profile.state.get("computer") or computer_name(home))

    def connected(self):
        self.timers_off()
        self.delay = 2
        self.banner.set_revealed(False)
        if self.stack.get_visible_child_name() == "workspace":
            return
        window = self.window
        self.stack.set_visible_child_name("workspace")
        window.chats.enable(True)
        window.leading.set_sensitive(True)
        window.trailing.set_sensitive(True)
        if window.chats.data:
            window.chats.draw(window.chats.data)
        window.send_state()

    def update(self, event):
        if not self.window.saved:
            return
        if not any(m["key"] == event["machine"] for m in self.window.saved["machines"]):
            return
        # Session names identify the local client. Only the connection
        # frame identifies the remote machine, even for an inactive peer.
        base = event["machine"] or self.window.bridge.home
        name = peer_label(event["name"])
        known = self.window.profile.state.get("peer_names")
        names = dict(known) if isinstance(known, dict) else {}
        if name:
            names[base] = name[:96]
            self.window.profile.remember(peer_names=names)
        name = names.get(base) or computer_name(base)
        if not event["machine"]:
            self.window.profile.remember(computer=name)
        if not event["active"]:
            return
        if self.active != event["machine"]:
            self.connected()
        self.active = event["machine"]
        self.room = event.get("room")
        if event["state"] == "open":
            self.connected()
        elif not self.waiting and not self.banner.get_revealed():
            def show():
                self.waiting = None
                self.banner.set_title("Reconnecting to " + GLib.markup_escape_text(name[:96]) + "…")
                self.banner.set_revealed(True)
                return False
            self.waiting = GLib.timeout_add(2000, show)

    def lost(self, reason=None):
        self.timers_off()
        window = self.window
        if not window.saved or self != window.connection:
            return False
        self.banner.set_revealed(False)
        self.page.set_title("Can’t reach " + self.name())
        self.page.set_description(reason or "The computer may be asleep or away. Crosstalk will keep trying.")
        actions = box(True, 8)
        actions.set_halign(Gtk.Align.CENTER)
        retry = button("Try again", self.retry)
        retry.add_css_class("suggested-action")
        actions.append(retry)
        for machine in window.saved["machines"]:
            if not machine["home"]:
                names = window.profile.state.get("peer_names", {})
                peer = names.get(machine["url"]) if isinstance(names, dict) else None
                actions.append(button("Open " + (peer or computer_name(machine["url"])),
                                      lambda m=machine: window.open_other(m)))
        actions.append(button("Pair again", window.repair))
        actions.append(button("Forget this computer", self.forget))
        self.page.set_child(actions)
        self.stack.set_visible_child_name("offline")
        window.split.set_show_content(True)
        window.chats.offline(window.profile.state.get("names", []))
        window.leading.set_sensitive(False)
        window.trailing.set_sensitive(False)
        window.send_state()
        self.schedule()
        return False

    def forget(self):
        window = self.window
        def confirm(key):
            if key == "forget" and window.connection is self:
                window.draw({"t": "session", "machines": []})
        dialog = question(window, "Sign this device out?",
                          "This clears all sign-ins, drafts and settings in this app. Chats stay on their machines. Pair again to come back.",
                          [("forget", "Forget this computer")], confirm)
        dialog.set_response_appearance("forget", Adw.ResponseAppearance.DESTRUCTIVE)

    def schedule(self):
        def automatic():
            self.retry_timer = None
            self.retry(automatic=True)
            return False
        self.retry_timer = GLib.timeout_add_seconds(self.delay, automatic)
        self.delay = min(60, self.delay * 2)

    def retry(self, automatic=False):
        window = self.window
        if not window.saved or self != window.connection:
            return
        if self.offline():
            self.timers_off()
            if not automatic or not window.view.is_loading() or self.delay >= 16:
                if window.view.is_loading():
                    window.view.stop_loading()
                window.view.load_uri(window.bridge.home + "/")
            self.schedule()
        elif self.banner.get_revealed():
            window.send({"t": "act", "act": "connection.retry"})
