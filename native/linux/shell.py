"""GNOME Shell search and an optional tray icon for other Linux desktops."""
import re

from gi.repository import Gio, GLib

from notifications import unlocked

SEARCH = """
<node><interface name="org.gnome.Shell.SearchProvider2">
 <method name="GetInitialResultSet"><arg type="as" direction="in"/><arg type="as" direction="out"/></method>
 <method name="GetSubsearchResultSet"><arg type="as" direction="in"/><arg type="as" direction="in"/><arg type="as" direction="out"/></method>
 <method name="GetResultMetas"><arg type="as" direction="in"/><arg type="aa{sv}" direction="out"/></method>
 <method name="ActivateResult"><arg type="s" direction="in"/><arg type="as" direction="in"/><arg type="u" direction="in"/></method>
 <method name="LaunchSearch"><arg type="as" direction="in"/><arg type="u" direction="in"/></method>
</interface></node>
"""
TRAY = """
<node><interface name="org.kde.StatusNotifierItem">
 <property name="Category" type="s" access="read"/>
 <property name="Id" type="s" access="read"/>
 <property name="Title" type="s" access="read"/>
 <property name="Status" type="s" access="read"/>
 <property name="IconName" type="s" access="read"/>
 <property name="Menu" type="o" access="read"/>
 <property name="ItemIsMenu" type="b" access="read"/>
 <signal name="NewStatus"><arg type="s"/></signal>
 <method name="Activate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
 <method name="ContextMenu"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
</interface></node>
"""
TRAY_MENU = """
<node><interface name="com.canonical.dbusmenu">
 <property name="Version" type="u" access="read"/>
 <property name="TextDirection" type="s" access="read"/>
 <property name="Status" type="s" access="read"/>
 <property name="IconThemePath" type="as" access="read"/>
 <method name="GetLayout">
  <arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/>
  <arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/>
 </method>
 <method name="GetGroupProperties">
  <arg type="ai" direction="in"/><arg type="as" direction="in"/><arg type="a(ia{sv})" direction="out"/>
 </method>
 <method name="GetProperty"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
 <method name="Event">
  <arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="u" direction="in"/>
 </method>
 <method name="EventGroup"><arg type="a(isvu)" direction="in"/><arg type="ai" direction="out"/></method>
 <method name="AboutToShow"><arg type="i" direction="in"/><arg type="b" direction="out"/></method>
 <method name="AboutToShowGroup"><arg type="ai" direction="in"/><arg type="ai" direction="out"/><arg type="ai" direction="out"/></method>
</interface></node>
"""
TRAY_ITEMS = {1: "Open Crosstalk", 2: "Desktop Settings…", 3: "About Crosstalk"}


class Shell:
    def __init__(self, desktop):
        self.desktop = desktop
        self.entries = {}
        self.tray = False
        self.watcher = None
        self.bus = bus = desktop.app.get_dbus_connection()
        if bus:
            search = Gio.DBusNodeInfo.new_for_xml(SEARCH).interfaces[0]
            bus.register_object("/app/crosstalk/Linux/SearchProvider", search, self.search, None, None)
            tray = Gio.DBusNodeInfo.new_for_xml(TRAY).interfaces[0]
            bus.register_object("/StatusNotifierItem", tray, self.activate, self.property, None)
            menu = Gio.DBusNodeInfo.new_for_xml(TRAY_MENU).interfaces[0]
            bus.register_object("/Menu", menu, self.menu, self.menu_property, None)
            Gio.bus_watch_name_on_connection(bus, "org.kde.StatusNotifierWatcher", Gio.BusNameWatcherFlags.NONE,
                                             self.appeared, lambda *_: setattr(self, "watcher", None))

    def update(self, rows):
        self.entries = {row["id"]: row for row in rows if self.valid(row)}

    @staticmethod
    def valid(row):
        return (isinstance(row, dict) and isinstance(row.get("id"), str) and isinstance(row.get("title"), str)
                and isinstance(row.get("room"), str) and re.fullmatch("[a-zA-Z0-9_-]+", row["room"])
                and isinstance(row.get("machine"), str))

    def appeared(self, bus, name, owner):
        self.watcher = name
        if self.tray:
            self.register()

    def register(self):
        self.bus.call(self.watcher, "/StatusNotifierWatcher", self.watcher, "RegisterStatusNotifierItem",
                      GLib.Variant("(s)", ("/StatusNotifierItem",)), None, Gio.DBusCallFlags.NONE, 5000, None, None)

    def set_tray(self, enabled):
        if self.tray == enabled:
            return
        self.tray = enabled
        if self.watcher:
            if enabled:
                self.register()
            self.bus.emit_signal(None, "/StatusNotifierItem", "org.kde.StatusNotifierItem", "NewStatus",
                                 GLib.Variant("(s)", ("Active" if enabled else "Passive",)))

    def activate(self, bus, sender, path, interface, method, args, invocation):
        if self.tray:
            window = self.desktop.open_window()
            if method == "ContextMenu":
                # Hosts without a DBusMenu renderer get the same choices in
                # the app. Wayland does not support global popup coordinates.
                def show():
                    from widgets import popup
                    if self.tray and window.get_mapped() and not window.get_visible_dialog():
                        items = [{"act": key, "label": title} for key, title in TRAY_ITEMS.items()]
                        popup(window.get_content(), (window.get_width() // 2, 20, 1, 1), [{"items": items}], self.choose)
                    return False
                GLib.idle_add(show)
        invocation.return_value(None)

    def property(self, bus, sender, path, interface, name):
        if name == "Menu":
            return GLib.Variant("o", "/Menu")
        if name == "ItemIsMenu":
            return GLib.Variant("b", False)
        values = {"Category": "Communications", "Id": "crosstalk", "Status": "Active" if self.tray else "Passive",
                  "Title": "Crosstalk", "IconName": "app.crosstalk.Linux"}
        return GLib.Variant("s", values[name])

    def choose(self, key):
        # Never expose page commands, clipboard, notification actions or an
        # app action named by the caller. Only these three fixed windows.
        if not self.tray:
            return
        if key == 1:
            self.desktop.open_window()
        elif key == 2:
            self.desktop.portals.preferences(self.desktop.open_window())
        elif key == 3:
            self.desktop.about()

    def menu_property(self, bus, sender, path, interface, name):
        values = {"Version": ("u", 3), "TextDirection": ("s", "ltr"),
                  "Status": ("s", "normal"), "IconThemePath": ("as", [])}
        return GLib.Variant(*values[name])

    def menu(self, bus, sender, path, interface, method, args, invocation):
        def props(key, names):
            if key == 0:
                values = {"children-display": GLib.Variant("s", "submenu")}
            else:
                values = {"label": GLib.Variant("s", TRAY_ITEMS[key])}
            return {k: v for k, v in values.items() if not names or k in names}

        fields = args.unpack()
        ids = (0, *TRAY_ITEMS)
        if method in ("GetLayout", "GetProperty", "AboutToShow") and fields[0] not in ids:
            invocation.return_dbus_error("com.canonical.dbusmenu.Error.InvalidMenuitem", "Unknown menu item.")
            return
        if method == "GetLayout":
            key, depth, names = fields
            children = []
            if key == 0 and depth != 0:
                children = [GLib.Variant("(ia{sv}av)", (i, props(i, names), [])) for i in TRAY_ITEMS]
            reply = GLib.Variant("(u(ia{sv}av))", (1, (key, props(key, names), children)))
        elif method == "GetGroupProperties":
            keys, names = fields
            reply = GLib.Variant("(a(ia{sv}))", ([(i, props(i, names)) for i in keys or ids if i in ids],))
        elif method == "GetProperty":
            key, name = fields
            value = props(key, []).get(name)
            if value is None:
                invocation.return_dbus_error("com.canonical.dbusmenu.Error.InvalidProperty", "Unknown menu property.")
                return
            reply = GLib.Variant("(v)", (value,))
        elif method in ("Event", "EventGroup"):
            events = [fields] if method == "Event" else fields[0]
            errors = []
            for key, event, _, _ in events:
                if key not in ids:
                    errors.append(key)
                elif event == "clicked":
                    self.choose(key)
            reply = GLib.Variant("(ai)", (errors,)) if method == "EventGroup" else None
        elif method == "AboutToShow":
            reply = GLib.Variant("(b)", (False,))
        else:  # AboutToShowGroup. The layout is static.
            reply = GLib.Variant("(aiai)", ([], [i for i in fields[0] if i not in ids]))
        invocation.return_value(reply)

    def search(self, bus, sender, path, interface, method, args, invocation):
        # The first request can itself launch this service. Resolve the owner
        # for each request instead of racing the initial name-watch callback
        # or trusting a cached owner after Shell has been replaced.
        def verified(connection, result):
            try:
                try:
                    owner = connection.call_finish(result).unpack()[0]
                except GLib.Error:
                    owner = None
                if not owner or owner != sender or not unlocked():
                    invocation.return_dbus_error("org.freedesktop.DBus.Error.AccessDenied", "Search is unavailable.")
                    return
                self.answer(method, args, invocation)
            finally:
                self.desktop.app.release()

        self.desktop.app.hold()
        bus.call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "GetNameOwner",
                 GLib.Variant("(s)", ("org.gnome.Shell",)), GLib.VariantType.new("(s)"),
                 Gio.DBusCallFlags.NONE, 1500, None, verified)

    def answer(self, method, args, invocation):
        args = args.unpack()
        if method in ("GetInitialResultSet", "GetSubsearchResultSet"):
            words = [word.casefold() for word in args[-1]]
            hits = [identifier for identifier, row in self.entries.items()
                    if words and all(word in row["title"].casefold() for word in words)]
            invocation.return_value(GLib.Variant("(as)", (hits[:10],)))
        elif method == "GetResultMetas":
            result = [{"id": GLib.Variant("s", key), "name": GLib.Variant("s", self.entries[key]["title"])}
                      for key in args[0] if key in self.entries]
            invocation.return_value(GLib.Variant("(aa{sv})", (result,)))
        else:
            if method == "ActivateResult" and (row := self.entries.get(args[0])):
                self.desktop.navigate("#/room/" + row["room"], row["machine"])
            elif method == "LaunchSearch":
                window = self.desktop.open_window()
                window.shell_search = " ".join(args[0])[:1000]
                self.show_pending(window)
            invocation.return_value(None)

    def show_pending(self, window):
        """Deliver once the query field has its action and can receive input."""
        text = getattr(window, "shell_search", None)
        bridge = window.bridge
        if text is None or not bridge or window.modal or not (bridge.ready or bridge.legacy):
            return
        if not (window.whole or bridge.legacy or window.chats.data):
            return
        window.shell_search = None
        if not unlocked():
            return
        if window.whole or bridge.legacy:
            from files import message
            message(window, "Search chats", "Use the search field in the chat list with this view.")
            return
        window.open_chat("focus.search")
        window.chats.query.set_text(text)
