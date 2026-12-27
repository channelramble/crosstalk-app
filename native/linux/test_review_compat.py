"""Only synthetic JSON frames. No desktop, running hub or keyring needed."""
import json
from pathlib import Path
import unittest

from bridge import Bridge
from protocol import decode, MAX_FRAME


def fixture(name):
    return (Path(__file__).resolve().parents[1] / "protocol" / "fixtures" / (name + ".json")).read_text()


class Compatibility(unittest.TestCase):
    def test_unsent_reply_never_enters_page_or_another_account(self):
        from bridge import SessionStore
        from test_protocol import Memory
        store = SessionStore(Memory())
        first = json.loads(fixture("session"))
        store.save(first)
        record = dict(origin=first["machines"][0]["url"], text="Plant basil", room="garden", id="copy")
        self.assertEqual(store.replies(add=record), [record])
        self.assertEqual(store.load(), first)
        store.save(first)
        self.assertEqual(store.replies(), [record])
        self.assertIsNone(decode('{"t":"composed","id":"copy","ok":1}'))
        self.assertTrue(decode('{"t":"composed","id":"copy","ok":true}')["ok"])
        self.assertFalse(store.replies(remove="copy"))
        store.replies(add=record)
        store.save({"t":"session","machines":[]})
        self.assertFalse(store.replies(add=record))
        self.assertIsNone(store.load())

    def test_supported_previews_and_settings_rows(self):
        bridge = Bridge(json.loads(fixture("session")), "1", {})
        self.assertIn("png", bridge.host["previews"])
        self.assertNotIn("sh", bridge.host["previews"])
        self.assertNotIn("pdf", bridge.host["previews"])
        row = {"act": "desktop", "label": "Desktop preferences", "about": "notifications"}
        frame = {"t": "settings", "items": [row]}
        self.assertEqual(decode(json.dumps(frame)), frame)
        row["on"] = "no"
        self.assertIsNone(decode(json.dumps(frame)))
        self.assertIsNone(decode(json.dumps(dict(json.loads(fixture("connection")), room=[]))))
        self.assertIsNone(decode(json.dumps(dict(json.loads(fixture("compose")), id=5))))

    def test_unknown_and_legacy(self):
        bridge = Bridge(json.loads(fixture("session")), "1", {})
        def deliver(raw):
            return bridge.receive(bridge.home, bridge._prefix + raw)
        bridge.legacy = True
        self.assertIsNone(deliver(fixture("list")))
        self.assertIsNotNone(deliver(fixture("session")))
        self.assertIsNotNone(deliver(fixture("ready")))
        self.assertFalse(bridge.legacy)
        self.assertIsNone(deliver(fixture("future")))
        self.assertEqual(deliver(fixture("future-chrome"))["trailing"][0]["label"], "New feature")

    def test_malformed_input_does_not_poison_subsequent_valid_messages(self):
        for frame in ('{"t":"ready","web":"1","web":"2"}', '{"t":"ready","web":"\\ud800"}',
                      '{"t":"badge","count":99999999999999999999}', '{"t":"seen","tag":"n","machine":[]}',
                      '{"t":"window","url":"#/rooms","machine":[]}', '{"t":"setting","act":"preferences","value":{}}',
                      '{"t":"ready","web":"1","unknown":NaN}', '{"t":"state","active":true,"insets":{}}',
                      '{"t":"ready","web":"1"}' + " " * MAX_FRAME, "[" * 2000 + "]" * 2000):
            with self.subTest(frame=frame[:60]):
                self.assertIsNone(decode(frame))
                self.assertIsNotNone(decode(fixture("list")))

    def test_duplicate_buttons_and_invalid_chat_destination(self):
        alert = json.loads(fixture("alert"))
        alert["buttons"] *= 2
        self.assertIsNone(decode(json.dumps(alert)))
        chats = json.loads(fixture("list"))
        chats["sections"][0]["rows"][0]["room"] = ["bad"]
        self.assertIsNone(decode(json.dumps(chats)))
