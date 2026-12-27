"""Private search and tray fixtures. No session bus, desktop or profile."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


class Variant:
    def __init__(self, signature, value):
        self.signature, self.value = signature, value

    def unpack(self):
        return self.value


spec = spec_from_file_location("shell_review", Path(__file__).with_name("shell.py"))
module = module_from_spec(spec)
gi = Mock()
gi.Gio.DBusNodeInfo.new_for_xml.return_value.interfaces = [Mock()]
gi.GLib.Variant = Variant
gi.GLib.Error = RuntimeError
with patch.dict(sys.modules, {"gi.repository": gi, "notifications": Mock()}):
    spec.loader.exec_module(module)


class Search(unittest.TestCase):
    def setUp(self):
        self.desktop = Mock()
        self.bus = self.desktop.app.get_dbus_connection.return_value
        self.shell = module.Shell(self.desktop)
        self.shell.update([dict(id="bed", title="Balcony garden", machine="studio", room="herbs"), {}, None])
        module.unlocked.return_value = True
        self.window = self.desktop.open_window.return_value
        self.window.bridge = None
        self.window.modal = self.window.whole = False
        self.window.chats.data = None

    def request(self, method, *args, owner=":1.7", sender=":1.7"):
        reply = Mock()
        self.shell.search(self.bus, sender, "", "", method, Variant("", args), reply)
        reply.return_value.assert_not_called()
        reply.return_dbus_error.assert_not_called()
        call = self.bus.call.call_args.args
        self.assertEqual(call[3], "GetNameOwner")
        self.assertEqual(call[4].unpack(), ("org.gnome.Shell",))
        self.bus.call_finish.side_effect = None if owner else RuntimeError()
        self.bus.call_finish.return_value = Variant("(s)", (owner,))
        call[-1](self.bus, Mock())
        self.assertEqual(self.desktop.app.hold.call_count, self.desktop.app.release.call_count)
        return reply

    def test_search_on_first_bus_request(self):
        result = self.request("GetInitialResultSet", ["BALCONY", "gard"])
        self.assertEqual(result.return_value.call_args.args[0].unpack(), (["bed"],))
        self.request("ActivateResult", "bed", [], 1)
        self.desktop.navigate.assert_called_once_with("#/room/herbs", "studio")

    def test_no_results_or_actions_for_stale_owner_missing_shell_or_lock(self):
        for owner, unlocked in ((":1.8", True), (None, True), (":1.7", False)):
            module.unlocked.return_value = unlocked
            for method, args in (("GetResultMetas", (["bed"],)), ("ActivateResult", ("bed", [], 1)),
                                 ("LaunchSearch", (["herbs"], 1))):
                with self.subTest(owner=owner, unlocked=unlocked, method=method):
                    reply = self.request(method, *args, owner=owner)
                    reply.return_dbus_error.assert_called_once()
                    reply.return_value.assert_not_called()
        self.desktop.open_window.assert_not_called()
        self.desktop.navigate.assert_not_called()

    def test_search_waits_for_ready_and_search_control_once(self):
        self.request("LaunchSearch", ["garden", "plan"], 1)
        w = self.window
        w.bridge = SimpleNamespace(ready=True, legacy=False)
        self.shell.show_pending(w)
        w.chats.query.set_text.assert_not_called()
        w.chats.data = {"search": {"act": "search"}}
        self.shell.show_pending(w)
        self.shell.show_pending(w)
        w.open_chat.assert_called_once_with("focus.search")
        w.chats.query.set_text.assert_called_once_with("garden plan")

    def test_lock_while_starting_discards_query(self):
        self.request("LaunchSearch", ["herbs"], 1)
        w = self.window
        w.bridge = SimpleNamespace(ready=True, legacy=False)
        w.chats.data = {"search": {"act": "search"}}
        module.unlocked.return_value = False
        self.shell.show_pending(w)
        module.unlocked.return_value = True
        self.shell.show_pending(w)
        w.chats.query.set_text.assert_not_called()


class Tray(unittest.TestCase):
    def setUp(self):
        self.desktop = Mock()
        self.shell = module.Shell(self.desktop)
        self.shell.set_tray(True)

    def request(self, method, *args):
        invocation = Mock()
        self.shell.menu(self.shell.bus, ":1.7", "/Menu", "com.canonical.dbusmenu", method,
                        Variant("", args), invocation)
        invocation.return_dbus_error.assert_not_called()
        return invocation.return_value.call_args.args[0]

    def test_menu_path_and_fixed_labels(self):
        prop = self.shell.property(None, "", "", "", "Menu")
        self.assertEqual((prop.signature, prop.unpack()), ("o", "/Menu"))
        layout = self.request("GetLayout", 0, -1, [])
        self.assertEqual(layout.signature, "(u(ia{sv}av))")
        children = layout.unpack()[1][2]
        self.assertEqual([child.unpack()[1]["label"].unpack() for child in children],
                         ["Open Crosstalk", "Desktop Settings…", "About Crosstalk"])
        self.assertEqual(self.request("GetLayout", 0, 0, []).unpack()[1][2], [])
        self.assertEqual(self.request("GetProperty", 2, "label").unpack()[0].unpack(), "Desktop Settings…")

    def test_ignored_data_and_stale_tray_clicks(self):
        self.request("Event", 2, "hovered", "quit", 0)
        self.request("Event", 444, "clicked", "arbitrary-action", 0)
        self.assertEqual(self.request("EventGroup", [(3, "clicked", "quit", 0),
                                                    (45, "clicked", "", 0)]).unpack(), ([45],))
        self.desktop.about.assert_called_once_with()
        self.desktop.open_window.assert_not_called()
        self.request("Event", 2, "clicked", "arbitrary-action", 0)
        self.desktop.portals.preferences.assert_called_once_with(self.desktop.open_window.return_value)
        self.shell.set_tray(False)
        self.request("Event", 1, "clicked", "", 0)
        self.desktop.open_window.assert_called_once_with()
        self.desktop.app.activate_action.assert_not_called()

    def test_introspection_and_wire_types(self):
        from xml.etree import ElementTree
        for xml in (module.SEARCH, module.TRAY, module.TRAY_MENU):
            self.assertIsNotNone(ElementTree.fromstring(xml).find("interface"))
        try:
            from gi.repository import Gio, GLib
        except ImportError:
            return  # Use the actual variant marshaller on Linux.
        with patch.object(module, "GLib", GLib):
            info = Gio.DBusNodeInfo.new_for_xml(module.TRAY_MENU)
            for method, args in [("GetLayout", (0, -1, [])), ("GetGroupProperties", ([], [])),
                                 ("GetProperty", (1, "label")), ("EventGroup", ([],)),
                                 ("AboutToShow", (0,)), ("AboutToShowGroup", ([0],))]:
                signature = "".join(a.signature for a in info.interfaces[0].lookup_method(method).out_args)
                self.assertEqual(self.request(method, *args).get_type_string(), "(" + signature + ")")
