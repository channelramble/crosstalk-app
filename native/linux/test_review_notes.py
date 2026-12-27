"""Deterministic desktop notification tests with no display, DBus, lock service or requests."""
import importlib.util
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

# Import a private copy. An already running UI test must retain its original Gtk bindings.
spec = importlib.util.spec_from_file_location("desktop_notes_review", Path(__file__).with_name("notifications.py"))
module = importlib.util.module_from_spec(spec)
with patch.dict(sys.modules, {"gi": Mock(), "gi.repository": Mock()}):
    spec.loader.exec_module(module)


class ReviewNotes(unittest.TestCase):
    def setUp(self):
        self.posts = []
        self.work = []
        self.idle = []
        self.portal = Mock()
        self.portal.post.side_effect = lambda *args: self.posts.append(args)
        self.navigate = Mock()
        self.unlocked = True
        self.client = module.Notifications(Mock(), self.navigate, portal=self.portal,
                                           authenticated=lambda: self.unlocked, measure=lambda body: True)
        self.home, self.other = self.stream(""), self.stream("other")
        self.client.streams = {"": self.home, "other": self.other}
        self.send = Mock()
        for hook in (
            patch.object(module, "answer", self.send),
            patch.object(module, "Thread", lambda target, daemon: SimpleNamespace(start=lambda: self.work.append(target))),
            patch.object(module.GLib, "idle_add", lambda fn, *args: self.idle.append(lambda: fn(*args))),
        ):
            hook.start()
            self.addCleanup(hook.stop)

    def stream(self, key):
        stream = Mock(machine={"key": key, "url": "https://" + (key or "home") + ".invalid"})
        stream.cancel.is_cancelled.return_value = False
        stream.close.side_effect = lambda: setattr(stream.cancel.is_cancelled, "return_value", True)
        return stream

    def note(self, stream, tag="check", approval=None):
        note = {"tag": tag, "title": "Garden", "room": "basil", "body": "Save calendar?", "url": "./#/room/basil",
                "approval": {"id": approval or tag, "kind": "file_change"}}
        self.client.receive(stream, note)
        return self.posts[-1][:2]

    def finish(self):
        while self.work:
            self.work.pop(0)()
        while self.idle:
            self.idle.pop(0)()

    def test_refused_pairing_stays_quiet_until_token_changes(self):
        profile = self.client.app.desktop.profile
        profile.state = {"peer_names": {self.home.machine["url"]: "Studio"}}
        profile.remember.side_effect = lambda **changes: profile.state.update(changes)
        self.client.alert = Mock()
        machine = dict(self.home.machine, token="fixture-session")
        self.client.refusal(machine)
        self.client.refusal(machine)
        self.client.alert.assert_called_once()
        self.assertIn("Studio", self.client.alert.call_args.args[1])
        self.assertNotIn("fixture-session", repr(profile.state))
        self.client.sync([])
        with patch.object(module, "Stream") as new_stream:
            self.client.sync([machine])
            new_stream.assert_not_called()
            self.client.sync([dict(machine, token="replacement")])
            new_stream.assert_called_once()
            self.assertFalse(profile.state["refused"])

    def test_long_multiline_truncated_or_hidden_commands_are_open_only(self):
        self.note(self.home)
        base = self.posts[-1][2]
        for body in ("a" * 151, "a\nb\nc\nd", "run…", "a\u202eb", "a\u2028b\u2028c\u2028d", "a\u2029b\u2029c\u2029d", "猫" * 60, "", "a<b>"):
            with self.subTest(command=body[:6]):
                self.assertEqual(module.card_actions(dict(base, body=body)), {"Open": "#/room/basil"})

    def test_large_text_wraps_an_otherwise_short_request(self):
        self.note(self.home)
        note = self.posts[-1][2]
        self.assertIn("Approve", module.card_actions(note, lambda _: True))
        self.assertEqual(module.card_actions(note, lambda _: False), {"Open": "#/room/basil"})

    def test_replay_receipts_without_sound_and_no_resurrected_status(self):
        self.client.receive(self.home, {"tag": "done", "room": "basil", "title": "Garden",
                                        "body": "Done", "url": "./#/room/basil"})
        self.note(self.home)
        self.posts[-1][-1]()
        self.home.connection = object()
        self.note(self.home)
        self.assertEqual(len(self.posts), 2)
        self.assertEqual(self.home.receipt.call_count, 2)
        self.client.withdraw("", "check")
        self.assertFalse(self.client.groups)
        self.assertEqual(len(self.posts), 2)

    def test_offline_answer_cannot_reappear_after_sibling_withdrawal(self):
        self.note(self.home, "old")
        self.posts[-1][-1]()
        self.note(self.home, "current")
        self.posts[-1][-1]()
        self.home.connection = object()
        self.note(self.home, "current")
        self.client.withdraw("", "current")
        self.assertFalse(self.client.groups)
        self.assertEqual(len(self.posts), 2)
        self.note(self.home, "answered-elsewhere")
        self.home.connection = object()
        self.client.replayed(self.home)
        self.assertFalse(self.client.groups)

    def test_open_only_requests_stay_quiet_and_retire_after_offline_answer(self):
        note = {"tag": "request", "room": "basil", "title": "Garden", "body": "Save…",
                "url": "./#/room/basil", "reply": True, "request": True}
        self.client.receive(self.home, note)
        self.posts[-1][-1]()
        self.home.connection = object()
        self.client.receive(self.home, note)
        self.assertEqual(self.home.receipt.call_count, 2)
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(module.card_actions(self.posts[0][2]), {"Open": "#/room/basil"})
        self.home.connection = object()
        self.client.replayed(self.home)
        self.assertFalse(self.client.groups)
        self.assertFalse(self.client.shown)

    def test_removing_relay_keeps_direct_requests_from_same_chat(self):
        self.other.ready = False
        self.client.receive(self.home, {"tag": "remote", "title": "Garden", "room": "basil",
            "body": "Save?", "url": "./#/room/basil", "approval": {"id": "remote", "kind": "command"},
            "from": {"url": self.other.machine["url"], "name": "Studio"}})
        self.posts[-1][-1]()
        self.other.ready = True
        current = self.note(self.other, "direct")
        self.posts[-1][-1]()
        self.other.machine.update(token="fixture")
        self.client.app.desktop.profile.state = {}
        self.client.sync([self.other.machine])
        self.client.activate(*current, "approve")
        self.finish()
        self.send.assert_called_once_with(self.other.machine, "direct", "approve")
        self.assertFalse(self.client.groups)

    def test_withdrawal_keeps_direct_card_with_matching_suffix(self):
        # The relay uses its own stable prefix. Withdrawal has no from field.
        self.other.ready = False
        self.client.receive(self.home, {"tag": "rl1-check", "title": "Garden", "room": "basil",
            "body": "Save?", "url": "./#/room/basil", "request": True,
            "from": {"url": self.other.machine["url"], "name": "Studio"}})
        self.posts[-1][-1]()
        self.other.ready = True
        direct = self.note(self.other)
        self.posts[-1][-1]()
        self.client.withdraw("", "rl1-check")
        self.assertEqual(tuple(self.client.groups[direct[0]]), ("check",))
        self.client.activate(*direct, "approve")
        self.finish()
        self.send.assert_called_once_with(self.other.machine, "check", "approve")
        self.assertFalse(self.client.groups)

    def test_forwarded_notifications_never_offer_decisions(self):
        self.assertEqual(module.card_actions(dict(room="garden", body="Save…", reply=True, request=True)),
                         {"Open": "#/room/garden"})
        self.other.refused = False
        note = {"tag": "a", "room": "basil", "title": "Garden", "body": "Save?",
                "url": "./#/room/basil", "approval": {"id": "a", "kind": "command"},
                "from": {"url": self.other.machine["url"], "name": "Studio"}}
        self.client.receive(self.home, note)
        self.assertFalse(self.posts)
        self.other.ready = False
        self.client.receive(self.home, note)
        self.assertEqual(module.card_actions(self.posts[-1][2]), {"Open": "#/room/basil"})
        # This replay enumerates only the relay's own outstanding requests.
        self.home.connection = object()
        self.client.replayed(self.home)
        self.client.activate(*self.posts[-1][:2], "approve")
        self.navigate.assert_called_once_with("#/room/basil", self.other.machine["url"])
        self.send.assert_not_called()

    def test_locked_reply_moves_to_original_draft(self):
        self.unlocked = False
        self.client.receive(self.home, {"tag": "done", "room": "basil", "title": "Garden",
                                        "body": "Done", "url": "./#/room/basil", "reply": True})
        self.client.app.desktop.prompt_reply.side_effect = lambda _, accept: accept("Keep this")
        self.client.activate(*self.posts[-1][:2], "reply")
        self.finish()
        self.client.app.desktop.retry_reply.assert_called_once_with("Keep this", "basil", "")

    def test_home_suffix_with_a_specific_machine_survives_cold_tap(self):
        note = dict(room="basil", body="Ready", url="./#/room/basil/home")
        self.assertEqual(module.card_actions(note)["Open"], "#/room/basil/home")
        arg = Mock()
        source = self.other.machine["url"]
        arg.get_string.return_value = json.dumps([source, "basil", "no-card", "expired"])
        self.client.open_notice(None, arg)
        self.navigate.assert_called_once_with("#/room/basil/home", source)

    def test_double_tap_while_first_answer_is_in_flight(self):
        key = self.note(self.home)
        self.client.activate(*key, "approve")
        self.client.activate(*key, "deny")
        self.finish()
        self.send.assert_called_once_with(self.home.machine, "check", "approve")

    def test_late_success_does_not_dismiss_changed_request(self):
        old = self.note(self.home)
        self.client.activate(*old, "approve")
        self.work.pop(0)()
        current = self.note(self.home)
        self.finish()
        self.assertIn(current[0], self.client.groups)
        self.client.activate(*old, "deny")
        self.finish()
        self.send.assert_called_once()

    def test_delayed_confirmation_cannot_approve_an_older_card(self):
        old = self.note(self.home)
        self.client.activate(*old, "approve")
        self.note(self.home, "new")
        self.finish()
        self.send.assert_not_called()
        self.client.withdraw("", "new")
        self.client.activate(*old, "approve")
        self.finish()
        self.send.assert_not_called()
        self.client.activate(*self.posts[-1][:2], "approve")
        self.finish()
        self.send.assert_called_once_with(self.home.machine, "check", "approve")

    def test_signed_out_during_unlock_never_navigates_or_sends(self):
        key = self.note(self.home)
        self.client.activate(*key, "approve")
        self.client.sync([])
        self.finish()
        self.send.assert_not_called()
        self.navigate.assert_not_called()

    def test_locked_can_try_again_after_unlock(self):
        key = self.note(self.home)
        self.unlocked = False
        self.client.activate(*key, "approve")
        self.finish()
        self.send.assert_not_called()
        self.unlocked = True
        self.client.activate(*key, "approve")
        self.finish()
        self.send.assert_called_once()

    def test_machines_never_share_withdrawals_or_actions(self):
        home = self.note(self.home)
        other = self.note(self.other)
        self.client.withdraw("", "check")
        self.client.activate(*home, "approve")
        self.client.activate(other[0], home[1], "deny")
        self.client.activate(*other, "approve")
        self.finish()
        self.send.assert_called_once_with(self.other.machine, "check", "approve")

    def test_approval_must_belong_to_displayed_tag(self):
        key = self.note(self.home, approval="different")
        self.client.activate(*key, "approve")
        self.finish()
        self.send.assert_not_called()

    def test_previous_connection_must_wait_for_replayed_approval(self):
        old = self.note(self.home)
        self.home.connection = object()
        self.client.activate(*old, "approve")
        self.finish()
        self.send.assert_not_called()
        current = self.note(self.home)
        self.client.activate(*current, "approve")
        self.finish()
        self.send.assert_called_once_with(self.home.machine, "check", "approve")

    def test_handshake_deadline_and_unexpected_pong_never_withdraw_a_request(self):
        stream = module.Stream.__new__(module.Stream)
        stream.service = Mock()
        stream.socket = socket = Mock()
        stream.delay, stream.retry, stream.heartbeat = 1, None, 21
        stream.cancel = Mock()
        stream.cancel.is_cancelled.return_value = False
        stream.awaiting = stream.ready = False
        socket.get_state.return_value = module.Soup.WebsocketState.OPEN
        event = Mock()
        event.get_data.return_value = b'{"t":"pong"}'
        stream.receive(socket, module.Soup.WebsocketDataType.TEXT, event)
        stream.service.replayed.assert_not_called()
        with patch.object(module.GLib, "timeout_add_seconds") as later:
            self.assertFalse(stream.ping())
            later.assert_called_once_with(1, stream.start)
        self.assertEqual(stream.delay, 2)
        self.assertIsNone(stream.socket)
        socket.close.assert_called_once()
        socket.send_text.assert_not_called()

    def test_previous_socket_cannot_acknowledge_on_new_stream(self):
        self.note(self.home)
        self.home.connection = object()
        self.posts[-1][-1]()
        self.home.receipt.assert_not_called()

    def test_distinct_chats_do_not_keep_the_same_action_id(self):
        old = self.note(self.home)
        self.client.receive(self.home, {"tag": "check", "room": "herbs", "title": "Herbs", "body": "Save?",
                                       "url": "./#/room/herbs", "approval": {"id": "check", "kind": "command"}})
        self.client.activate(*old, "approve")
        self.finish()
        self.send.assert_not_called()

    def test_failed_reply_after_sign_out_cannot_restore_another_accounts_draft(self):
        self.client.receive(self.home, {"tag": "done-basil", "room": "basil", "title": "Garden", "body": "Done",
                                       "url": "./#/room/basil", "reply": True})
        self.client.app.desktop.prompt_reply.side_effect = lambda _, accept: accept("Plant basil")
        with patch.object(module, "reply", side_effect=OSError):
            self.client.activate(*self.posts[-1][:2], "reply")
            self.work.pop(0)()
            self.client.sync([])
            self.finish()
        self.client.app.desktop.retry_reply.assert_not_called()

    def test_old_acceptance_does_not_acknowledge_the_replacement(self):
        self.note(self.home)
        accepted = self.posts[-1][-1]
        self.note(self.home)
        accepted()
        self.home.receipt.assert_not_called()
        self.posts[-1][-1]()
        self.home.receipt.assert_called_once_with("check")


if __name__ == "__main__":
    unittest.main()
