"""GNOME application actions, secondary windows and confirmed link handling."""
from pathlib import Path
from time import monotonic
from urllib.parse import urlsplit
import re
import secrets

from gi.repository import Adw, Gio, GLib, Gtk

from files import message, question
from links import link
from notifications import Notifications
from portals import Portals
from selfupdate import SelfUpdate, able
from shell import Shell
from protocol import shortcut


class Desktop:
    def __init__(self, app, create):
        self.app = app
        self.create = create
        self.quitting = False
        self.activation = None
        self.shortcut_window = None
        self.profile = None
        self.shell = Shell(self)
        self.portals = Portals(self)
        app.notices = Notifications(app, self.navigate)
        self.own = None
        if able():
            from app import VERSION
            self.own = SelfUpdate(self, VERSION)
            app.connect("shutdown", lambda *_: self.own.ended())
            self.own.launched()
        self.actions = [
            ("new-window", "New Window", "<Control><Shift>n", lambda: self.open_window(True)),
            ("share-clipboard", "Share Clipboard…", "", self.paste),
            ("unsent", "Unsent Drafts…", "", self.unsent),
            ("shortcuts", "Keyboard Shortcuts", "<Control>question", self.shortcuts),
            ("preferences", "Desktop integration", "", lambda: self.portals.preferences(self.open_window())),
            ("about", "About Crosstalk", "", self.about),
            ("quit", "Quit", "<Control>q", self.quit),
        ]
        for name, label, key, callback in self.actions:
            action = Gio.SimpleAction.new(name, None)
            action.connect("activate", lambda *_, fn=callback: fn())
            app.add_action(action)
            if key:
                app.set_accels_for_action("app." + name, [key])

    def quit(self, restart=False):
        if self.quitting:
            return
        self.quitting = True
        self.app.restart = restart
        # It comes back the way it was: with a window, or only in the background.
        self.app.again = [] if self.app.get_windows() else ["--background"]
        self.app.hold()
        self.removed = self.app.connect("window-removed", lambda *_: GLib.idle_add(self.next_window))
        # A Restart response can arrive before its own dialog leaves the stack.
        GLib.idle_add(self.next_window)

    def next_window(self):
        if not self.quitting:
            return False
        windows = self.app.get_windows()
        if windows:
            window = windows[0]
            # Adwaita intercepts close-request when a dialog is visible. In
            # that case only the dialog closes and no window-removed follows.
            dialog = window.get_visible_dialog() if hasattr(window, "get_visible_dialog") else None
            if dialog:
                if getattr(window, "closing_view", None) or not dialog.get_can_close():
                    self.cancel_quit()
                    return False
                dialog.connect("closed", lambda *_: GLib.idle_add(self.next_window))
                if not dialog.close():
                    self.cancel_quit()
                return False
            window.close()
        else:
            self.quitting = False
            self.app.disconnect(self.removed)
            self.app.release()
            self.app.quit()
        return False

    def cancel_quit(self):
        if self.quitting:
            self.quitting = self.app.restart = False
            self.app.disconnect(self.removed)
            self.app.release()
            if self.own:
                self.own.kept_open()

    def tell_update(self, words):
        for window in self.app.get_windows():
            if getattr(window, "bridge", None) and window.bridge.ready:
                window.send(words)

    def out_of_use(self, seconds):
        """Whether anyone would notice if the app closed for a moment, as far as its windows know. The page is asked too."""
        windows = self.app.get_windows()
        if self.quitting or self.activation or len(windows) > 1:
            return False
        return all(isinstance(window, self.create) and not window.is_active() and not window.get_visible_dialog()
                   and not window.files.running and not window.restoring and monotonic() - window.left > seconds
                   for window in windows)

    def busy(self, answer):
        """The page knows what closing it would take away: files on their way, a dialog, dictation, a terminal."""
        window = next((w for w in self.app.get_windows() if getattr(w, "bridge", None) and w.view and w.bridge.ready), None)
        if not window:
            answer(False)
            return
        waiting = True

        def said(busy):
            nonlocal waiting
            if waiting:
                waiting = False
                answer(busy)
            return False

        def finished(view, result):
            try:
                said(view.evaluate_javascript_finish(result).to_boolean())
            except GLib.Error:
                said(True)
        window.view.evaluate_javascript("window.crosstalkNativeBusy?.() === true", -1, None, None, None, finished)
        GLib.timeout_add_seconds(5, said, True)

    def cancel_activation(self):
        if self.activation:
            GLib.source_remove(self.activation)
            self.activation = None
            self.app.release()

    def activate(self, new):
        # Some desktops emit Activate before a portal action. A decision
        # should not raise the app over the window the person is using.
        self.cancel_activation()
        # GLib timeouts alone do not keep a windowless GApplication alive.
        self.app.hold()
        def present():
            self.activation = None
            try:
                self.open_window(new)
            finally:
                self.app.release()
            return False
        self.activation = GLib.timeout_add(180, present)

    def background(self):
        from app import worker
        from workspace import Profile
        from bridge import SecretService, SessionStore
        self.profile = Profile()
        if self.profile.pending.exists():
            return
        self.shell.update(self.profile.state.get("search", []))
        self.app.hold()
        def loaded(value, error):
            try:
                if value and not self.app.get_windows():
                    self.app.notices.sync(value["machines"])
                    self.portals.restore()
                elif error:
                    self.app.notices.alert("Unlock your keyring", "Open Crosstalk to restore notifications.")
            finally:
                self.app.release()
        worker(SessionStore(SecretService()).load, loaded)

    def settings_rows(self):
        background = self.profile.state.get("background")
        return [
            {"label": "Desktop notifications", "act": "desktop", "about": "notifications",
             "hint": "Also when all windows are closed" if background else "While a window is open"},
            {"label": "Keyboard shortcuts", "act": "shortcuts"},
        ]

    def refresh_settings(self):
        rows = self.settings_rows()
        for window in self.app.get_windows():
            if not getattr(window, "bridge", None) or not window.view:
                continue
            window.bridge.host["app"]["settings"] = rows
            window.install_script()
            if window.bridge.ready:
                window.send({"t": "settings", "items": rows})

    def post_failed(self):
        for window in self.app.get_windows():
            if getattr(window, "bridge", None):
                flags = window.bridge.host["can"]
                if "notes" in flags:
                    flags.remove("notes")
                    window.install_script()
                message(window, "Notifications are off", "Check your desktop notification settings, then reopen Crosstalk.")
                break

    def about(self):
        from app import VERSION
        dialog = Adw.AboutDialog(application_name="Crosstalk", application_icon="app.crosstalk.Linux",
                                 developer_name="Crosstalk", version=VERSION)
        dialog.present(self.open_window())

    def open_window(self, new=False):
        self.cancel_activation()
        window = self.app.get_active_window()
        if not window or (new and getattr(window, "saved", None)):
            window = self.create(self.app)
        window.present()
        return window

    def navigate(self, route, key):
        self.open_window().navigate(route, key)

    def opened(self, app, files, count, hint):
        window = self.open_window()
        for file in files:
            if file.is_native():
                window.share_file(Path(file.get_path()))
                continue
            try:
                action, first, second = link(file.get_uri())
            except ValueError:
                message(window, "Can’t open this link", "Check the pairing link or chat address and try again.")
                continue
            if action == "go":
                window.navigate(first, second)
            else:
                window.request_pairing(first, second)

    def paste(self):
        window = self.open_window()
        if not window.bridge or not window.bridge.ready:
            message(window, "Connect to a machine first", "Then choose Share Clipboard again.")
            return

        def received(clipboard, result):
            try:
                text = clipboard.read_text_finish(result)
            except GLib.Error:
                text = None
            if not text or len(text) > 100000:
                message(window, "Can’t share this clipboard", "Copy up to 100,000 characters of text.")
                return
            question(window, "Add to a draft?", text[:200], [("add", "Add to draft")],
                     lambda selected: window.compose(text) if selected == "add" else None)
        window.get_clipboard().read_text_async(None, received)

    def prompt_reply(self, note, send):
        field = Gtk.Entry(placeholder_text="Reply", activates_default=True)
        field.update_property([Gtk.AccessibleProperty.LABEL], ["Reply"])
        dialog = question(self.open_window(), "Reply to " + note["title"], note["body"][:320],
                          [("send", "Send")], lambda choice: send(field.get_text())
                          if choice == "send" and field.get_text().strip() else None)
        dialog.set_extra_child(field)
        dialog.set_default_response("send")
        dialog.set_response_appearance("send", Adw.ResponseAppearance.SUGGESTED)
        field.grab_focus()

    def retry_reply(self, text, room, machine):
        window = self.open_window()
        stream = self.app.notices.streams.get(machine)
        if not stream or not window.session_store:
            return
        record = dict(text=text, room=room, origin=stream.machine["url"], id=secrets.token_hex(16))

        def saved(copies, error):
            live = self.app.notices.streams.get(machine)
            if not live or live.machine != stream.machine:
                return
            if not error and record not in copies:
                return
            target = self.open_window()
            if target.saved and not any(m["url"] == record["origin"] and m["key"] == machine for m in target.saved["machines"]):
                return
            target.compose(text, destination=(room, machine), recovery=record)
            if error:
                dialog = question(target, "Couldn’t save a copy", "Copy your reply before closing the app.", [], lambda _: None)
                dialog.set_extra_child(Gtk.Label(label=text, selectable=True, wrap=True))
            else:
                message(target, "Couldn’t send the reply", "Check the chat’s draft. A copy is in Unsent Drafts.")
        self.reply_task(lambda: window.session_store.replies(add=record, expected=stream.machine), saved)

    def keep_draft(self, window, text, attachments, room, key):
        # Save the exact uploaded references, never a local path. A retry
        # must not upload again or allocate a new insertion id.
        if not window.saved:
            return
        machine = next((m for m in window.saved["machines"] if m["key"] == key), None)
        if not machine:
            return
        record = dict(id=secrets.token_hex(16), origin=machine["url"], room=room,
                      text=text, attachments=attachments)
        def saved(copies, error):
            if not window.saved or machine not in window.saved["machines"]:
                return
            if error or record not in copies:
                message(window, "Couldn’t keep this draft", "Unlock the keyring and share it again.")
                return
            window.compose(text, attachments, (room, key), recovery=record)
        self.reply_task(lambda: window.session_store.replies(add=record, expected=machine), saved)

    def retire_draft(self, key):
        for peer in self.app.get_windows():
            if key in getattr(peer, "recoveries", {}):
                peer.retire_draft(key)

    def reply_task(self, operation, finished):
        from app import worker
        self.app.hold()
        def done(value, error):
            try:
                finished(value, error)
            finally:
                self.app.release()
        worker(operation, done)

    def unsent(self):
        window = self.open_window()
        if not window.saved:
            message(window, "Connect to a computer first", "Then open Unsent Drafts again.")
            return
        session = window.saved
        def show(copies, error):
            if window.saved is not session:
                return
            if error or not copies:
                message(window, "Couldn’t read the drafts" if error else "No unsent drafts",
                        "Unlock the keyring and try again." if error else "Unconfirmed shares and failed replies appear here.")
                return
            def page(index):
                record = copies[index]
                original = next((m for m in session["machines"] if m["url"] == record["origin"]), None)
                if not original or window.saved is not session:
                    return
                def selected(choice):
                    if window.saved is not session:
                        return
                    if choice == "open" and record["room"]:
                        window.navigate("#/room/" + record["room"], original["key"])
                    if choice == "retry":
                        # Another window may have confirmed or removed it
                        # while this dialog was open.
                        def retry(current, problem):
                            if window.saved is not session:
                                return
                            if problem:
                                message(window, "Couldn’t read the draft", "Unlock the keyring and try again.")
                            elif record in current:
                                if window.bridge and window.bridge.legacy:
                                    message(window, "Copy the text or attach the file in the chat",
                                            "This computer runs an older version that can’t accept drafts.")
                                    return
                                window.compose(record["text"], record.get("attachments", []),
                                               (record["room"], original["key"]), recovery=record)
                        self.reply_task(window.session_store.replies, retry)
                    if choice == "next":
                        page((index + 1) % len(copies))
                    if choice == "remove":
                        # A second window can still be waiting for its page
                        # to load. Retire the insertion before keyring I/O.
                        self.retire_draft(record["id"])
                        def removed(_, problem):
                            if problem and window.saved is session:
                                message(window, "Couldn’t remove the copy", "Unlock the keyring and try again.")
                        self.reply_task(lambda: window.session_store.replies(remove=record["id"]), removed)
                options = [("retry", "Add again"), ("remove", "Remove copy")]
                if record["room"]:
                    options.insert(0, ("open", "Open chat"))
                if len(copies) > 1:
                    options.insert(0, ("next", "Next"))
                dialog = question(window, f"Unsent draft {index + 1} of {len(copies)}",
                                  "Check the chat first. Only add the draft again if it’s missing.", options, selected)
                contents = "\n".join(filter(None, [record["text"], *(a["name"] for a in record.get("attachments", []))]))
                dialog.set_extra_child(Gtk.ScrolledWindow(child=Gtk.Label(label=contents, selectable=True,
                                       wrap=True), max_content_height=240, propagate_natural_height=True))
            page(0)
        self.reply_task(window.session_store.replies, show)

    def shortcuts(self):
        window = self.open_window()
        groups = [("Crosstalk", [(label, key) for _, label, key, _ in self.actions] + [("Main menu", "F10"), ("Close Window", "<Control>w")])]
        for group in getattr(window, "commands", []):
            groups.append((group["label"], [(i["label"], shortcut(i.get("key"))) for i in group["items"]
                                             if not i.get("off")]))
        if hasattr(Gtk.ShortcutsWindow, "add_section"):
            dialog = Gtk.ShortcutsWindow(transient_for=window, modal=True, destroy_with_parent=True)
            section = Gtk.ShortcutsSection(section_name="crosstalk", title="Crosstalk")
            for title, entries in groups:
                if any(key for _, key in entries):
                    group = Gtk.ShortcutsGroup(title=title)
                    for label, key in entries:
                        if key:
                            group.add_shortcut(Gtk.ShortcutsShortcut(title=label, accelerator=key))
                    section.add_group(group)
            dialog.add_section(section)
            self.shortcut_window = dialog
            dialog.connect("close-request", lambda *_: setattr(self, "shortcut_window", None))
            dialog.present()
            return
        # GTK 4.12 has no public API for adding shortcut sections at runtime.
        dialog = Adw.PreferencesDialog(title="Keyboard Shortcuts")
        page = Adw.PreferencesPage()
        dialog.add(page)
        for title, entries in groups:
            group = Adw.PreferencesGroup(title=GLib.markup_escape_text(title))
            for label, key in entries:
                if key:
                    row = Adw.ActionRow(title=GLib.markup_escape_text(label))
                    row.add_suffix(Gtk.ShortcutLabel(accelerator=key))
                    group.add(row)
            if any(key for _, key in entries):
                page.add(group)
        dialog.present(window)

    def update(self, sender, session):
        self.shell.update([])
        if not session["machines"]:
            self.portals.reset()
        for window in self.app.get_windows():
            if window != sender and (getattr(window, "saved", None) or getattr(window, "restoring", False)):
                if not session["machines"]:
                    window.dispose_workspace()
                    window.destroy()
                elif window.restoring:
                    window.restoring = False
                    window.restored(session, None)
                elif not window.bridge or not any(m["home"] and m["url"] == window.bridge.home for m in session["machines"]):
                    window.reconnect_home(session)
                else:
                    window.set_session(session, reload=True)


def selected_room(window):
    if not window.view:
        return None
    room = window.connection.room
    if isinstance(room, str) and re.fullmatch("[A-Za-z0-9_-]+", room):
        return room, window.connection.active
    if window.whole:
        fragment = urlsplit(window.view.get_uri() or "").fragment
        route = re.fullmatch(r"/room/([A-Za-z0-9_-]+)(?:/home)?", fragment)
        return (route[1], window.connection.active) if route else None
    if not window.chats.data:
        return None
    for row in (row for section in window.chats.data["sections"] for row in section["rows"]):
        if row.get("selected"):
            room, machine = row.get("room"), row.get("machine", "")
            if isinstance(room, str) and re.fullmatch("[A-Za-z0-9_-]+", room) and isinstance(machine, str):
                return room, machine
    return None
