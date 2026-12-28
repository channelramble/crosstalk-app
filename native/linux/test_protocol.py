import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import threading
import unittest
from urllib.error import HTTPError

from bridge import Bridge, SessionStore
from protocol import decode, external, notification_actions, on_hub, origin, pair, pairing, shape, shortcut

FIXTURES = Path(__file__).resolve().parents[1] / "protocol" / "fixtures"


def example(name):
    return json.loads((FIXTURES / f"{name}.json").read_text())


class Memory:
    value = None

    def read(self):
        return self.value

    def write(self, value):
        self.value = value


class Accessibility(unittest.TestCase):
    def test_other_atspi_roots_must_belong_to_the_app(self):
        from installed import app_nodes
        from unittest.mock import MagicMock, patch

        def app(pid, child):
            root = MagicMock()
            root.get_process_id.return_value = pid
            root.__iter__.return_value = [child]
            return root

        host, web, foreign = MagicMock(), MagicMock(), MagicMock()
        desktop = [app(101, host), app(104, web), app(105, foreign)]
        parents = {104: 103, 103: 101, 105: 1}

        def status(path):
            return f"PPid:\t{parents[int(path.parent.name)]}\n"

        with patch.object(Path, "read_text", status):
            self.assertEqual(list(app_nodes(desktop, 101, False)), [host])
            self.assertEqual(list(app_nodes(desktop, 101, True)), [host, web])
        desktop[-1].clear_cache.assert_not_called()

    def test_focus_sources_belong_to_the_installed_web_document(self):
        from installed import WebFocus
        from types import SimpleNamespace

        class Node:
            def __init__(self, role, parent=None, pid=101):
                self.parent = parent
                self.name = "Crosstalk workspace" if role == "document text" else ""
                self.getRoleName = lambda: role
                self.get_process_id = lambda: pid
                self.clear_cache = lambda: None
                self.children = []

            def __iter__(self):
                return iter(self.children)

        host = Node("document text")
        document = Node("document web", host, 102)
        # The document is missing from GTK's children. Its own children
        # can lag behind a focus change as well.
        source = Node("push button", document, 102)
        other = Node("push button", document, 102)
        document.children.append(other)
        foreign = Node("push button", Node("document web", Node("document text", pid=103)))
        web = WebFocus()
        web.changed(SimpleNamespace(detail1=1, source=source))  # startup
        web.recording = True
        for button in (foreign, Node("push button", host)):
            web.changed(SimpleNamespace(detail1=1, source=button))
        self.assertEqual(web.read(101, [host]), ([host], [], []))
        web.changed(SimpleNamespace(detail1=1, source=source))
        self.assertEqual(web.read(101, [host]), ([host, other, source], [other, source], [source]))
        web.changed(SimpleNamespace(detail1=0, source=source))
        self.assertEqual(web.read(101, [host]), ([host, other], [other], []))
        self.assertEqual(web.read(101, [host, document, other]), ([host, document, other], [other], []))


class Protocol(unittest.TestCase):
    def test_folder_zip(self):
        import tempfile
        import zipfile
        from transfers import pack_folder

        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            source = root / "Garden"
            (source / "notes").mkdir(parents=True)
            (source / "notes" / "basil.txt").write_text("Water every day")
            (source / ".git").mkdir()
            (source / ".git" / "HEAD").write_text("Ignore this")
            pack_folder(source, root / "sample.zip", lambda: False)
            with zipfile.ZipFile(root / "sample.zip") as archive:
                self.assertEqual(archive.namelist(), ["Garden/notes/basil.txt"])
                self.assertEqual(archive.read(archive.namelist()[0]), b"Water every day")
            with self.assertRaises(InterruptedError):
                pack_folder(source, root / "cancel.zip", lambda: True)
            (source / "link").symlink_to(root)
            with self.assertRaises(ValueError):
                pack_folder(source, root / "links.zip", lambda: False)

    def test_release_trees(self):
        import ast
        import tempfile
        import package

        with tempfile.TemporaryDirectory() as scratch:
            for flatpak in (False, True):
                root = Path(scratch) / str(flatpak)
                package.stage(root, flatpak)
                prefix = root if flatpak else root / "usr"
                runtime = prefix / "lib/crosstalk"
                self.assertEqual((runtime / "VERSION").read_text().strip(), package.VERSION)
                self.assertIn("crosstalkNative", (runtime / "legacy.js").read_text())
                for file in (runtime / "linux").glob("*.py"):
                    ast.parse(file.read_text())
                    self.assertFalse(file.stem.startswith("test_"))
                self.assertTrue((prefix / "bin/crosstalk-desktop").stat().st_mode & 0o111)
                self.assertTrue((prefix / "share/icons/hicolor/scalable/apps/app.crosstalk.Linux.svg").is_file())
                self.assertEqual((root / "etc/apparmor.d/usr.bin.crosstalk-desktop").is_file(), not flatpak)
                if not flatpak:
                    control = (root / "DEBIAN/control").read_text()
                    self.assertIn("librsvg2-common", control)
                    self.assertIn("Version: " + package.VERSION, control)
                    self.assertIn("python3-cryptography", control)

    def test_every_example(self):
        # seal.json is for the watch: it isn't a message.
        files = [path for path in FIXTURES.glob("*.json") if path.stem != "seal"]
        self.assertGreaterEqual(len(files), 26)
        for path in files:
            with self.subTest(name=path.name):
                data = decode(path.read_text())
                if path.stem == "future":
                    self.assertIsNone(data)
                else:
                    self.assertEqual(data, example(path.stem))
        self.assertEqual(example("future-chrome")["trailing"][0]["label"], "New feature")

    def test_outlines(self):
        self.assertIn(b'viewBox="0.0 0.0 36.0 24.0"', shape("M1 0L10 6Z", "0 0 36 24"))
        self.assertIn(b'stroke-width="1.8"', shape("M0 0 L2 2 M3 3 l2 1", stroke=True))
        for bad in ('M0 0"/><script>', "M0 0 url(https://hub.invalid)", "M" * 32769, [], None):
            self.assertIsNone(shape(bad))
        for bad in ("0 0 NaN 12", "-2 0 0 0", "0 0 1 1e12", {}, "x"):
            self.assertIsNone(shape("M1 1L2 2", bad))

    def test_shortcuts(self):
        self.assertEqual(shortcut("mod+."), "<Control><Shift>period")
        self.assertEqual(shortcut("mod+shift+u"), "<Control><Shift>i")
        self.assertEqual(shortcut("mod+k"), "<Control>k")
        self.assertEqual(shortcut("mod+shift+["), "<Control><Shift>bracketleft")
        self.assertEqual(shortcut("mod++"), "<Control>plus")
        self.assertIsNone(shortcut("mod+app.quit"))
        self.assertIsNone(shortcut("mod+alt+alt+f"))

    def test_invalid_input(self):
        for raw in ("", "[", "[]", "null", '{"t":"list","rev":true}', '{"t":"alert","buttons":42}',
                    '{"t":"menu","items":null}', '{"t":"session","machines":[2]}'):
            self.assertIsNone(decode(raw))

    def test_origin(self):
        self.assertEqual(origin("https://HUB.invalid:443/"), "https://hub.invalid")
        for host in ("127.0.0.1", "10.1.2.3", "100.95.8.7", "172.31.0.5", "192.168.1.3",
                     "169.254.26.95", "hub.local", "hub", "[::1]", "[fd00::1]"):
            self.assertEqual(origin("http://" + host), "http://" + host)
        for url in ("http://hub.invalid", "http://8.8.8.8", "https://a@b", "http://2130706433",
                    "http://0x7f000001", "http://0177.1", "http://[2001:db8::1]", "file:///tmp",
                    "data:text/plain,Hello", "https://hub.invalid\\@evil.invalid", "http://100.128.0.1"):
            with self.assertRaises(ValueError):
                origin(url)
        for url in ("https://hub.invalid.evil.invalid/", "https://hub.invalid:9443/",
                    "https://hub.invalid/uploads/note", "https://hub.invalid/?query", "https://bad@hub.invalid/"):
            self.assertFalse(on_hub("https://hub.invalid", url))

    def test_links(self):
        for url in ("mailto:demo@example.invalid", "tel:123", "https://hub.invalid/"):
            self.assertTrue(external(url))
        for url in ("javascript:alert()", "file:///", "custom:run", "data:text/plain", "tel:a\nb"):
            self.assertFalse(external(url))
        self.assertEqual(pairing("127.0.0.1:8000", "abcdefgh")[0], "http://127.0.0.1:8000")
        self.assertEqual(pairing("https://hub.invalid/#pair=ABCD-EFGH", ""),
                         pairing("hub.invalid", "abcdefgh"))

    def test_pairing(self):
        requests = []

        class Fake(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                requests.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                self.send_response(200 if len(requests) == 1 else 307)
                self.send_header("Location", "/elsewhere")
                self.end_headers()
                self.wfile.write(b'{"token":"made-up"}')

        with HTTPServer(("127.0.0.1", 0), Fake) as hub:
            thread = threading.Thread(target=hub.serve_forever, daemon=True)
            thread.start()
            home = f"http://127.0.0.1:{hub.server_port}"
            try:
                self.assertEqual(pair(home, "abcd-efgh")["machines"][0]["token"], "made-up")
                with self.assertRaises(HTTPError):
                    pair(home, "abcdefgh")
            finally:
                hub.shutdown()
                thread.join()
        self.assertEqual(len(requests), 2)
        self.assertEqual(requests[0][0], "/api/pair")
        self.assertEqual(requests[0][1]["code"], "ABCD-EFGH")

    def test_keyring_contract(self):
        store = SessionStore(Memory())
        self.assertIsNone(store.load())
        original = example("session")
        store.save(original)
        self.assertEqual(store.load(), original)
        with self.assertRaises(ValueError):
            store.save(original, "https://another.invalid")
        self.assertEqual(store.load(), original)
        store.save(example("signed-out"))
        self.assertIsNone(store.load())

    def test_bound_channel(self):
        client = Bridge(example("session"), "1.0.0", {})
        home = client.home + "/#/room/garden"
        ready = json.dumps(example("ready"))
        self.assertIsNone(client.receive(home, ready))
        self.assertIsNone(client.send(home, example("act")))
        self.assertIsNone(client.receive("https://another.invalid/", client._prefix + ready))
        self.assertIsNone(client.receive(home, client._prefix + json.dumps(example("list"))))
        self.assertEqual(client.receive(home, client._prefix + ready), example("ready"))
        self.assertIsNone(client.send("https://another.invalid/", example("act")))
        self.assertIn("crosstalkNativeReceive", client.send(home, example("act")))
        self.assertIn("window === window.top", client.script())

    def test_approval_actions(self):
        note = {"room": "garden", "approval": {"kind": "command", "id": "made-up", "canAlways": False}}
        self.assertEqual(notification_actions(note), {"Open": "#/room/garden", "Approve": "approve", "Deny": "deny"})
        note["approval"]["kind"] = "question"
        self.assertEqual(notification_actions(note), {"Open": "#/room/garden"})
        self.assertEqual(notification_actions(dict(note, question=True, reply=True)), {"Open": "#/room/garden"})
        self.assertEqual(notification_actions(dict(room="garden", reply=True)), {"Open": "#/room/garden", "Reply": "reply"})
        self.assertEqual(notification_actions(dict(room="garden", title="approve", body="approve")), {"Open": "#/room/garden"})



class Transfers(unittest.TestCase):
    def test_known_routes(self):
        from transfers import filename, resource
        first = {"url": "https://hub.invalid"}
        other = {"url": "https://another.invalid:9443"}
        for path in ("/api/rooms/room/uploads/test.txt", "/api/chats/room/export.md",
                     "/api/rooms/room/folders/photos/trip?file=a%2Fb.jpg", "/api/rooms/room/files?path=%2Fexample"):
            self.assertIs(resource([first, other], other["url"] + path), other)
        link = first["url"] + "/#/room/garden"
        self.assertIsNone(resource([first], link, allow_link=True))
        self.assertEqual(filename("../../\\.profile\u202e"), "_..__.profile_")
        self.assertEqual(filename("..."), "Download")
        for address in (link, link + "?token=bad", first["url"] + "/api/rooms/room/uploads/%2e%2e",
                        first["url"] + "/api/rooms/room/files?path=x&path=y", first["url"] + "/api/health",
                        first["url"] + "/api/rooms/room/uploads/a%2fb", first["url"] + "/api/rooms/room/files?bad=x",
                        "https://hub.invalid:444/api/chats/room/export.md", "https://hub.invalid.evil/api/chats/room/export.md"):
            with self.assertRaises(ValueError, msg=address):
                resource([first, other], address)

    def test_dispatch(self):
        from links import link
        self.assertEqual(link("crosstalk://pair?url=https%3A%2F%2Fhub.invalid#pair=ABCD-EFGH"),
                         ("pair", "https://hub.invalid", "ABCD-EFGH"))
        self.assertEqual(link("crosstalk://room/garden?machine=https%3A%2F%2Fhub.invalid"),
                         ("go", "#/room/garden", "https://hub.invalid"))
        for bad in ("crosstalk://room/../bad", "crosstalk://room/garden?token=bad", "crosstalk://room/garden#pair=ABCDEFGH",
                    "crosstalk://pair?url=https%3A%2F%2Fhub.invalid%2Fbad#pair=ABCDEFGH"):
            with self.assertRaises(ValueError):
                link(bad)

    def test_download(self):
        import tempfile
        from transfers import download
        requests = []

        class Fake(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_GET(self):
                requests.append((self.path, self.headers.get("Authorization")))
                self.send_response(200 if len(requests) == 1 else 302)
                self.send_header("Location", "/not-a-file")
                self.end_headers()
                self.wfile.write(b"Sample")

        with HTTPServer(("127.0.0.1", 0), Fake) as hub, tempfile.TemporaryDirectory() as folder:
            thread = threading.Thread(target=hub.serve_forever, daemon=True)
            thread.start()
            machine = {"url": f"http://127.0.0.1:{hub.server_port}", "token": "example-only"}
            url = machine["url"] + "/api/chats/room/export.md"
            try:
                file = Path(folder) / "draft"
                download(machine, url, file, lambda: False)
                self.assertEqual(file.read_bytes(), b"Sample")
                with self.assertRaises(HTTPError):
                    download(machine, url, Path(folder) / "other", lambda: False)
            finally:
                hub.shutdown()
                thread.join()
            self.assertEqual(requests, [("/api/chats/room/export.md", "Bearer example-only")] * 2)


if __name__ == "__main__":
    unittest.main()
