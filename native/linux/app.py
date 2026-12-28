#!/usr/bin/env python3
"""Crosstalk for GNOME. Only the live workspace is drawn in WebKit."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
from threading import Thread
from time import monotonic
from urllib.error import HTTPError

import gi

gi.require_version("WebKit", "6.0")
from widgets import Adw, Gdk, Gio, GLib, Gtk, Chats, Heading, alert, box, button, clear, item_button, keyboard_header, menu_button, popup
from gi.repository import WebKit

from bridge import Bridge, SecretService, SessionStore
from desktop import Desktop, selected_room
from files import Files, StagingFolder, Transfer, sweep_folders, sweep_updates, choose_files, message, permission, question
from links import LOCAL, local_hub
from transfers import upload, pack_folder
from updates import KIND, valid_tag
from reconnect import Connection
from workspace import Profile, sandbox_available
from protocol import HEX, ROUTE, computer_name, decode, external, hub_error, on_hub, pair, pairing, replace_home, shortcut

ROOT = Path(__file__).resolve().parent
VERSION = (ROOT.parent / "VERSION").read_text().strip()


PAIR_HELP = ("On your computer, open Crosstalk in the browser: Settings → This device → Paired devices → "
             "Pair a new device. Or run crosstalk-hub pair in a terminal there.")
CHECK_ADDRESS = "Check the address and connection, then try again."


class RejectedCode(str):
    """Only an explicit rejection should clear the entered code."""


def response_error(reply):
    reason = hub_error(reply)
    if reply.code == 401:
        return RejectedCode(reason or "The code has expired or is incorrect. Make a new one and try again.")
    return reason or CHECK_ADDRESS


def worker(task, callback):
    """Pairing and keyring access may need a network connection or a user prompt."""
    def run():
        try:
            result, error = task(), None
        except HTTPError as error_reply:
            result, error = None, response_error(error_reply)
        except (GLib.Error, RuntimeError) as problem:
            missing = isinstance(problem, GLib.Error) and any(
                problem.matches(Gio.DBusError.quark(), kind) for kind in
                (Gio.DBusError.SERVICE_UNKNOWN, Gio.DBusError.NAME_HAS_NO_OWNER))
            result = None
            error = ("Crosstalk needs a password store to keep your sign-in. Install GNOME Keyring, then try again."
                     if missing else "Unlock your keyring and try again.")
        except Exception:
            # Includes malformed HTTP status lines and incomplete replies.
            result, error = None, CHECK_ADDRESS
        GLib.idle_add(callback, result, error)
    Thread(target=run, daemon=True).start()


class Window(Adw.ApplicationWindow):
    def __init__(self, app, store=None, profile_root=None):
        super().__init__(application=app, title="Crosstalk", default_width=1190, default_height=820)
        self.set_size_request(360, 440)
        self.desktop = getattr(app, "desktop", None)
        self.test = store is not None
        self.to_share = []
        self.drafts = []
        self.recoveries = {}
        self.pending_pair = None
        self.document = object()
        self.restoring = False
        self.closing_view = self.close_timer = None
        self.close_allowed = False
        self.connect("close-request", self.closing)
        keys = Gtk.EventControllerKey()
        keys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        keys.connect("key-pressed", self.system_key)
        self.add_controller(keys)
        self.bridge = self.saved = self.view = None
        self.files = Files(self)
        self.notices = getattr(app, "notices", None)
        self.pending = []
        self.connection = None
        self.session_store = None
        self.modal = self.terminal = False
        self.small = self.whole = False
        cutoff = Adw.Breakpoint.new(Adw.BreakpointCondition.parse("max-width: 720sp"))
        cutoff.connect("apply", lambda *_: self.resize_workspace(True))
        cutoff.connect("unapply", lambda *_: self.resize_workspace(False))
        self.add_breakpoint(cutoff)
        self.shortcuts = None
        self.style = Adw.StyleManager.get_default()
        self.theme_observers = [self.style.connect("notify::" + prop, self.send_look)
                                for prop in ("dark", "high-contrast")]
        self.gtk_observers = [Gtk.Settings.get_default().connect("notify::" + prop, self.send_look)
                              for prop in ("gtk-enable-animations", "gtk-xft-dpi")]
        # When this window last came to the front or left it.
        self.left = monotonic()
        self.connect("notify::is-active", lambda *_: setattr(self, "left", monotonic()))
        self.connect("notify::is-active", self.send_state)
        self.connect("notify::default-width", self.send_state)
        self.skin = f"crosstalk-{id(self)}"
        self.add_css_class(self.skin)
        self.scheme = Adw.ColorScheme.DEFAULT
        self.connect("notify::is-active", self.apply_scheme)
        self.theme = Gtk.CssProvider()
        display = self.get_display()
        Gtk.StyleContext.add_provider_for_display(display, self.theme, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION + 1)
        self.base_style = Gtk.CssProvider()
        self.base_style.load_from_path(str(ROOT / "style.css"))
        Gtk.StyleContext.add_provider_for_display(display, self.base_style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        self.profile = None
        if not sandbox_available():
            page = Adw.StatusPage(title="Crosstalk can’t start the secure browser",
                                  description="Open Crosstalk from the application menu. If it still won’t open, reinstall the app to restore its permissions.",
                                  icon_name="security-high-symbolic")
            page.set_child(button("Close", self.close))
            self.status_page(page)
            return
        self.session_store = store or SessionStore(SecretService())
        self.status_page(Adw.StatusPage(title="Opening Crosstalk…", icon_name="user-available-symbolic"))
        if store and profile_root is None:
            raise ValueError("A test window requires a private profile directory.")
        self.profile = (self.desktop and self.desktop.profile) or Profile(profile_root)
        if self.desktop:
            self.desktop.profile = self.profile
            state = self.profile.state
            width, height = state.get("width"), state.get("height")
            if type(width) is int and type(height) is int and 360 <= width <= 8192 and 440 <= height <= 8192:
                self.set_default_size(width, height)
            if state.get("maximized"):
                self.maximize()
            route = state.get("route")
            if isinstance(route, str) and ROUTE.fullmatch(route):
                self.pending.append((route, state.get("machine", "")))
        if self.profile.pending.exists():
            self.clear_profile()
        else:
            self.restoring = True
            worker(self.session_store.load, self.restore_loaded)

    def status_page(self, page):
        toolbar = Adw.ToolbarView()
        toolbar.add_top_bar(keyboard_header())
        toolbar.set_content(page)
        self.set_content(toolbar)

    def system_key(self, _, key, code, state):
        if not self.view or self.terminal or self.modal or self.get_visible_dialog():
            return False
        mods = state & Gtk.accelerator_get_default_mod_mask()
        if not mods and key == Gdk.KEY_F10:
            holder = self.compact_menu if self.compact_menu.get_mapped() else self.chats.primary
            if menu := holder.get_first_child():
                menu.popup()
                return True
        # WebKit navigation, printing and full-page find have no place in
        # the conversation. Bound app commands take precedence.
        if (not mods and key in (Gdk.KEY_F5, Gdk.KEY_F11)) or (
                mods == Gdk.ModifierType.ALT_MASK and key in (Gdk.KEY_Left, Gdk.KEY_Right)):
            return True
        if mods == (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.SHIFT_MASK):
            # On many keyboards the plus key also needs Shift.
            token = {Gdk.KEY_plus: ("mod++", "mod+shift++"), Gdk.KEY_R: ("mod+shift+r",),
                     Gdk.KEY_F5: (), Gdk.KEY_P: ("mod+shift+p",)}.get(key)
            if token is not None:
                return not any(i.get("key") in token and not i.get("off")
                               for g in self.commands for i in g["items"])
        if mods == Gdk.ModifierType.CONTROL_MASK:
            if key == Gdk.KEY_F5:
                return True
            if key == Gdk.KEY_w:
                self.close()
                return True
            token = {Gdk.KEY_p: "p", Gdk.KEY_f: "f", Gdk.KEY_r: "r", Gdk.KEY_0: "0",
                     Gdk.KEY_plus: "+", Gdk.KEY_minus: "-", Gdk.KEY_equal: "=", Gdk.KEY_KP_Add: "+",
                     Gdk.KEY_KP_Subtract: "-", Gdk.KEY_KP_0: "0"}.get(key)
            if token:
                return not any(i.get("key") == "mod+" + token and not i.get("off")
                               for g in self.commands for i in g["items"])
        return False

    def restore_loaded(self, saved, error):
        # Another window can change or forget the profile while Secret Service is busy.
        if self.restoring:
            self.restoring = False
            self.restored(saved, error)

    def cancel_close_timer(self):
        if self.close_timer:
            GLib.source_remove(self.close_timer)
            self.close_timer = None

    def page_closed(self, view):
        if view == self.view and view == self.closing_view:
            self.cancel_close_timer()
            self.close_allowed = True
            GLib.idle_add(self.close)

    def wait_for_page(self):
        def expired():
            self.close_timer = None
            self.page_closed(view)
            return False
        view = self.closing_view
        self.close_timer = GLib.timeout_add(4000, expired)

    def before_close(self, view, dialog):
        if (view != self.closing_view or view != self.view or
                dialog.get_dialog_type() != WebKit.ScriptDialogType.BEFORE_UNLOAD_CONFIRM):
            return False
        # The page responded. Never apply the hung-page timeout to the person.
        self.cancel_close_timer()
        held = dialog.copy()
        def answered(key):
            leave = key == "discard" and view == self.closing_view
            if leave:
                self.wait_for_page()
            else:
                self.closing_view = None
                if self.desktop:
                    self.desktop.cancel_quit()
            held.confirm_set_confirmed(leave)
            held.close()
        prompt = question(self, "Discard unsaved changes?", "Choose Cancel to keep editing.",
                          [("discard", "Discard and close")], answered)
        prompt.set_response_appearance("discard", Adw.ResponseAppearance.DESTRUCTIVE)
        return True

    def closing(self, *_):
        if self.view and not self.close_allowed:
            if not self.closing_view:
                self.closing_view = self.view
                self.wait_for_page()
                self.view.try_close()
            return True
        if self.profile and self.saved:
            width, height = self.get_default_size()
            self.profile.remember(width=width, height=height, maximized=self.is_maximized())
        self.dispose_workspace()
        return False

    def dispose_workspace(self):
        for observer in self.theme_observers:
            self.style.disconnect(observer)
        self.theme_observers.clear()
        for observer in self.gtk_observers:
            Gtk.Settings.get_default().disconnect(observer)
        self.gtk_observers.clear()
        Gtk.StyleContext.remove_provider_for_display(self.get_display(), self.theme)
        Gtk.StyleContext.remove_provider_for_display(self.get_display(), self.base_style)
        self.detach()

    def detach(self, keep=False):
        self.cancel_close_timer()
        self.closing_view = None
        self.restoring = False
        self.document = object()
        self.files.close()
        if self.connection:
            self.connection.stop()
            self.connection = None
        self.shell_search = None
        if not keep:
            self.drafts.clear()
            self.recoveries.clear()
            self.pending.clear()
            self.to_share.clear()
        old_view = self.view
        self.bridge = self.view = None
        if not keep:
            self.saved = None
        if old_view:
            old_view.stop_loading()
            old_view.get_user_content_manager().remove_all_scripts()
            old_view.get_user_content_manager().unregister_script_message_handler("crosstalk", None)
            old_view.terminate_web_process()
        self.reset_shortcuts()

    def clear_profile(self):
        self.detach()
        if self.notices:
            self.notices.sync([])
        page = Adw.StatusPage(title="Clearing this device…", icon_name="edit-clear-all-symbolic")
        self.status_page(page)

        def cleared(ok):
            if ok:
                self.pair_screen()
                return
            page.set_title("Couldn’t clear the saved page")
            page.set_description("Check your free space and try again before pairing.")
            page.set_child(button("Try again", self.clear_profile))

        sweep_folders()
        self.profile.clear(cleared)

    def restored(self, saved, error):
        if not self.get_application():
            return
        if saved:
            self.profile.remember(paired=True)
            self.connect_hub(saved)
        elif self.profile.state.get("paired"):
            page = Adw.StatusPage(title="Unlock your keyring", description="Unlock the saved sign-in and try again.",
                                  icon_name="changes-prevent-symbolic")
            def reload_signin():
                if self.restoring:
                    return
                self.restoring = True
                worker(self.session_store.load, self.restore_loaded)
            actions = box(True, 8)
            actions.set_halign(Gtk.Align.CENTER)
            actions.append(button("Try again", reload_signin))
            # A locked keyring is not a missing secret. Only offer a reset
            # after a successful lookup that found no sign-in.
            if not error:
                def reset():
                    def verify(choice):
                        if choice != "forget" or self.saved or self.restoring:
                            return
                        self.restoring = True
                        def checked(value, problem):
                            if not self.restoring:
                                return
                            if value or problem:
                                self.restore_loaded(value, problem)
                            else:
                                self.restoring = False
                                if self.desktop:
                                    self.desktop.update(self, {"machines": []})
                                self.clear_profile()
                        worker(self.session_store.load, checked)
                    dialog = question(self, "Clear this device and pair again?",
                                      "The saved sign-in is missing. This clears drafts and settings in this app. Chats stay on their machines.",
                                      [("forget", "Clear and pair again")], verify)
                    dialog.set_response_appearance("forget", Adw.ResponseAppearance.DESTRUCTIVE)
                actions.append(button("Clear and pair again…", reset))
            page.set_child(actions)
            self.status_page(page)
            return
        else:
            self.pair_screen()
        if self.pending_pair:
            target, self.pending_pair = self.pending_pair, None
            self.request_pairing(*target)

    def pair_screen(self, message=None):
        previous = self.saved
        self.bridge = self.view = None
        self.reset_shortcuts()
        self.theme.load_from_data(b"")
        self.scheme = Adw.ColorScheme.DEFAULT
        self.apply_scheme()
        toolbar = Adw.ToolbarView()
        toolbar.add_top_bar(keyboard_header())
        content = box(True, 14)
        content.add_css_class("pairing")
        content.set_valign(Gtk.Align.CENTER)
        content.append(Gtk.Image(icon_name="network-server-symbolic", pixel_size=56))
        title = Gtk.Label(label="Connect to a machine")
        title.add_css_class("title-1")
        content.append(title)
        content.append(Gtk.Label(label=PAIR_HELP,
                                 wrap=True, justify=Gtk.Justification.CENTER))
        fields = Gtk.ListBox(selection_mode=Gtk.SelectionMode.NONE)
        fields.add_css_class("boxed-list")
        address = Adw.EntryRow(title="Computer address or pairing link")
        code = Adw.EntryRow(title="Pairing code")
        self.pair_fields = address, code
        previous_home = next(m["url"] for m in previous["machines"] if m["home"]) if previous else None
        if previous_home:
            address.set_text(previous_home)
        self.expiry_notice = message
        if self.desktop and not self.test and not previous:
            def offered(found, error):
                if found and not self.saved and self.get_content() == toolbar:
                    content.append(button("Crosstalk on this computer", lambda: address.set_text(LOCAL)))
            worker(local_hub, offered)
        fields.append(address)
        fields.append(code)
        content.append(fields)
        note = Gtk.Label(label=message or "", wrap=True)
        note.add_css_class("error")

        accepted = None

        def submit():
            nonlocal accepted
            if not connect.get_sensitive() or self.saved is not previous:
                return
            try:
                attempt = pairing(address.get_text(), code.get_text())
            except ValueError as error:
                note.set_text(str(error) if "port" not in str(error).lower() else "Check the port number in the address.")
                return
            connect.set_sensitive(False)
            fields.set_sensitive(False)
            note.set_text("")
            connect.set_label("Connecting…")

            def done(error):
                nonlocal accepted
                if not error or isinstance(error, RejectedCode):
                    accepted = None
                    address.set_text(attempt[0])
                    code.set_text("")
                if error:
                    connect.set_label("Try again" if accepted else "Connect")
                    connect.set_sensitive(True)
                    fields.set_sensitive(True)
                    note.set_text(error)
                    code.grab_focus()

            def joined(value, error):
                nonlocal accepted
                if self.get_content() != toolbar or self.saved is not previous:
                    return
                if error:
                    done(error)
                    return
                # Keep a consumed code's answer only in this pairing form.
                accepted = attempt, value
                connect.set_label("Saving…")
                data = replace_home(previous, value) if previous else value
                self.persist(data, change_home=bool(previous), paired=done)

            def proceed(choice):
                nonlocal accepted
                if self.get_content() != toolbar or self.saved is not previous:
                    return
                if choice != "connect":
                    connect.set_sensitive(True)
                    fields.set_sensitive(True)
                    connect.set_label("Connect")
                    return
                if accepted and accepted[0] == attempt:
                    joined(accepted[1], None)
                else:
                    accepted = None
                    worker(lambda: pair(*attempt), joined)

            if previous and attempt[0] != previous_home and not (accepted and accepted[0] == attempt):
                question(self, "Use " + attempt[0] + " as your main computer?",
                         "Its page will have access to all your paired computers. Only switch if you trust it.",
                         [("connect", "Connect")], proceed)
            else:
                proceed("connect")

        connect = button("Connect", submit)
        connect.add_css_class("suggested-action")
        connect.add_css_class("pill")
        connect.set_halign(Gtk.Align.CENTER)
        address.connect("entry-activated", lambda *_: submit())
        code.connect("entry-activated", lambda *_: submit())
        content.append(connect)
        content.append(note)
        if previous:
            names = self.profile.state.get("peer_names") or {}
            for machine in previous["machines"]:
                if not machine["home"]:
                    peer = names.get(machine["url"]) or computer_name(machine["url"])
                    content.append(button("Open " + peer, lambda m=machine: self.open_other(m)))
        toolbar.set_content(Gtk.ScrolledWindow(child=Adw.Clamp(maximum_size=460, child=content)))
        self.set_content(toolbar)

    def connect_hub(self, saved):
        self.pair_fields = None
        self.modal = False
        self.files.close()
        self.files = Files(self)
        self.saved = saved
        self.bridge = Bridge(saved, VERSION, self.appearance())
        self.bridge.host["can"].extend(("update." + KIND, "folder.zip"))
        if self.notices:
            self.notices.sync(saved["machines"])
            if not self.notices.failed_once:
                self.bridge.host["can"].extend(("notes", "badge"))
        if self.desktop:
            self.bridge.host["can"].append("windows")
            if self.desktop.own:
                self.bridge.host["can"].append("update.self")
            self.bridge.host["app"]["settings"] = self.desktop.settings_rows()
            self.desktop.portals.restore()
        self.workspace()
        manager = self.view.get_user_content_manager()
        manager.connect("script-message-received::crosstalk", self.receive)
        manager.register_script_message_handler("crosstalk", None)
        self.install_script()
        self.view.connect("decide-policy", self.policy)
        self.view.connect("load-failed", self.offline)
        self.view.connect("load-failed-with-tls-errors", lambda view, *_: self.offline(
            view, detail="Check the computer’s certificate and this device’s date and time."))
        self.view.connect("web-process-terminated", lambda view, *_: self.offline(
            view, detail="The page stopped unexpectedly. Crosstalk will reload it."))
        settings = self.view.get_settings()
        settings.set_enable_media(True)
        settings.set_enable_media_stream(True)
        settings.set_enable_webrtc(True)
        self.view.connect("permission-request", lambda view, request: permission(self, view, request))
        self.view.connect("run-file-chooser", lambda view, request: choose_files(self, view, request))
        drop = Gtk.DropTarget.new(Gdk.FileList, Gdk.DragAction.COPY)
        drop.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        drop.connect("drop", self.drop_folders)
        self.view.add_controller(drop)
        self.primary_menu()
        self.connection.opening()
        self.view.load_uri(self.bridge.home + "/")

    def repair(self, typed="", detail=None):
        before = self.saved
        code = Gtk.Entry(placeholder_text="Pairing code", activates_default=True)
        code.set_text(typed)
        def respond(choice):
            if choice == "pair" and before is self.saved and self.bridge:
                self.pair_machine(self.bridge.home, code.get_text(), repair=True)
        dialog = question(self, "Pair again", (detail + "\n\n" if detail else "") + PAIR_HELP,
                          [("pair", "Connect")], respond)
        dialog.set_extra_child(code)
        dialog.set_default_response("pair")
        code.grab_focus()

    def open_other(self, target):
        # A new primary page can read the rest of the session. This must be
        # a deliberate trust decision, never an automatic failover.
        before = self.saved
        def respond(choice):
            if choice != "switch" or self.saved is not before:
                return
            machines = [dict(m, home=m == target, key="" if m == target else m["url"]) for m in before["machines"]]
            self.persist({"t": "session", "machines": machines}, change_home=True)
        question(self, "Use " + target["url"] + " as your main computer?",
                 "Its page will have access to all your paired computers. Only switch if you trust it.",
                 [("switch", "Switch computer")], respond)

    def pair_machine(self, home, code, repair=False):
        before = self.saved
        def paired(extra, error):
            if self.saved is not before:
                return
            if error:
                if repair:
                    self.repair("" if isinstance(error, RejectedCode) else code, error)
                else:
                    message(self, "Couldn’t connect", error)
                return
            machines = list(before["machines"])
            for i, old in enumerate(machines):
                if old["url"] == home:
                    machines[i] = dict(old, token=extra["machines"][0]["token"])
                    break
            else:
                machines.append(dict(extra["machines"][0], key=home, home=False))
            def retry(choice):
                if choice == "retry" and self.saved is before:
                    self.persist({"t": "session", "machines": machines}, reload=True,
                                 change_home=repair, paired=complete)
            def complete(problem):
                if problem and self.saved is before:
                    question(self, "Couldn’t save the sign-in", problem, [("retry", "Try again")], retry)
            retry("retry")
        try:
            pairing(home, code)
        except ValueError:
            if repair:
                self.repair(code, "Enter all eight characters and try again.")
            else:
                message(self, "Check the pairing code", "Enter all eight characters and try again.")
            return
        worker(lambda: pair(home, code), paired)

    def request_pairing(self, home, code):
        if not self.bridge and not getattr(self, "pair_fields", None):
            self.pending_pair = home, code
            return

        def accepted(key):
            if key != "connect":
                return
            if not self.bridge and self.pair_fields:
                address, secret = self.pair_fields
                address.set_text(home)
                secret.set_text(code)
                secret.emit("entry-activated")
                return
            self.pair_machine(home, code)
        question(self, "Connect to this machine?", home, [("connect", "Connect")], accepted)

    def persist(self, data, reload=False, change_home=False, *, paired=None):
        # Serialize keyring operations for all windows. A newer session or
        # sign-out invalidates queued changes from the previous document.
        owner = self.desktop or self
        before, store = self.saved, self.session_store
        document, origin = self.document, self.bridge.home if self.bridge else None
        home = None if change_home else origin
        queue = getattr(owner, "writes", None)
        if queue is None:
            queue = owner.writes = []

        def advance():
            queue.pop(0)
            if queue:
                queue[0]()

        def complete(_, error):
            try:
                if error:
                    if paired:
                        paired(error)
                    else:
                        message(self, "Couldn’t update the sign-in", error)
                    return
                if paired:
                    paired(None)
                if self.desktop:
                    self.desktop.update(self, data)
                if not data["machines"]:
                    self.clear_profile()
                elif self.saved is before:
                    if not before:
                        self.restored(data, None)
                    elif change_home:
                        self.reconnect_home(data)
                    elif not self.bridge:
                        # An older save may finish while the expiry screen is up.
                        # Keep the pairing form bound to the current snapshot.
                        self.saved = data
                        self.pair_screen(self.expiry_notice)
                        if self.notices:
                            self.notices.sync(data["machines"])
                    else:
                        self.set_session(data, reload)
            finally:
                advance()

        def write():
            nonlocal before
            if (not paired and self.saved is not before and self.bridge and self.bridge.home == origin
                    and self.document is document):
                # A newer event from the same document (including sign-out)
                # can already be waiting while its first snapshot is written.
                before = self.saved
            if self.saved is not before:
                advance()
                return
            if paired and not before and not self.get_application():
                advance()
                return
            worker(lambda: store.save(data, home, repairing=before if paired and change_home else None), complete)
        queue.append(write)
        if len(queue) == 1:
            write()

    def reconnect_home(self, data):
        same = self.saved and next(m["url"] for m in self.saved["machines"] if m["home"]) == next(
            m["url"] for m in data["machines"] if m["home"])
        self.detach(keep=bool(same))
        self.profile.remember(computer=None, peer_names={}, names=[], search=[], route=None, machine=None)
        self.connect_hub(data)

    def set_session(self, data, reload=False):
        if reload:
            self.document = object()
            self.bridge.retire_document()
        if any(m not in data["machines"] for m in self.saved["machines"]):
            self.files.retain(data["machines"])
            for machine in self.saved["machines"]:
                if not any(all(machine[k] == current[k] for k in ("url", "token", "key"))
                           for current in data["machines"]):
                    for key, origin in list(self.recoveries.items()):
                        if origin == machine["url"]:
                            self.retire_draft(key)
            self.profile.remember(peer_names={}, names=[], search=[], route=None, machine=None)
        self.saved = self.bridge.saved = data
        if self.notices:
            self.notices.sync(data["machines"])
        self.install_script()
        if reload:
            self.view.reload()

    def retire_draft(self, key):
        self.recoveries.pop(key, None)
        self.drafts[:] = [d for d in self.drafts if d.get("id") != key]

    def compose(self, text, attachments=None, destination=None, recovery=None):
        room, machine = destination or selected_room(self) or (None, self.connection.active)
        if self.desktop and not recovery:
            self.desktop.keep_draft(self, text, attachments or [], room, machine)
            return
        # The page expects an explicit null for a draft offered from the list.
        draft = {"t": "compose", "text": text, "machine": machine, "room": room, "attachments": attachments or []}
        if recovery:
            self.retire_draft(recovery["id"])
            draft["id"] = recovery["id"]
            self.recoveries[recovery["id"]] = recovery["origin"]
        if self.bridge and self.bridge.ready:
            self.send(draft)
        else:
            self.drafts.append(draft)

    def flush_shares(self):
        if self.to_share and self.bridge and self.bridge.ready and selected_room(self):
            pending, self.to_share = self.to_share, []
            for path in pending:
                self.share_file(path)
        return False

    def drop_folders(self, target, dropped, x, y):
        if not self.bridge or not self.bridge.ready or self.modal:
            return False
        if not selected_room(self):
            message(self, "Open a chat first", "Choose a chat, then drop your files here.")
            return False
        files = [Path(item.get_path()) for item in dropped.get_files() if item.get_path()]
        if not files:
            return False
        for file in files:
            self.share_file(file, dropped=True)
        return True

    def share_file(self, path, dropped=False):
        if self.bridge and self.bridge.legacy:
            message(self, "Use the attachment button", "This computer runs an older version. Open the chat and attach the file there.")
            return
        location = selected_room(self)
        if not location:
            self.to_share.append(path)
            if len(self.to_share) == 1:
                message(self, "Choose a chat", "Open a chat to review the attachment before sharing.")
            return
        room, key = location
        machine = next((m for m in self.saved["machines"] if m["key"] == key), None)
        if not machine:
            return
        active = self.bridge
        folder = path.is_dir()

        def submit(job):
            if not folder:
                return upload(machine, room, path, job.cancelled, job.progress)
            from transfers import filename
            with StagingFolder() as root:
                target = Path(root) / (filename(path.name) + ".zip")
                pack_folder(path, target, job.cancelled)
                if job.cancelled():
                    raise InterruptedError
                return dict(upload(machine, room, target, job.cancelled, job.progress), folder=True)

        def confirm(choice):
            if choice != "upload" or self.bridge != active or machine not in self.saved["machines"]:
                return
            job = Transfer(self.files, machine, "Attaching " + path.name)
            def sent(item, error):
                if job.finish() or self.bridge != active or machine not in self.saved["machines"]:
                    return
                if item:
                    self.compose("", [item], location)
                else:
                    detail = error if error and not isinstance(error, RejectedCode) and error != CHECK_ADDRESS else None
                    message(self, "Couldn’t attach this file", detail or "Check the file and connection, then try again.")
            worker(lambda: submit(job), sent)
        if dropped and not folder:
            confirm("upload")
            return
        question(self, "Attach this folder?" if folder else "Attach this file?", path.name + "\n" + self.headline.get_title() + " · " + machine["url"],
                 [("upload", "Add to draft")], confirm)

    def install_script(self):
        manager = self.view.get_user_content_manager()
        manager.remove_all_scripts()
        manager.add_script(WebKit.UserScript.new(
            self.bridge.script(), WebKit.UserContentInjectedFrames.TOP_FRAME,
            WebKit.UserScriptInjectionTime.START, None, None))
        legacy = (ROOT.parent / "legacy.js").read_text()
        guard = ("if (window === window.top && location.origin === " + json.dumps(self.bridge.home)
                 + " && location.pathname === '/' && !location.search) {\n" + legacy + "\n}")
        manager.add_script(WebKit.UserScript.new(
            guard, WebKit.UserContentInjectedFrames.TOP_FRAME, WebKit.UserScriptInjectionTime.START, None, None))

    def retire_controls(self):
        self.reset_shortcuts()
        self.modal = self.terminal = False
        self.commands = []
        self.last_bar = None
        self.primary_menu()
        for panel in (self.header, self.chats):
            panel.set_can_target(True)
            panel.set_can_focus(True)
            panel.update_state([Gtk.AccessibleState.HIDDEN], [False])
        for shade in self.veils:
            shade.set_visible(False)

    def offline(self, view, *args, detail=None):
        if view != self.view or not self.saved:
            return True
        if args and isinstance(args[-1], GLib.Error) and args[-1].matches(WebKit.network_error_quark(), WebKit.NetworkError.CANCELLED):
            return True
        self.document = None
        self.retire_controls()
        self.connection.lost(detail)
        self.bridge.ready = False
        return True

    def resize_workspace(self, small):
        self.small = small
        if self.view:
            self.split.set_collapsed(self.whole or small)
            self.compact_menu.set_visible(self.whole or small)
            self.header.set_show_back_button(not self.whole and not getattr(self, "explicit_back", False))

    def workspace(self):
        self.chats = Chats(self.act, self.open_chat)
        self.header = keyboard_header()
        self.terminal = False
        self.explicit_back = False
        self.ink = None
        self.headline = Heading("Crosstalk")
        self.title_button = Gtk.Button(child=self.headline)
        self.title_button.add_css_class("flat")
        self.title_button.set_can_target(False)
        self.title_button.connect("clicked", lambda _: self.act(self.title_action))
        self.header.set_title_widget(self.title_button)
        self.leading = box()
        self.trailing = box()
        self.header.pack_start(self.leading)
        self.compact_menu = box()
        self.header.pack_end(self.compact_menu)
        self.header.pack_end(self.trailing)
        self.commands = []
        self.last_bar = None
        self.menu_snapshot = None
        self.bar_snapshot = None
        self.veils = []

        def dimmable(widget, *, top_bar=False):
            overlay = Gtk.Overlay(child=widget)
            shade = Gtk.Box(visible=False, can_target=False)
            shade.add_css_class("sheet-shade")
            if top_bar:
                # The toolbar owns margins outside the header itself. Cover
                # those and any banners, stopping where WebKit's own dim starts.
                shade.set_valign(Gtk.Align.START)
                def size_bar(toolbar, *_):
                    shade.set_size_request(-1, toolbar.get_top_bar_height())
                widget.connect("notify::top-bar-height", size_bar)
                size_bar(widget)
            overlay.add_overlay(shade)
            self.veils.append(shade)
            return overlay

        self.right = Adw.ToolbarView()
        self.right.add_top_bar(self.header)
        network = self.profile.network if self.profile else WebKit.NetworkSession.new_ephemeral()
        self.view = WebKit.WebView(network_session=network, focusable=True,
                                   accessible_role=Gtk.AccessibleRole.DOCUMENT)
        self.view.update_property([Gtk.AccessibleProperty.LABEL], ["Crosstalk workspace"])
        # WebKitGTK parents its key-binding translator (an empty GtkTextView)
        # before any document is loaded. Only the browser should receive Tab.
        # Keep the translator available for WebKit's explicit key forwarding.
        translator = self.view.get_first_child()
        if isinstance(translator, Gtk.TextView):
            translator.set_focusable(False)
            translator.set_can_focus(False)
        self.view.get_settings().set_enable_tabs_to_links(True)
        self.view.set_vexpand(True)
        self.view.set_hexpand(True)
        self.view.connect("close", self.page_closed)
        self.view.connect("script-dialog", self.before_close)
        self.view.connect("load-changed", self.loaded)
        self.view.connect("context-menu", self.context_menu)
        self.view.connect("notify::uri", lambda *_: GLib.idle_add(self.flush_shares))
        self.connection = Connection(self)
        self.side = Adw.NavigationPage.new(dimmable(self.chats), "Chats")
        self.detail = Adw.NavigationPage.new(dimmable(self.right, top_bar=True), "Crosstalk")
        self.back_to_list = None
        self.detail.connect("hidden", self.room_hidden)
        self.split = Adw.NavigationSplitView(sidebar=self.side, content=self.detail,
                                             min_sidebar_width=288, max_sidebar_width=360,
                                             sidebar_width_fraction=0.29)
        self.whole = False
        self.resize_workspace(self.small)
        self.set_content(self.split)

    def context_menu(self, view, menu, *_):
        # Keep editing, selection and clipboard actions. Navigation belongs to Crosstalk.
        allowed = {getattr(WebKit.ContextMenuAction, name, None) for name in
                   ("CUT", "COPY", "PASTE", "SELECT_ALL", "DELETE", "COPY_LINK_TO_CLIPBOARD",
                    "COPY_IMAGE_TO_CLIPBOARD", "COPY_IMAGE_URL_TO_CLIPBOARD", "PASTE_AS_PLAIN_TEXT",
                    "SPELLING_GUESS", "LEARN_SPELLING", "IGNORE_SPELLING")}
        for item in list(menu.get_items()):
            if item.get_stock_action() not in allowed:
                menu.remove(item)
        return menu.get_n_items() == 0

    def loaded(self, view, event):
        if view != self.view:
            return
        if event == WebKit.LoadEvent.STARTED and self.bridge:
            self.bridge.ready = self.bridge.legacy = False
            self.retire_controls()
            self.connection.room = None
            self.connection.opening()
            self.document = object()
        elif event == WebKit.LoadEvent.FINISHED and self.bridge:
            document = getattr(self, "document", None)

            def old_hub():
                if (self.bridge and view == self.view and document and self.document == document and not self.bridge.ready
                        and on_hub(self.bridge.home, view.get_uri())):
                    self.bridge.legacy = True
                    self.connection.connected()
                    self.update_theme({"mode": "web"})
                    if self.desktop and getattr(self, "shell_search", None) is not None:
                        self.desktop.shell.show_pending(self)
                    pending, self.pending = self.pending, []
                    for route, key in pending:
                        self.navigate(route, key)
                    if self.to_share:
                        self.to_share.clear()
                        message(self, "Use the attachment button", "Open the chat and attach the file in the conversation.")
                return False
            GLib.timeout_add(1000, old_hub)

    def policy(self, view, decision, kind):
        if kind == WebKit.PolicyDecisionType.RESPONSE:
            if decision.is_main_frame_main_resource() and decision.get_response().get_status_code() >= 400:
                decision.ignore()
                return self.offline(view)
            return False
        if kind not in (WebKit.PolicyDecisionType.NAVIGATION_ACTION, WebKit.PolicyDecisionType.NEW_WINDOW_ACTION):
            return False
        action = decision.get_navigation_action()
        uri = action.get_request().get_uri()
        if (view == self.view and self.bridge and kind == WebKit.PolicyDecisionType.NAVIGATION_ACTION
                and on_hub(self.bridge.home, uri)):
            decision.use()
        else:
            decision.ignore()
            if action.is_user_gesture() and external(uri):
                self.open_external(uri)
        return True

    def open_external(self, uri):
        if external(uri):
            Gtk.UriLauncher.new(uri).launch(self, None, None)

    def receive(self, manager, value):
        if not self.bridge or manager != self.view.get_user_content_manager() or not value.is_string():
            return
        message = self.bridge.receive(self.view.get_uri(), value.to_string())
        if message:
            self.draw(message)

    def send(self, message):
        if not self.bridge:
            return
        code = self.bridge.send(self.view.get_uri(), message)
        if code:
            self.view.evaluate_javascript(code, -1, None, None, None, None)

    def act(self, key, value=None):
        if self.modal or not key:
            return
        message = {"t": "act", "act": key}
        if value is not None:
            message["value"] = value
        self.send(message)

    def open_chat(self, key):
        if self.connection and self.connection.offline():
            return
        if key == "focus.search":
            self.split.set_show_content(False)
            self.chats.query.grab_focus()
            return
        self.split.set_show_content(True)
        self.act(key)

    def room_hidden(self, page):
        # "hidden" follows a committed pop. "hiding" also fires for cancelled swipes.
        if (page is self.detail and self.back_to_list and self.small and not self.whole
                and not self.modal and not self.split.get_show_content()):
            back, self.back_to_list = self.back_to_list, None
            self.act(back)

    def navigate(self, route, key):
        self.present()
        if not ROUTE.fullmatch(route):
            return
        if self.bridge and self.bridge.legacy:
            # Old hubs have no machine-aware go command. Only navigate the
            # paired home if it is the sole possible target.
            if (key in ("", self.bridge.home) and len(self.saved["machines"]) == 1
                    and on_hub(self.bridge.home, self.view.get_uri())):
                self.view.load_uri(self.bridge.home + "/" + route.removesuffix("/home"))
            else:
                message(self, "Choose the computer first", "This version can’t open the chat on another computer automatically.")
        elif self.bridge and self.bridge.ready:
            machine = next((m for m in self.saved["machines"] if key in (m["key"], m["url"])), None)
            if machine:
                self.split.set_show_content(True)
                self.send({"t": "go", "url": route, "machine": machine["key"]})
            else:
                message(self, "Pair this computer first", "Connect to the computer that owns this chat, then try again.")
        else:
            self.pending.append((route, key))

    def send_state(self, *_):
        self.send(dict(t="state", width=self.get_width(), active=self.is_active() and not (self.connection and self.connection.offline()),
                       insets=dict(left=0, right=0, bottom=0, top=0)))

    def appearance(self):
        settings = Gtk.Settings.get_default()
        # WebKitGTK already applies Xft DPI to rendered text. CSS canvas
        # metrics alone omit that factor, which is visible in a DOM Range.
        return dict(scheme="dark" if self.style.get_dark() else "light", contrast=self.style.get_high_contrast(),
                    reduceTransparency=self.style.get_high_contrast(),
                    reduceMotion=not settings.get_property("gtk-enable-animations"), textScale=1)

    def send_look(self, *_):
        appearance = self.appearance()
        if self.bridge:
            self.bridge.host["look"] = appearance
            self.install_script()
        self.send(dict(t="look", **appearance))
        if self.bridge and getattr(self, "last_bar", None) and not self.whole:
            self.bar_snapshot = None
            self.chrome(self.last_bar)

    def draw(self, data):
        tag = data["t"]
        if tag == "ready":
            self.connection.connected()
            self.send_state()
            if self.desktop:
                self.send({"t": "settings", "items": self.desktop.settings_rows()})
                if self.desktop.own:
                    self.send(self.desktop.own.message())
            pending, self.pending = self.pending, []
            for route, key in pending:
                self.navigate(route, key)
            drafts, self.drafts = self.drafts, []
            for draft in drafts:
                expected = self.recoveries.get(draft.get("id"))
                if any(m["key"] == draft["machine"] and (not expected or m["url"] == expected)
                       for m in self.saved["machines"]):
                    self.send(draft)
        elif tag == "composed" and self.desktop and data["id"] in self.recoveries:
            key = data["id"]
            if not data["ok"]:
                message(self, "Couldn’t add this draft", "Check the original chat and try again from Unsent Drafts.")
                return
            origin = self.recoveries.pop(key)
            if any(m["url"] == origin for m in self.saved["machines"]):
                self.desktop.retire_draft(key)
                self.desktop.reply_task(lambda: self.session_store.replies(remove=key), lambda *_: None)
        elif tag == "window" and self.desktop:
            self.desktop.open_window(True).navigate(data["url"], data.get("machine", self.connection.active))
        elif tag == "setting" and self.desktop and self.desktop.own and data["act"].startswith("native.update"):
            own, value = self.desktop.own, data.get("value")
            if data["act"] in ("native.update", "native.update.found"):
                own.offered(value, now=data["act"] == "native.update", window=self)
            elif data["act"] == "native.update.now":
                own.install()
            elif data["act"] == "native.update.auto" and isinstance(value, bool):
                own.switch(value)
        elif tag == "setting" and data["act"] == "native.update" and valid_tag(data.get("value")):
            self.files.update(data["value"], VERSION)
        elif tag == "setting" and self.desktop and data["act"] == "shortcuts":
            self.desktop.shortcuts()
        elif tag == "setting" and self.desktop and data["act"] == "desktop":
            self.desktop.portals.preferences(self)
        elif tag == "connection":
            self.connection.update(data)
            self.flush_shares()
        elif tag == "seen" and self.notices:
            self.notices.withdraw(data.get("machine", ""), data["tag"])
        elif tag == "badge":
            count = data["count"]
            self.set_title(f"Crosstalk ({count})" if count else "Crosstalk")
            self.chats.heading.set_title(f"Chats ({count})" if count else "Chats")
        elif tag == "chrome":
            self.chrome(data)
        elif tag == "list":
            was = self.chats.data
            if self.connection.offline():
                self.chats.data = data
                return
            self.chats.draw(data)
            if self.profile:
                names = [row["title"][:180] for section in data["sections"] for row in section["rows"]]
                if not data["search"]["value"]:
                    self.profile.remember(names=names[:500])
                    if self.desktop:
                        self.desktop.shell.update(row for section in data["sections"] for row in section["rows"])
                        self.profile.remember(search=[{k: r[k] for k in ("id", "room", "machine", "title")}
                                                      for r in list(self.desktop.shell.entries.values())[:500]])
                if room := selected_room(self):
                    self.profile.remember(route="#/room/" + room[0], machine=room[1])
                    pending, self.to_share = self.to_share, []
                    for path in pending:
                        self.share_file(path)
            if not was or was["machines"] != data["machines"]:
                self.primary_menu()
        elif tag == "look" and "mode" in data:
            self.update_theme(data)
        elif tag in ("preview", "share", "save"):
            self.files.handle(data)
        elif tag == "open":
            self.open_external(data["url"])
        elif tag == "session":
            if "ended" in data:
                self.detach(keep=True)
                self.pair_screen(data["ended"])
            elif self.saved != data:
                self.persist(data)
        elif tag in ("alert", "menu"):
            bridge, document = self.bridge, self.document
            answered = False

            def respond(value):
                nonlocal answered
                if not answered and bridge is self.bridge and document is self.document:
                    answered = True
                    self.send({"t": "reply", "id": data["id"], "value": value})
            if tag == "alert":
                alert(self, data, respond)
            else:
                point = [data["at"][k] for k in ("x", "y", "w", "h")]
                popup(self.view, point, [data], respond, lambda: respond(None))

        if tag in ("list", "ready", "look", "chrome") and self.desktop and getattr(self, "shell_search", None) is not None:
            self.desktop.shell.show_pending(self)

    def apply_scheme(self, *_):
        # Adwaita's scheme belongs to the display. Only its foreground
        # window may choose it for transient menus and dialogs.
        if (self.test and self.scheme != Adw.ColorScheme.DEFAULT) or (not self.test and self.is_active()):
            if self.style.get_color_scheme() != self.scheme:
                self.style.set_color_scheme(self.scheme)

    def update_theme(self, data):
        web = data["mode"] == "web"
        self.leading.set_visible(not web)
        self.trailing.set_visible(not web)
        self.title_button.set_visible(not web)
        self.detail.set_can_pop(not web and not self.modal)
        self.whole = web
        self.resize_workspace(self.small)
        if web:
            self.split.set_show_content(True)
            self.reset_shortcuts()
        # What waits for the person is orange in every Crosstalk app. The desktop's own warning colour is yellow in the dark.
        css = f".{self.skin} .state-waiting {{ color: {'#ffa348' if self.style.get_dark() else '#b43e00'}; }}\n"
        self.ink = None
        scheme = Adw.ColorScheme.DEFAULT
        if data["mode"] in ("theme", "web") and "colors" in data:
            scheme = Adw.ColorScheme.FORCE_DARK if data.get("scheme") == "dark" else Adw.ColorScheme.FORCE_LIGHT
            colors = data["colors"]
            if all(isinstance(colors.get(k), str) and HEX.fullmatch(colors[k])
                   for k in ("page", "panel", "ink", "accent", "onAccent")):
                self.ink = colors["ink"]
                css += """
                    .%(skin)s { background-color: %(page)s; color: %(ink)s; }
                    .%(skin)s .sidebar-pane, .%(skin)s headerbar { background-color: %(panel)s; color: %(ink)s; }
                    .%(skin)s .unread-dot, .%(skin)s .tile-state.state-working { background-color: %(accent)s; }
                    .%(skin)s .tile-front { background-color: %(panel)s; box-shadow: 0 0 0 2px %(panel)s; }
                    .%(skin)s .tile-state { box-shadow: 0 0 0 2px %(panel)s; }
                """ % dict(colors, skin=self.skin)
                for state, key in (("waiting", "warn"), ("error", "danger"), ("idle", "good")):
                    if isinstance(colors.get(key), str) and HEX.fullmatch(colors[key]):
                        kind = ".tile-state" if state == "idle" else ""
                        css += f".{self.skin} {kind}.state-{state} {{ color: {colors[key]}; }}\n"
        self.theme.load_from_data(css.encode())
        self.scheme = scheme
        self.apply_scheme()
        if web:
            self.commands = []
            self.primary_menu()
            self.flush_shares()
        elif getattr(self, "last_bar", None):
            self.chrome(self.last_bar)

    def reset_shortcuts(self):
        if self.shortcuts is not None:
            self.remove_controller(self.shortcuts)
            self.shortcuts = None

    def bind_commands(self, commands):
        # GtkApplication accelerators are process-wide and win.* actions are
        # exported over D-Bus. Keep even the targets private to this window.
        self.reset_shortcuts()
        controller = Gtk.ShortcutController.new()
        controller.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        seen = set()
        for group in commands:
            for item in group["items"]:
                key = shortcut(item.get("key"))
                if not key or item.get("off") or key in seen:
                    continue
                seen.add(key)

                def invoke(*_, target=item["act"], key_name=key):
                    if self.shortcuts is not controller or self.modal or self.get_visible_dialog():
                        return False
                    if (key_name == "<Control>n" and self.chats.start.get_mapped()
                            and isinstance(self.chats.start.get_first_child(), Gtk.MenuButton)):
                        self.chats.start.get_first_child().popup()
                    else:
                        self.open_chat(target)
                    return True

                trigger = Gtk.ShortcutTrigger.parse_string(key)
                if trigger:
                    controller.add_shortcut(Gtk.Shortcut.new(trigger, Gtk.CallbackAction.new(invoke)))
        self.shortcuts = controller
        self.add_controller(controller)

    def primary_menu(self):
        entries = [{"items": [{"label": group["label"], "items": group["items"], "act": ""}]}
                   for group in self.commands if group["items"]]
        if self.chats.data and len(self.chats.data["machines"]) > 1:
            entries.append({"items": [{"label": "Machines", "items": self.chats.data["machines"], "act": ""}]})
        if self.menu_snapshot == entries:
            return
        self.menu_snapshot = entries
        clear(self.chats.primary)
        if entries or self.desktop:
            actions = self.desktop.actions if self.desktop else []
            clear(self.compact_menu)
            for target in (self.chats.primary, self.compact_menu):
                target.append(menu_button("Main menu", "open-menu-symbolic", entries, self.open_chat, actions))

    def chrome(self, data):
        screen = data["screen"]
        self.last_bar = data
        self.terminal = screen["id"] == "terminal"
        self.modal = screen["modal"]
        self.detail.set_can_pop(not self.whole and not self.modal)
        if self.modal:
            self.view.grab_focus()
        self.reset_shortcuts()
        # Block both keyboard and pointer input without GTK's disabled style.
        for panel in (self.header, self.chats):
            panel.set_can_target(not self.modal)
            panel.set_can_focus(not self.modal)
            panel.update_state([Gtk.AccessibleState.HIDDEN], [self.modal])
        for shade in self.veils:
            shade.set_visible(self.modal)
        if self.modal:
            self.split.set_show_content(True)
            return
        self.back_to_list = data["back"]["act"] if data["back"] and screen["id"] == "room" else None
        if self.back_to_list:
            self.split.set_show_content(True)
        self.title_action = screen.get("titleAct")
        self.title_button.set_can_target(isinstance(self.title_action, str))
        self.title_button.set_focusable(isinstance(self.title_action, str))
        self.title_button.update_property([Gtk.AccessibleProperty.LABEL], [screen["title"]])
        self.detail.set_title(screen["title"])
        self.headline.set_title(screen["title"])
        self.headline.set_subtitle(screen["subtitle"] if isinstance(screen.get("subtitle"), str) else "")
        art = {key: screen[key] for key in ("mark", "marks") if screen.get(key)}
        self.headline.show_mark(self.chats.with_outlines(dict(art, title=screen["title"])) if art else None, screen["state"])
        self.commands = data["commands"]
        self.primary_menu()
        if not self.terminal and not self.whole:
            self.bind_commands(self.commands)
        stamp = (data["back"], screen["id"], data["leading"], data["trailing"], data["more"], self.ink)
        if self.bar_snapshot == stamp:
            return
        self.bar_snapshot = stamp
        clear(self.leading)
        clear(self.trailing)
        self.explicit_back = bool(data["back"] and screen["id"] != "room")
        self.header.set_show_back_button(not self.whole and not self.explicit_back)
        if self.explicit_back:
            self.leading.append(item_button(data["back"], self.act))
        for item in data["leading"]:
            self.leading.append(item_button(dict(item, _ink=self.ink), self.act))
        for item in data["trailing"]:
            self.trailing.append(item_button(dict(item, _ink=self.ink), self.act))
        if data["more"]:
            self.trailing.append(menu_button("More", "view-more-symbolic", [{"items": data["more"]}], self.act))


def main():
    options = argparse.ArgumentParser()
    options.add_argument("--new-window", action="store_true")
    options.add_argument("--background", action="store_true")
    options.add_argument("--gapplication-service", action="store_true")
    options.add_argument("files", nargs="*")
    args = options.parse_args()
    flags = Gio.ApplicationFlags.HANDLES_OPEN
    if args.gapplication_service:
        flags |= Gio.ApplicationFlags.IS_SERVICE
    app = Adw.Application(application_id="app.crosstalk.Linux", flags=flags)

    def startup(app):
        sweep_folders()
        sweep_updates()
        app.desktop = Desktop(app, Window)
        app.connect("open", app.desktop.opened)
        if args.background or args.gapplication_service:
            app.desktop.background()
    app.connect("startup", startup)

    def activate(app):
        if args.background:
            args.background = False
            return
        new, args.new_window = args.new_window, False
        app.desktop.activate(new)
    app.connect("activate", activate)
    if args.new_window or args.background:
        app.register(None)
        if app.get_is_remote():
            if args.new_window:
                app.activate_action("new-window", None)
            return 0
    status = app.run([sys.argv[0], *args.files])
    if getattr(app, "restart", False):
        os.execl(str(Path(sys.argv[0]).resolve()), sys.argv[0], *app.again)
    return status


if __name__ == "__main__":
    sys.exit(main())
