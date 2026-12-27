"""One authenticated notes socket per machine and one desktop notification per chat."""
from __future__ import annotations

import hashlib
import json
import secrets
import unicodedata
from threading import Thread
from typing import NamedTuple

import gi

gi.require_version("Soup", "3.0")
from gi.repository import Gio, GLib, Soup

from protocol import ROUTE, notification_actions, origin, strings, computer_name
from transfers import answer, reply

BUS = "org.freedesktop.portal.Desktop"
OBJECT = "/org/freedesktop/portal/desktop"
INTERFACE = "org.freedesktop.portal.Notification"


def unlocked():
    """Unknown session state must never count as authentication."""
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
        result = bus.call_sync("org.freedesktop.login1", "/org/freedesktop/login1/session/auto",
                               "org.freedesktop.DBus.Properties", "GetAll",
                               GLib.Variant("(s)", ("org.freedesktop.login1.Session",)),
                               GLib.VariantType.new("(a{sv})"), Gio.DBusCallFlags.NONE, 1500, None)
        info = result.unpack()[0]
        return info.get("Active") is True and info.get("LockedHint") is False
    except GLib.Error:
        return False


def pending_request(note):
    # A shortened instruction has no buttons but participates in the same
    # replay and withdrawal protocol as one the desktop can show in full.
    return "approval" in note or note.get("request") is True


def fits_desktop(body):
    # The portal does not report how many lines the shell rendered. In
    # addition to the portable bound, lay out the actual font at this
    # desktop's text size with space reserved for the icon and controls.
    from gi.repository import Gtk, Pango
    if Gtk.Settings.get_default() is None:
        return False
    layout = Gtk.Label().create_pango_layout(body)
    layout.set_width(216 * Pango.SCALE)
    layout.set_wrap(Pango.WrapMode.WORD_CHAR)
    return layout.get_line_count() <= 3 and layout.get_pixel_size()[0] <= 216


def card_actions(note, measure=None):
    # The hub uses the approval ID as both notification tag and withdrawal key.
    # A mismatched card can still open its chat but must never answer another request.
    actions = notification_actions(note)
    body = note["body"]
    lines = body.split("\n")
    # Bound even hard-wrapped wide text; refuse markup and control characters
    # that could change what a desktop notification actually displays.
    fits = (body.strip() and len(body) <= 150 and len(lines) <= 3 and
            not any(part in body for part in ("…", "...", "\u2028", "\u2029")) and
            not any(c in "<>&" or (c != "\n" and unicodedata.category(c).startswith("C")) for c in body) and
            sum(1 + max(0, sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in line) - 1) // 32
                for line in lines) <= 3)
    if "from" in note or ("Approve" in actions and
            (note["approval"]["id"] != note["tag"] or not fits or (measure and not measure(body)))):
        return {"Open": actions["Open"]} if "Open" in actions else {}
    return actions


class Portal:
    def __init__(self, connection, activate, failed):
        self.failed = failed
        self.bus = connection
        self.activate = activate
        if self.bus:
            self.subscription = self.bus.signal_subscribe(BUS, INTERFACE, "ActionInvoked", OBJECT, None,
                                                          Gio.DBusSignalFlags.NONE, self.clicked)

    def clicked(self, bus, sender, path, interface, signal, values):
        group, action, params = values.unpack()
        if params and isinstance(params[0], str):
            self.activate(group, params[0], action)

    def post(self, group, serial, note, accepted):
        if not self.bus:
            self.failed()
            return
        text = GLib.Variant.new_string
        payload = {
            "title": text(note["title"][:180]), "body": text(note["body"][:500]),
            "default-action": text("app.open-notice"),
            "default-action-target": text(json.dumps([note["_origin"], note["room"] if strings(note, "room") else "", group, serial])),
        }
        actions = card_actions(note, fits_desktop)
        buttons = [{"label": text(label), "action": text(action), "target": text(serial)}
                   for label, action in actions.items() if label != "Open"]
        if buttons:
            payload["buttons"] = GLib.Variant("aa{sv}", buttons)

        def done(bus, result):
            try:
                bus.call_finish(result)
            except GLib.Error:
                self.failed()
                return
            accepted()
        self.bus.call(BUS, OBJECT, INTERFACE, "AddNotification", GLib.Variant("(sa{sv})", (group, payload)),
                      None, Gio.DBusCallFlags.NONE, 6000, None, done)

    def remove(self, group):
        if self.bus:
            self.bus.call(BUS, OBJECT, INTERFACE, "RemoveNotification", GLib.Variant("(s)", (group,)),
                          None, Gio.DBusCallFlags.NONE, 4000, None, None)


class Stream:
    def __init__(self, machine, service):
        self.machine, self.service = machine, service
        self.cancel = Gio.Cancellable()
        self.retry = self.socket = None
        self.delay = 1
        self.connection = None
        self.ready = self.refused = self.awaiting = self.replaying = False
        self.heartbeat = None
        self.start()

    def start(self):
        self.retry = None
        message = Soup.Message.new("GET", self.machine["url"].replace("http", "ws", 1) + "/api/notes/stream")
        message.add_flags(Soup.MessageFlags.NO_REDIRECT | Soup.MessageFlags.DO_NOT_USE_AUTH_CACHE)
        message.get_request_headers().replace("Authorization", "Bearer " + self.machine["token"])
        self.request = message
        self.service.http.websocket_connect_async(message, None, None, GLib.PRIORITY_DEFAULT, self.cancel, lambda sender, task, token=self.cancel: self.opened(sender, task, token))
        return False

    def opened(self, session, task, token):
        try:
            socket = session.websocket_connect_finish(task)
        except GLib.Error:
            if token.is_cancelled():
                return
            if self.request.get_status() in (401, 403):
                self.refused = True
                self.service.refusal(self.machine)
                return
            self.disconnected()
            return
        if token.is_cancelled():
            socket.close(1000, None)
            return
        self.socket = socket
        self.connection = object()
        socket.set_keepalive_interval(30)
        socket.set_max_incoming_payload_size(128 * 1024)
        socket.connect("message", self.receive)
        socket.connect("closed", self.disconnected)
        self.awaiting = False
        self.heartbeat = GLib.timeout_add_seconds(25, self.ping)

    def ping(self):
        if not self.ready or self.awaiting or not self.socket or self.socket.get_state() != Soup.WebsocketState.OPEN:
            # Transport keepalives alone do not establish a notes session.
            # Back off if the application never became ready.
            socket = self.socket
            self.heartbeat = None
            self.disconnected(socket)
            if socket and socket.get_state() == Soup.WebsocketState.OPEN:
                socket.close(1000, None)
            return False
        self.awaiting = True
        self.socket.send_text('{"t":"ping"}')
        return True

    def reconnect(self):
        if self.refused or self.cancel.is_cancelled():
            return
        self.close()
        self.cancel = Gio.Cancellable()
        self.start()

    def receive(self, socket, kind, body):
        if socket != self.socket or kind != Soup.WebsocketDataType.TEXT:
            return
        try:
            event = json.loads(body.get_data())
        except (ValueError, RecursionError):
            return
        if not strings(event, "t"):
            return
        if event["t"] == "pong" and self.ready and self.awaiting:
            self.awaiting = False
            if self.replaying:
                self.replaying = False
                self.service.replayed(self)
        elif event["t"] == "ready" and not self.ready:
            self.ready = self.replaying = True
            self.delay = 1
            # The hub enqueues pending notes synchronously after ready.
            # The matching pong marks the end of that replay.
            self.ping()
        elif event["t"] == "withdraw" and strings(event, "tag"):
            self.service.withdraw(self.machine["key"], event["tag"])
        elif event["t"] == "note" and self.ready:
            note = event.get("note")
            if strings(note, "title", "body", "tag", "url") and note["tag"] and all(
                    not any(0xD800 <= ord(c) <= 0xDFFF or c == "\x00" for c in note[k])
                    for k in ("title", "body", "tag", "url")):
                self.service.receive(self, note)

    def receipt(self, tag):
        if self.ready and self.socket and self.socket.get_state() == Soup.WebsocketState.OPEN:
            self.socket.send_text(json.dumps({"t": "got", "tag": tag}))

    def disconnected(self, socket=None, *_):
        if socket and socket != self.socket:
            return
        if self.heartbeat:
            GLib.source_remove(self.heartbeat)
            self.heartbeat = None
        self.socket = None
        self.ready = False
        if not self.cancel.is_cancelled() and not self.retry:
            self.retry = GLib.timeout_add_seconds(self.delay, self.start)
            self.delay = min(60, self.delay * 2)

    def close(self):
        self.cancel.cancel()
        if self.heartbeat:
            GLib.source_remove(self.heartbeat)
            self.heartbeat = None
        if self.retry:
            GLib.source_remove(self.retry)
            self.retry = None
        if self.socket and self.socket.get_state() == Soup.WebsocketState.OPEN:
            self.socket.close(1000, None)
        self.socket = None
        self.ready = False


class Card(NamedTuple):
    stream: Stream
    serial: str
    note: dict
    connection: object


class Notifications:
    def __init__(self, app, navigate, *, portal=None, authenticated=unlocked, measure=fits_desktop):
        self.http = Soup.Session(timeout=15)
        self.app = app
        self.navigate = navigate
        self.authenticated = authenticated
        self.measure = measure
        self.streams = {}
        self.groups = {}
        self.pending = set()
        self.shown = set()
        self.failed_once = False
        self.portal = portal or Portal(app.get_dbus_connection(), self.activate, self.post_failed)
        if not portal:
            action = Gio.SimpleAction.new("open-notice", GLib.VariantType.new("s"))
            action.connect("activate", self.open_notice)
            app.add_action(action)
            monitor = Gio.NetworkMonitor.get_default()
            monitor.connect("network-changed", self.network_changed)
        app.connect("shutdown", lambda *_: self.sync([]))

    @staticmethod
    def identity(machine):
        # Keep only a one-way identifier for this pairing. Re-pairing
        # invalidates the refusal even if the address has not changed.
        return hashlib.sha256((machine["url"] + "\0" + machine["token"]).encode()).hexdigest()

    def refusal(self, machine):
        profile = getattr(getattr(self.app, "desktop", None), "profile", None)
        if not profile:
            self.alert("Pair this computer again", "Open Crosstalk to restore notifications.")
            return
        key = self.identity(machine)
        refused = profile.state.get("refused", [])
        if key in refused:
            return
        profile.remember(refused=[*refused, key])
        name = profile.state.get("peer_names", {}).get(machine["url"]) or computer_name(machine["url"])
        self.alert("Pair this computer again", "Open Crosstalk and pair " + name + " again to restore notifications.")

    def network_changed(self, monitor, available):
        if available:
            for stream in self.streams.values():
                stream.reconnect()

    def alert(self, title, body):
        notice = Gio.Notification.new(title)
        notice.set_body(body)
        self.app.send_notification("crosstalk-status", notice)

    def post_failed(self):
        if not self.failed_once:
            self.failed_once = True
            self.app.desktop.post_failed()

    def open_notice(self, _, target):
        # The only exported notification action opens a chat. It cannot decide.
        try:
            url, room, group, serial = json.loads(target.get_string())
            if not all(isinstance(v, str) for v in (url, room, group, serial)) or origin(url) != url:
                return
        except (TypeError, ValueError, RecursionError):
            return
        stack = self.groups.get(group)
        if stack:
            card = next(reversed(stack.values()))
            if card.serial == serial:
                self.withdraw(card.stream.machine["key"], card.note["tag"])
        # A portal activation can arrive in a different process. The
        # original machine is known even when its card is no longer cached.
        route = "#/room/" + room + "/home"
        self.navigate(route if ROUTE.fullmatch(route) else "#/rooms", url)

    def sync(self, machines):
        current = {m["key"]: m for m in machines}
        for key, stream in list(self.streams.items()):
            if stream.machine != current.get(key):
                stream.close()
                del self.streams[key]
                self.shown = {k for k in self.shown if k[0] != key}
                # The same chat can have cards received over different
                # streams while the direct connection is coming back.
                for group, records in list(self.groups.items()):
                    removed = [tag for tag, card in records.items() if card.stream is stream]
                    if removed and len(removed) == len(records):
                        self.portal.remove(group)
                        del self.groups[group]
                    else:
                        for tag in removed:
                            self.withdraw(key, tag)
        if current:
            profile = getattr(getattr(self.app, "desktop", None), "profile", None)
            previous = profile.state.get("refused", []) if profile else []
            known = {self.identity(machine) for machine in current.values()}
            refused = [value for value in previous if value in known]
            if previous != refused:
                profile.remember(refused=refused)
            for key, machine in current.items():
                if key not in self.streams and self.identity(machine) not in refused:
                    self.streams[key] = Stream(machine, self)

    def receive(self, stream, note):
        source = stream.machine["url"]
        if "from" in note:
            link = note["from"]
            try:
                if not strings(link, "url", "name") or origin(link["url"]) != link["url"]:
                    return
            except ValueError:
                return
            source = link["url"]
            if any(s.machine["url"] == source and s.ready and not s.refused for s in self.streams.values()):
                stream.receipt(note["tag"])
                return
        note = dict(note, _origin=source)
        room = note.get("room")
        group_key = room if isinstance(room, str) and room else note["tag"]
        group = hashlib.sha256(json.dumps([source, group_key]).encode()).hexdigest()
        # A notification tag is scoped to a machine, not to the display group.
        # Moving a tag between chats must revoke the first card's actions.
        if note["tag"] not in self.groups.get(group, {}):
            self.withdraw(stream.machine["key"], note["tag"])
        stack = self.groups.setdefault(group, {})
        previous = stack.get(note["tag"])
        tag = (stream.machine["key"], note["tag"])
        if (previous and previous.note == note and tag in self.shown and
                previous.stream is stream and previous.connection is not stream.connection and pending_request(note)):
            stack[note["tag"]] = previous._replace(connection=stream.connection)
            stream.receipt(note["tag"])
            return
        self.shown.discard(tag)
        for old, prior in list(stack.items()):
            if not pending_request(prior.note):
                del stack[old]
        stack.pop(note["tag"], None)
        card = Card(stream, secrets.token_hex(16), note, stream.connection)
        stack[note["tag"]] = card

        def accepted():
            # Acceptance may arrive after a replacement, withdrawal or sign-out.
            if (stream.connection is card.connection and self.groups.get(group) is stack and
                    stack.get(note["tag"]) is card):
                if pending_request(note):
                    self.shown.add(tag)
                stream.receipt(note["tag"])

        self.portal.post(group, card.serial, note, accepted)

    def replayed(self, stream):
        for stack in list(self.groups.values()):
            for tag, card in list(stack.items()):
                if (card.stream is stream and card.connection is not stream.connection
                        and "from" not in card.note and pending_request(card.note)):
                    self.withdraw(stream.machine["key"], tag)

    def withdraw(self, machine, tag):
        self.shown.discard((machine, tag))
        for group, stack in list(self.groups.items()):
            if tag not in stack or stack[tag].stream.machine["key"] != machine:
                continue
            shown = next(reversed(stack)) == tag
            del stack[tag]
            if shown:
                for older, prior in list(stack.items()):
                    if prior.connection is not prior.stream.connection or not pending_request(prior.note):
                        del stack[older]
                        self.shown.discard((prior.stream.machine["key"], older))
            if not stack:
                del self.groups[group]
                self.portal.remove(group)
            elif shown:
                # Re-show with a fresh serial. An old command must not become valid again.
                card = next(reversed(stack.values()))._replace(serial=secrets.token_hex(16))
                stack[card.note["tag"]] = card
                self.portal.post(group, card.serial, card.note, lambda: None)

    def activate(self, group, serial, action):
        stack = self.groups.get(group)
        if not stack:
            return
        card = next(reversed(stack.values()))
        if serial != card.serial:
            return
        stream, note = card.stream, card.note
        machine = stream.machine
        actions = card_actions(note, self.measure)
        route = actions.get("Open", note["url"].removeprefix("./"))
        route = route if ROUTE.fullmatch(route) else "#/rooms"

        def current():
            return (not stream.cancel.is_cancelled() and self.streams.get(machine["key"]) is stream and
                    self.groups.get(group) is stack and next(reversed(stack.values()), None) is card)

        def show():
            if current():
                self.navigate(route, machine["key"])

        if action not in ("approve", "deny", "reply") or action not in actions.values():
            if current():
                self.navigate(route, note["_origin"] if "from" in note else machine["key"])
                self.withdraw(machine["key"], note["tag"])
            return

        def finish(sent, retry=None, locked=False):
            self.pending.discard(serial)
            if not current():
                if retry and self.streams.get(machine["key"]) is stream:
                    self.app.desktop.retry_reply(retry, note["room"], machine["key"])
                return
            if sent:
                self.withdraw(machine["key"], note["tag"])
            else:
                self.alert("Unlock, then try again" if locked else "Couldn’t send your answer",
                           "Unlock this computer and choose again." if locked else "Open the chat and check the connection.")
                show()
                if retry and current():
                    self.app.desktop.retry_reply(retry, note["room"], machine["key"])

        def submit(text=None):
            # Reserve the exact displayed card on the main loop, before dispatching I/O.
            if serial in self.pending or not current():
                if text and self.streams.get(machine["key"]) is stream:
                    self.app.desktop.retry_reply(text, note["room"], machine["key"])
                return
            self.pending.add(serial)

            def decide():
                try:
                    # Reconnect replays pending approvals. Old buttons may only open the chat.
                    locked = not self.authenticated()
                    if (locked or not current() or not stream.ready or
                            stream.connection is not card.connection):
                        GLib.idle_add(finish, False, text, locked)
                        return
                    if action == "reply":
                        reply(machine, note["room"], text)
                    else:
                        answer(machine, note["approval"]["id"], action)
                except (OSError, ValueError):
                    GLib.idle_add(finish, False, text)
                    return
                GLib.idle_add(finish, True)

            Thread(target=decide, daemon=True).start()

        if isinstance(self.portal, Portal):
            self.app.desktop.cancel_activation()
        if action == "reply":
            self.app.desktop.prompt_reply(note, submit)
        else:
            submit()
