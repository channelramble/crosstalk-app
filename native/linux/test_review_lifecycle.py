"""Late callbacks use synthetic windows and streams, with no GTK loop or external services."""
import importlib.util
import io
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from transfers import download
from bridge import Bridge, SessionStore
from test_protocol import Memory


def isolated(module):
    spec = importlib.util.spec_from_file_location("review_" + module, Path(__file__).with_name(module + ".py"))
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


widgets = Mock()
widgets.Adw.ApplicationWindow = object
with patch.dict(sys.modules, {name: Mock() for name in (
        "gi", "gi.repository", "notifications", "portals", "shell", "workspace", "reconnect", "updates"
)} | {"widgets": widgets}):
    sys.modules["files"] = files = isolated("files")
    sys.modules["desktop"] = desktop = isolated("desktop")
    app = isolated("app")

HOME = "https://studio.invalid"
URL = HOME + "/api/rooms/garden/uploads/calendar.txt"


class Lifecycle(unittest.TestCase):
    def setUp(self):
        self.w = Mock(bridge=SimpleNamespace(home=HOME, ready=True), document=object())
        self.w.view.get_uri.return_value = HOME + "/"

    def test_home_ended_keeps_sessions_replies_and_profile_until_user_signout(self):
        from test_protocol import example
        import json
        w = self.w
        w.desktop = None
        w.saved = example("session")
        peer = dict(key=HOME, url=HOME, name="Garden shed", home=False, token="fixture")
        w.saved["machines"].append(peer)
        w.session_store = store = SessionStore(Memory())
        store.save(w.saved)
        copy = dict(id="one", origin=w.saved["machines"][0]["url"], text="Basil")
        store.replies(add=copy)
        w.drafts, w.recoveries, w.pending, w.to_share = [copy], {}, [], []
        w.bridge = bridge = Bridge(w.saved, "1", {})
        bridge.ready = True
        w.detach.side_effect = lambda **kw: app.Window.detach(w, **kw)
        w.persist.side_effect = lambda data: app.Window.persist(w, data)
        w.writes = []
        def frame(name):
            return bridge.receive(bridge.home, bridge._prefix + json.dumps(example(name)))
        for bad in [False, None, ""]:
            self.assertIsNone(bridge.receive(bridge.home, bridge._prefix + json.dumps(dict(example("signed-out"), ended=bad))))
        app.Window.draw(w, frame("signed-out-by-home"))
        w.pair_screen.assert_called_once_with(example("signed-out-by-home")["ended"])
        w.notices.sync.assert_not_called()
        w.clear_profile.assert_not_called()
        self.assertEqual(w.drafts, [copy])
        self.assertEqual(store.load(), w.saved)
        self.assertEqual(store.replies(), [copy])
        new = example("session")
        new["machines"][0]["token"] = "new"
        value = app.replace_home(w.saved, new)
        store.save(value, repairing=w.saved)
        self.assertEqual(store.load()["machines"], [new["machines"][0], peer])
        self.assertEqual(store.replies(), [copy])
        with patch.object(app, "worker", lambda job, done: done(job(), None)):
            app.Window.draw(w, frame("signed-out"))
        self.assertIsNone(store.load())
        self.assertEqual(store.replies(), [])
        w.clear_profile.assert_called_once()

    def test_pairing_retries_only_save_and_accepts_browser_route(self):
        from test_protocol import example
        w = self.w
        w.saved, w.desktop = None, None
        w.get_content.return_value = app.Adw.ToolbarView.return_value
        address, code, connect = Mock(), Mock(), Mock()
        address.get_text.return_value = "https://hub.invalid/#/settings/devices"
        code.get_text.return_value = "ABCD-EFGH"
        self.assertEqual(app.pairing(address.get_text(), code.get_text()), ("https://hub.invalid", "ABCD-EFGH"))
        with patch.object(app.Gtk, "ListBox"), patch.object(app.Adw, "EntryRow", side_effect=[address,code]), \
                patch.object(app, "worker", lambda job, done: done(job(), None)), \
                patch.object(app, "button", return_value=connect) as button, \
                patch.object(app, "pair", return_value=example("session")) as pair:
            app.Window.pair_screen(w)
            submit = button.call_args.args[1]
            submit()
            w.persist.call_args.kwargs["paired"]("Try again")
            code.set_text.assert_not_called()
            submit()
            w.persist.call_args.kwargs["paired"](None)
            pair.assert_called_once_with("https://hub.invalid", "ABCD-EFGH")
            self.assertEqual(w.persist.call_count, 2)
            code.set_text.assert_called_once_with("")

    def test_pair_errors_and_first_launch_without_store(self):
        w = self.w
        w.profile.state = {}
        w.pending_pair = None
        app.Window.restored(w, None, "No password store")
        w.pair_screen.assert_called_once_with()
        for status in (421, 429, 401):
            reply = Mock(code=status)
            reply.read.return_value = b'{"error":"From the computer"}'
            notice = app.response_error(reply)
            self.assertEqual(notice, "From the computer")
            self.assertEqual(isinstance(notice, app.RejectedCode), status == 401)
        reply = Mock(code=421)
        reply.read.return_value = b"This address isn't one Crosstalk knows for this machine.\n"
        self.assertEqual(app.response_error(reply), "This address isn't one Crosstalk knows for this machine.")
        for status in (502, 503):
            reply = Mock(code=status)
            reply.read.return_value = b"<html></html>"
            self.assertIn("isn’t running", app.response_error(reply))

    def test_update_survives_window_and_is_swept_on_next_start(self):
        with tempfile.TemporaryDirectory() as root, patch.object(files.GLib, "get_user_cache_dir", return_value=root):
            staged = files.stage_update() / "Crosstalk.flatpak"
            staged.write_bytes(b"archive")
            unrelated = staged.parent.parent / "release-other"
            unrelated.mkdir()
            window = files.Files(self.w)
            window.close()
            self.assertEqual(staged.read_bytes(), b"archive")
            files.sweep_updates()
            self.assertFalse(staged.exists())
            self.assertTrue(unrelated.is_dir())

    def test_drop_uses_active_room_even_when_search_hides_selection(self):
        w = self.w
        w.modal = w.whole = False
        w.chats.data = {"sections": []}
        w.connection = SimpleNamespace(active=HOME, room="herbs")
        self.assertEqual(desktop.selected_room(w), ("herbs", HOME))
        dropped = Mock()
        item = Mock()
        item.get_path.return_value = "/garden.txt"
        dropped.get_files.return_value = [item]
        self.assertTrue(app.Window.drop_folders(w, None, dropped, 0, 0))
        w.share_file.assert_called_once_with(Path("/garden.txt"), dropped=True)
        w.connection.room = None
        with patch.object(app, "message") as notify:
            self.assertFalse(app.Window.drop_folders(w, None, dropped, 0, 0))
            self.assertEqual(notify.call_args.args[1], "Open a chat first")

    def test_quit_closes_picture_dialog_before_asking_webkit_and_can_be_cancelled(self):
        controller = desktop.Desktop.__new__(desktop.Desktop)
        controller.app, controller.quitting, controller.own = Mock(), False, None
        w, picture = self.w, Mock()
        w.closing_view = None
        controller.app.get_windows.return_value = [w]
        w.get_visible_dialog.return_value = picture
        with patch.object(desktop.GLib, "idle_add", side_effect=lambda callback: callback()):
            controller.quit(restart=True)
            picture.close.assert_called_once()
            w.close.assert_not_called()
            w.get_visible_dialog.return_value = None
            picture.connect.call_args.args[1]()
            w.close.assert_called_once()
            controller.cancel_quit()
            controller.app.release.assert_called_once()
            self.assertFalse(controller.app.restart)
            w.get_visible_dialog.return_value = picture
            picture.get_can_close.return_value = False
            controller.quit()
            self.assertFalse(controller.quitting)
            self.assertEqual(controller.app.release.call_count, 2)
            controller.app.quit.assert_not_called()

    def test_close_timeout_cannot_override_person_or_close_next_view(self):
        w = self.w
        w.closing_view = w.close_timer = None
        w.close_allowed = False
        w.get_default_size.return_value = 1100, 800
        w.wait_for_page.side_effect = lambda: app.Window.wait_for_page(w)
        w.cancel_close_timer.side_effect = lambda: app.Window.cancel_close_timer(w)
        w.page_closed.side_effect = lambda v: app.Window.page_closed(w, v)
        with patch.object(app, "GLib") as glib, patch.object(app, "question") as prompt:
            self.assertTrue(app.Window.closing(w))
            self.assertTrue(app.Window.closing(w))
            w.view.try_close.assert_called_once()
            prompt_data = Mock()
            prompt_data.get_dialog_type.return_value = app.WebKit.ScriptDialogType.BEFORE_UNLOAD_CONFIRM
            self.assertTrue(app.Window.before_close(w, w.view, prompt_data))
            glib.source_remove.assert_called_once()
            self.assertIsNone(w.close_timer)
            prompt.call_args.args[-1]("cancel")
            prompt_data.copy.return_value.confirm_set_confirmed.assert_called_once_with(False)
            w.desktop.cancel_quit.assert_called_once()
            self.assertIsNone(w.closing_view)
            self.assertTrue(app.Window.closing(w))
            app.Window.page_closed(w, Mock())
            glib.idle_add.assert_not_called()
            ms, timer = glib.timeout_add.call_args.args
            self.assertEqual(ms, 4000)
            timer()
            glib.idle_add.assert_called_once_with(w.close)
            self.assertFalse(app.Window.closing(w))
            w.dispose_workspace.assert_called_once()

    def test_broken_status_line_finishes_pairing(self):
        from http.client import BadStatusLine
        callback = Mock()
        with patch.object(app, "Thread", side_effect=lambda target, **_: SimpleNamespace(start=target)), \
                patch.object(app, "GLib", Error=RuntimeError) as glib:
            app.worker(Mock(side_effect=BadStatusLine("bad response")), callback)
            glib.idle_add.assert_called_once_with(callback, None, app.CHECK_ADDRESS)

    def test_two_windows_never_share_commands_or_export_decisions(self):
        def window():
            w = Mock(shortcuts=None, modal=False)
            w.get_visible_dialog.return_value = None
            w.reset_shortcuts = lambda: app.Window.reset_shortcuts(w)
            return w

        def bind(w, *items):
            app.Window.bind_commands(w, [{"items": [{"act": a, "key": k} for a, k in items]}])
            return dict(call.args[0] for call in w.shortcuts.add_shortcut.call_args_list)

        with patch.object(app, "Gtk") as gtk:
            gtk.ShortcutController.new.side_effect = lambda: Mock()
            gtk.ShortcutTrigger.parse_string.side_effect = lambda key: key
            gtk.CallbackAction.new.side_effect = lambda fn: fn
            gtk.Shortcut.new.side_effect = lambda key, fn: (key, fn)
            a, b = window(), window()
            first = bind(a, ("approve", "mod+shift+y"), ("chats", "mod+1"))
            second = bind(b, ("chats", "mod+1"))
            self.assertIsNot(a.shortcuts, b.shortcuts)
            self.assertTrue(first["<Control>1"]())
            a.open_chat.assert_called_once_with("chats")
            self.assertTrue(second["<Control>1"]())
            b.reset_shortcuts()
            self.assertFalse(second["<Control>1"]())
            self.assertTrue(first["<Control>1"]())
            a.modal = True
            self.assertFalse(first["<Control><Shift>y"]())
            a.modal = False
            bind(a, ("chats", "mod+1"))
            self.assertFalse(first["<Control><Shift>y"]())
            self.assertEqual([c.args[0] for c in a.open_chat.call_args_list], ["chats", "chats"])
            for w in (a, b):
                w.add_action.assert_not_called()
                w.get_application.assert_not_called()

    def test_terminal_and_browser_keys(self):
        w = self.w
        w.modal, w.terminal, w.commands = False, True, []
        w.get_visible_dialog.return_value = None
        with patch.object(app, "Gtk") as gtk, patch.object(app, "Gdk") as gdk:
            gtk.accelerator_get_default_mod_mask.return_value = 7
            mods = gdk.ModifierType
            mods.CONTROL_MASK, mods.SHIFT_MASK, mods.ALT_MASK = 1, 2, 4
            key = lambda keyval, state=0: app.Window.system_key(w, None, keyval, 0, state)
            for value, state in [(gdk.KEY_F10, 0), (gdk.KEY_w, 1), (gdk.KEY_R, 3), (gdk.KEY_F5, 0)]:
                self.assertFalse(key(value, state))
            w.close.assert_not_called()
            w.terminal = False
            for value, state in [(gdk.KEY_R, 3), (gdk.KEY_F5, 1), (gdk.KEY_plus, 3),
                                 (gdk.KEY_KP_Add, 1), (gdk.KEY_Left, 4), (gdk.KEY_p, 1)]:
                self.assertTrue(key(value, state))
            w.commands = [{"items": [{"key": "mod+shift+r"}]}]
            self.assertFalse(key(gdk.KEY_R, 3))
            self.assertTrue(key(gdk.KEY_w, 1))
            w.close.assert_called_once_with()

    def test_sweep_only_orphaned_marked_archives(self):
        with tempfile.TemporaryDirectory() as root, patch.object(files.GLib, "get_user_cache_dir", return_value=root):
            unrelated = Path(root) / "crosstalk-folder-unrelated"
            unrelated.mkdir()
            orphan = files.folder_cache() / "folder-old"
            orphan.mkdir()
            (orphan / ".in-use").touch()
            with files.StagingFolder() as current:
                files.sweep_folders()
                self.assertFalse(orphan.exists())
                self.assertTrue(unrelated.is_dir())
                self.assertTrue(Path(current).is_dir())

    def test_first_launch_is_held_until_present_or_cancellation(self):
        d = desktop.Desktop.__new__(desktop.Desktop)
        d.app, d.activation, d.open_window = Mock(), None, Mock()
        with patch.object(desktop.GLib, "timeout_add", return_value=19) as timeout:
            d.activate(True)
            d.app.hold.assert_called_once()
            d.app.release.assert_not_called()
            timeout.call_args.args[1]()
            d.open_window.assert_called_once_with(True)
            d.app.release.assert_called_once()
            d.activate(False)
            d.cancel_activation()
            self.assertEqual(d.app.release.call_count, 2)
            self.assertEqual(d.app.hold.call_count, 2)

    def test_removing_an_unsent_reply_retires_only_that_queued_insertion(self):
        controller = Mock()
        w = self.w
        controller.open_window.return_value = w
        w.saved = {"machines": [{"url": HOME, "key": ""}]}
        reply = dict(id="cancel", room="basil", origin=HOME, text="Water thyme")
        w.session_store.replies.return_value = [reply]
        controller.reply_task.side_effect = lambda operation, done: done(operation(), None)
        other = Mock(saved=w.saved, pending=[], desktop=None, recoveries={"cancel": HOME, "keep": HOME},
                     drafts=[{"machine": "", "id": "cancel"}, {"machine": "", "id": "keep"}, {"machine": ""}])
        controller.app.get_windows.return_value = [w, other]
        controller.retire_draft.side_effect = lambda key: desktop.Desktop.retire_draft(controller, key)
        other.retire_draft.side_effect = lambda key: app.Window.retire_draft(other, key)
        w.drafts, w.recoveries = [], {}
        with patch.object(desktop, "question") as question:
            desktop.Desktop.unsent(controller)
            question.call_args.args[-1]("remove")
        app.Window.draw(other, {"t": "ready"})
        self.assertEqual([call.args[0].get("id") for call in other.send.call_args_list], ["keep", None])
        self.assertEqual(other.recoveries, {"keep": HOME})
        w.session_store.replies.assert_called_with(remove="cancel")

    def test_missing_receipt_keeps_upload_and_retries_the_same_draft_after_restart(self):
        memory = Memory()
        store = SessionStore(memory)
        machine = dict(key="", url=HOME, name="Studio", home=True, token="fixture")
        store.save(dict(t="session", machines=[machine]))
        controller = desktop.Desktop.__new__(desktop.Desktop)
        controller.app = Mock()
        controller.reply_task = lambda operation, done: done(operation(), None)
        def window():
            w = Mock(saved=store.load(), bridge=SimpleNamespace(ready=True, legacy=False),
                     session_store=SessionStore(memory), desktop=controller, drafts=[], recoveries={})
            w.compose.side_effect = lambda *a, **kw: app.Window.compose(w, *a, **kw)
            w.retire_draft.side_effect = lambda key: app.Window.retire_draft(w, key)
            controller.open_window = lambda: w
            controller.app.get_windows.return_value = [w]
            return w
        first = window()
        attachment = dict(name="garden.zip", url="/api/rooms/garden/uploads/garden.zip", folder=True)
        first.compose("Plant thyme", [attachment], ("garden", ""))
        draft = first.send.call_args.args[0]
        self.assertEqual(draft["attachments"], [attachment])
        self.assertEqual(store.replies()[0]["id"], draft["id"])
        self.assertNotIn("unsent", store.load())
        again = window()
        with patch.object(desktop, "question") as question:
            controller.unsent()
            retry = question.call_args.args[-1]
            retry("retry")
            again.send.assert_called_once_with(draft)
            app.Window.draw(again, dict(t="composed", ok=False, id=draft["id"]))
            self.assertEqual(len(store.replies()), 1)
            app.Window.draw(again, dict(t="composed", ok=True, id=draft["id"]))
            self.assertEqual(store.replies(), [])
            retry("retry")
            again.send.assert_called_once_with(draft)

        again.compose("From the clipboard", destination=(None, ""))
        clipboard = again.send.call_args.args[0]
        self.assertIsNone(clipboard["room"])
        self.assertEqual(clipboard["id"], store.replies()[0]["id"])

    def test_explicit_offline_repair_keeps_copies_despite_rotating_token(self):
        w = self.w
        old = dict(key="", url=HOME, name="Studio", home=True, token="fixture")
        w.saved = dict(t="session", machines=[old])
        w.desktop, w.writes = None, []
        w.session_store = SessionStore(Memory())
        w.session_store.save(w.saved)
        copy = dict(id="one", origin=HOME, text="Water the thyme")
        w.session_store.replies(add=copy)
        w.persist.side_effect = lambda *a, **kw: app.Window.persist(w, *a, **kw)
        response = dict(t="session", machines=[dict(old, token="updated")])
        with patch.object(app, "worker", lambda job, done: done(job(), None)), patch.object(app, "pair", return_value=response):
            app.Window.pair_machine(w, HOME, "abcd-efgh", repair=True)
        self.assertEqual(w.session_store.load(), response)
        self.assertEqual(w.session_store.replies(), [copy])
        w.reconnect_home.assert_called_once_with(response)

    def test_repair_same_address_discards_old_shares_and_late_writes(self):
        store = SessionStore(Memory())
        old = dict(key="", url=HOME, name="Studio", home=True, token="fixture")
        store.save(dict(t="session", machines=[old]))
        draft = dict(id="one", origin=HOME, room="garden", text="Plant thyme", attachments=[])
        self.assertEqual(store.replies(add=draft, expected=old), [draft])
        self.assertEqual(store.replies(add=draft, expected=old), [draft])
        store.save(dict(t="session", machines=[dict(old, token="replacement")]))
        self.assertEqual(store.replies(add=draft, expected=old), [])
        self.assertEqual(store.replies(), [])

    def test_background_permission_refreshes_only_paired_pages(self):
        d = desktop.Desktop.__new__(desktop.Desktop)
        d.profile = SimpleNamespace(state={})
        d.app = Mock()
        opened = Mock(bridge=SimpleNamespace(host={"app": {}}, ready=True))
        opening = Mock(bridge=SimpleNamespace(host={"app": {}}, ready=False))
        d.app.get_windows.return_value = [opened, opening, Mock(bridge=None)]
        before = d.settings_rows()
        d.profile.state["background"] = True
        d.refresh_settings()
        update = opened.send.call_args.args[0]
        self.assertEqual(update["t"], "settings")
        self.assertEqual(update["items"][0]["about"], "notifications")
        self.assertNotEqual(update["items"][0]["hint"], before[0]["hint"])
        self.assertEqual(opening.bridge.host["app"]["settings"], update["items"])
        opening.send.assert_not_called()

    def test_reply_id_reuse_after_reload(self):
        for kind in ["menu", "alert"]:
            with self.subTest(kind=kind):
                self.w.send.reset_mock()
                data = {"t": kind, "id": "1", "at": dict(x=0, y=0, w=1, h=1)}
                with patch.object(app, "popup") as popup, patch.object(app, "alert") as alert:
                    app.Window.draw(self.w, data)
                    previous = popup.call_args.args[3] if kind == "menu" else alert.call_args.args[2]
                    app.Window.loaded(self.w, self.w.view, app.WebKit.LoadEvent.STARTED)
                    self.w.bridge.ready = True
                    app.Window.draw(self.w, data)
                    current = popup.call_args.args[3] if kind == "menu" else alert.call_args.args[2]
                    previous("old")
                    current("new")
                    current("again")
                    self.w.send.assert_called_once_with({"t": "reply", "id": "1", "value": "new"})

    def test_picker_result_does_not_follow_a_reload(self):
        request = Mock()
        request.get_mime_types.return_value = []
        request.get_mime_types_filter.return_value = None
        request.get_select_multiple.return_value = False
        with patch.object(files.Gtk, "FileDialog") as constructor:
            files.choose_files(self.w, self.w.view, request)
            dialog = constructor.return_value
            chosen = dialog.open.call_args.args[-1]
            self.w.document = object()
            chosen(dialog, None)
            request.select_files.assert_not_called()
            request.cancel.assert_called_once()

    def test_other_window_loading_while_profile_is_forgotten(self):
        sender = Mock()
        other = Mock(saved=None, restoring=True)
        desktop_controller = Mock()
        desktop_controller.app.get_windows.return_value = [sender, other]
        desktop.Desktop.update(desktop_controller, sender, {"machines": []})
        other.dispose_workspace.assert_called_once()
        other.destroy.assert_called_once()
        sender.destroy.assert_not_called()

    def test_other_window_loading_when_session_changes(self):
        sender = Mock()
        other = Mock(saved=None, restoring=True)
        desktop_controller = Mock()
        desktop_controller.app.get_windows.return_value = [sender, other]
        current = {"machines": [{"url": HOME}]}
        desktop.Desktop.update(desktop_controller, sender, current)
        other.restored.assert_called_once_with(current, None)
        self.assertFalse(other.restoring)
        app.Window.restore_loaded(other, {"machines": []}, None)
        other.restored.assert_called_once_with(current, None)

    def test_old_document_cannot_restore_the_removed_machine(self):
        saved = {"t": "session", "machines": [{"url": HOME, "key": "", "name": "Studio", "home": True, "token": "example"}]}
        bridge = Bridge(saved, "1", {})
        old = bridge._prefix + '{"t":"ready","web":"1.0"}'
        self.assertIsNotNone(bridge.receive(HOME + "/", old))
        bridge.retire_document()
        self.assertIsNone(bridge.receive(HOME + "/", old))
        self.assertFalse(bridge.ready)

    def test_cancel_before_start_and_during_read(self):
        cancelled = True
        class Source(io.BytesIO):
            length = 0
            def read(self, count):
                nonlocal cancelled
                cancelled = True
                return super().read(count)
        with tempfile.TemporaryDirectory() as directory, patch("transfers.authorized") as open_file:
            path = Path(directory) / "calendar.txt"
            with self.assertRaises(InterruptedError):
                download({"url": HOME}, URL, path, lambda: cancelled)
            open_file.assert_not_called()
            self.assertFalse(path.exists())
            for body in [b"calendar", b""]:
                cancelled = False
                open_file.return_value = Source(body)
                with self.subTest(body=body), self.assertRaises(InterruptedError):
                    download({"url": HOME}, URL, path, lambda: cancelled)
                self.assertEqual(path.read_bytes(), b"")
                path.unlink()


class Offline(unittest.TestCase):
    def test_platform_appearance_survives_a_light_console_theme(self):
        colors = app.Adw.ColorScheme
        with patch.dict(sys.modules, {"app": app, "gi.repository": Mock()}):
            previews = isolated("previews")
        style = Mock()
        style.get_color_scheme.return_value = colors.FORCE_LIGHT
        style.get_dark.return_value = False
        window = SimpleNamespace(style=style, scheme=colors.FORCE_LIGHT,
                                 platform_scheme=colors.FORCE_DARK, page_appearance=("web", "light"))
        previews.PreviewWindow.apply_scheme(window)
        style.set_color_scheme.assert_not_called()
        window.scheme = colors.DEFAULT
        previews.PreviewWindow.apply_scheme(window)
        style.set_color_scheme.assert_called_once_with(colors.FORCE_DARK)
        window.page_appearance = ("platform", "dark")
        self.assertFalse(previews.PreviewWindow.matches(window, "chat", "dark"))
        style.get_dark.return_value = True
        self.assertTrue(previews.PreviewWindow.matches(window, "chat", "dark"))
        window.page_appearance = ("platform", "light")
        self.assertFalse(previews.PreviewWindow.matches(window, "chat", "dark"))

    def test_active_reconnection_keeps_page(self):
        with patch.dict(sys.modules, {"gi.repository": Mock(), "widgets": widgets, "files": files}):
            network = isolated("reconnect")
        network.GLib.markup_escape_text.side_effect = str
        w = Mock(saved={"machines": [{"key": "", "home": True}, {"key": "other", "home": False, "url": "https://other.invalid"}]})
        c = w.connection = network.Connection(w)
        c.stack.get_visible_child_name.return_value = "workspace"
        c.banner.get_revealed.return_value = False
        c.update(dict(active=False, machine="other", state="closed", name="Other"))
        network.GLib.timeout_add.assert_not_called()
        c.update(dict(active=True, machine="", state="closed", name="Studio"))
        delay, show = network.GLib.timeout_add.call_args.args
        self.assertEqual(delay, 2000)
        show()
        c.banner.set_revealed.assert_called_with(True)
        c.stack.set_visible_child_name.assert_not_called()
        w.chats.offline.assert_not_called()
        c.update(dict(active=True, machine="", state="open", name="Studio"))
        c.banner.set_revealed.assert_called_with(False)
        w.view.load_uri.assert_not_called()
        c.opening()
        self.assertEqual(network.GLib.timeout_add.call_args.args[0], 8000)
        c.lost()
        c.stack.set_visible_child_name.assert_called_with("offline")
        for _ in range(8):
            c.schedule()
        self.assertEqual(c.delay, 60)
        w.header.set_sensitive.assert_not_called()

    def test_local_pairing_and_room_routes(self):
        from protocol import pairing, computer_name, ROUTE
        self.assertEqual(pairing("studio.local:7420", "ABCD-EFGH")[0], "http://studio.local:7420")
        self.assertEqual(computer_name("http://192.168.1.6"), "your computer")
        self.assertTrue(ROUTE.fullmatch("#/room/garden/home"))
        self.assertFalse(ROUTE.fullmatch("#/room/garden/../../settings"))
