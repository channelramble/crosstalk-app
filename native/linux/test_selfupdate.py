"""The app's own updates: a made-up release, a made-up package and a made-up app in it. No downloads."""
from base64 import b64encode
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import textwrap
import time
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

try:
    from gi.repository import GLib
except ImportError:
    # The rules can be checked without GTK too.
    from types import ModuleType, SimpleNamespace
    GLib = SimpleNamespace(idle_add=lambda call, *args: call(*args), timeout_add_seconds=lambda *_: 1)
    sys.modules["gi"], sys.modules["gi.repository"] = ModuleType("gi"), ModuleType("gi.repository")
    sys.modules["gi.repository"].GLib = GLib

import selfupdate
import start

HERE = Path(__file__).resolve().parent
# What the made-up app does: it writes down which version ran, and says that it's up unless it's a broken one.
APP = """
    from pathlib import Path
    import json, os, sys, time
    import helper, start
    VERSION = (Path(__file__).resolve().parents[1] / "VERSION").read_text().strip()
    def main():
        with open(os.environ["RAN"], "a") as log:
            log.write(VERSION + " " + helper.NAME + "\\n")
        if helper.NAME == "broken":
            raise RuntimeError("doesn't start")
        if helper.NAME == "stuck":
            time.sleep(60)
        folder = start.versions()
        if start.read_state(folder).get("trying") == VERSION:
            start.write_state(folder, trying=None)
        return 7
"""


def package(number, name="good", needs=1, extra=()):
    """A Debian package as dpkg-deb lays it out."""
    files = {"usr/lib/crosstalk/linux/app.py": textwrap.dedent(APP), "usr/lib/crosstalk/linux/helper.py": f"NAME = {name!r}\n",
             "usr/lib/crosstalk/linux/style.css": "a {}", "usr/lib/crosstalk/VERSION": number + "\n",
             "usr/lib/crosstalk/NEEDS": f"{needs}\n", "usr/bin/crosstalk-desktop": "#!", **dict(extra)}
    tar = io.BytesIO()
    with tarfile.open(fileobj=tar, mode="w:xz") as archive:
        for path, text in files.items():
            entry = tarfile.TarInfo("./" + path)
            entry.size = len(text.encode())
            archive.addfile(entry, io.BytesIO(text.encode()))
    out = b"!<arch>\n"
    for member, body in (("debian-binary", b"2.0\n"), ("control.tar.xz", b"odd"), ("data.tar.xz", tar.getvalue())):
        out += f"{member:<16}{0:<12}{0:<6}{0:<6}{'100644':<8}{len(body):<10}`\n".encode() + body + b"\n" * (len(body) % 2)
    return out


class Case(unittest.TestCase):
    def setUp(self):
        self.key = Ed25519PrivateKey.generate()
        self.public = b64encode(self.key.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)).decode()
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.folder = self.root / "data/crosstalk/app"
        self.base = self.root / "usr/lib/crosstalk"
        (self.base / "linux").mkdir(parents=True)
        for name in ("start.py", "updates.py"):
            shutil.copy(HERE / name, self.base / "linux")
        (self.base / "linux/app.py").write_text(textwrap.dedent(APP))
        (self.base / "linux/helper.py").write_text("NAME = 'installed'\n")
        (self.base / "VERSION").write_text("1.0.0\n")
        (self.base / "NEEDS").write_text("1\n")
        self.log = self.root / "ran"

    def release(self, raw, number):
        name = f"crosstalk_{number}_all.deb"
        manifest = json.dumps({"version": number, "files": {"deb": {
            "name": name, "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}}}).encode()
        sums = "".join(f"{hashlib.sha256(body).hexdigest()}  {file}\n" for file, body in ((name, raw), ("apps.json", manifest))).encode()
        return {name: raw, "apps.json": manifest, "SHA256SUMS": sums, "SHA256SUMS.sig": b64encode(self.key.sign(sums))}

    def have(self, number, name="good", **more):
        place = self.folder / number
        place.mkdir(parents=True)
        for file, body in self.release(package(number, name, **more), number).items():
            (place / file).write_bytes(body)

    def launch(self, patience=5):
        self.log.unlink(missing_ok=True)
        result = subprocess.run([sys.executable, "-B", "-c", textwrap.dedent(f"""
            import sys
            sys.path.insert(0, {str(self.base / "linux")!r})
            from start import main
            sys.exit(main(keys=({self.public!r},), patience={patience}))""")],
            env={"RAN": str(self.log), "XDG_DATA_HOME": str(self.root / "data"), "HOME": str(self.root),
                 "PYTHONPATH": os.pathsep.join(p for p in sys.path if p.endswith("-packages"))},
            capture_output=True, text=True, timeout=30)
        self.assertTrue(self.log.exists(), result.stderr)
        return result.returncode, self.log.read_text().split("\n")[:-1]


class Start(Case):
    def test_the_installed_app_runs_when_there_is_nothing_else(self):
        self.assertEqual(self.launch(), (7, ["1.0.0 installed"]))

    def test_a_newer_signed_version_runs_from_its_package(self):
        self.have("1.10.0")
        start.write_state(self.folder, use="1.10.0")
        self.assertEqual(self.launch(), (7, ["1.10.0 good"]))
        self.assertEqual((self.folder / "1.10.0/linux/style.css").read_text(), "a {}")
        self.assertEqual(list((self.folder / "1.10.0").rglob("*.py")), [], "No code may lie there to be run")

    def test_nothing_changed_by_another_program_runs(self):
        for name in ("SHA256SUMS", "SHA256SUMS.sig", "crosstalk_1.10.0_all.deb"):
            with self.subTest(name=name):
                shutil.rmtree(self.folder, ignore_errors=True)
                self.have("1.10.0")
                start.write_state(self.folder, use="1.10.0")
                file = self.folder / "1.10.0" / name
                raw = bytearray(file.read_bytes())
                raw[len(raw) // 2] ^= 1
                file.write_bytes(raw)
                self.assertEqual(self.launch(), (7, ["1.0.0 installed"]))

    def test_a_signed_package_under_another_number_does_not_run(self):
        self.have("1.10.0")
        (self.folder / "1.10.0").rename(self.folder / "1.11.0")
        start.write_state(self.folder, use="1.11.0")
        self.assertEqual(self.launch(), (7, ["1.0.0 installed"]))

    def test_an_installed_package_that_caught_up_goes_first(self):
        self.have("1.10.0")
        start.write_state(self.folder, use="1.10.0")
        (self.base / "VERSION").write_text("1.10.0\n")
        self.assertEqual(self.launch(), (7, ["1.10.0 installed"]))

    def test_one_that_needs_a_newer_package_around_it_waits_for_that(self):
        self.have("1.10.0", needs=2)
        start.write_state(self.folder, use="1.10.0")
        self.assertEqual(self.launch(), (7, ["1.0.0 installed"]))

    def test_odd_state(self):
        for text in ("", "[]", "{", '{"use": 5}', '{"use": "../../x"}', '{"use": "9.9.9"}', '{"trying": "1.10.0"}'):
            with self.subTest(text=text):
                self.folder.mkdir(parents=True, exist_ok=True)
                (self.folder / "state.json").write_text(text)
                self.assertEqual(self.launch(), (7, ["1.0.0 installed"]))

    def test_the_first_start_of_a_new_version(self):
        self.have("1.10.0")
        start.write_state(self.folder, use="1.10.0", trying="1.10.0", tag="v0.20.0")
        self.assertEqual(self.launch(), (7, ["1.10.0 good"]))
        self.assertNotIn("trying", start.read_state(self.folder))

    def test_one_that_does_not_start_is_replaced_by_the_one_before(self):
        self.have("1.10.0")
        for name in ("broken", "stuck"):
            with self.subTest(name=name):
                shutil.rmtree(self.folder / "1.11.0", ignore_errors=True)
                self.have("1.11.0", name)
                start.write_state(self.folder, use="1.11.0", before="1.10.0", trying="1.11.0", tag="v0.20.0")
                self.assertEqual(self.launch(patience=2), (7, ["1.11.0 " + name, "1.10.0 good"]))
                state = start.read_state(self.folder)
                self.assertEqual((state.get("use"), state.get("failed"), state.get("broke"), state.get("trying")),
                                 ("1.10.0", "v0.20.0", "1.11.0", None))
        start.write_state(self.folder, use="1.11.0", before=None, trying="1.11.0", tag="v0.20.0")
        self.assertEqual(self.launch(patience=2), (7, ["1.11.0 stuck", "1.0.0 installed"]))

    def test_one_that_went_missing_is_told_about_too(self):
        self.have("1.10.0")
        start.write_state(self.folder, use="1.11.0", before="1.10.0", trying="1.11.0", tag="v0.20.0")
        self.assertEqual(self.launch(), (7, ["1.10.0 good"]))
        self.assertEqual(start.read_state(self.folder), {"use": "1.10.0", "failed": "v0.20.0", "broke": "1.11.0"})
        # The package has caught up with it: nothing went wrong.
        start.write_state(self.folder, use="0.9.0", before=None, trying="0.9.0", failed=None, broke=None)
        self.assertEqual(self.launch(), (7, ["1.0.0 installed"]))
        self.assertEqual(start.read_state(self.folder), {})


class Desk:
    """The app around it: what it was told, and whether anyone uses it."""
    def __init__(self):
        self.told, self.quits, self.idle, self.works = [], [], True, False

    def tell_update(self, words):
        self.told.append(words)

    def out_of_use(self, seconds):
        return self.idle

    def busy(self, answer):
        answer(self.works)

    def quit(self, restart):
        self.quits.append(restart)


class App(Case):
    def setUp(self):
        super().setUp()
        self.desk = Desk()
        for target, name, value in ((start, "BASE", self.base), (GLib, "idle_add", lambda call, *args: call(*args)),
                                    (GLib, "timeout_add_seconds", lambda *_: 1)):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.payload = self.release(package("1.10.0"), "1.10.0")
        self.asked = []
        self.own = self.app()

    def app(self, running="1.0.0"):
        return selfupdate.SelfUpdate(self.desk, running, self.folder, (self.public,), self)

    def open(self, request, timeout):
        self.asked.append(request.full_url.rsplit("/", 1)[1])
        return io.BytesIO(self.payload[self.asked[-1]])

    def settle(self, own=None):
        end = time.monotonic() + 10
        while (own or self.own).step == "getting" and time.monotonic() < end:
            time.sleep(.01)
        return (own or self.own).step

    def test_it_comes_by_itself_and_waits_for_a_quiet_moment(self):
        self.own.offered("v0.20.0", now=False)
        self.assertEqual(self.settle(), "ready")
        self.assertEqual(self.own.message(), {"t": "update", "step": "ready", "version": "1.10.0", "auto": True})
        self.assertEqual(self.desk.told[0]["step"], "getting")
        self.assertIn(99, [words.get("percent") for words in self.desk.told])
        self.desk.idle = False
        self.assertTrue(self.own.look())
        self.desk.idle, self.desk.works = True, True
        self.own.look()
        self.assertEqual(self.desk.quits, [])
        self.desk.works = False
        self.own.look()
        self.assertEqual((self.desk.quits, self.own.step), ([True], "installing"))
        self.own.ended()
        self.assertEqual(self.launch(), (7, ["1.10.0 good"]))

    def test_asked_for_it_goes_in_right_away_unless_the_person_stays(self):
        self.own.offered("v0.20.0", now=True)
        self.assertEqual(self.settle(), "installing")
        self.assertEqual(self.desk.quits, [True])
        self.own.kept_open()
        self.assertEqual(self.own.step, "ready")
        self.assertNotIn("use", start.read_state(self.folder))

    def test_switched_off_nothing_comes_by_itself(self):
        self.own.switch(False)
        self.own.offered("v0.20.0", now=False)
        self.assertEqual((self.own.step, self.asked, self.own.message()["auto"]), ("none", [], False))
        self.own.switch(True)
        self.assertEqual(self.settle(), "ready")
        self.own.switch(False)
        self.assertFalse(self.own.look())
        self.own.ended()
        self.assertNotIn("use", start.read_state(self.folder), "Only what the person let it do")

    def test_quitting_puts_it_in(self):
        self.own.offered("v0.20.0", now=False)
        self.settle()
        self.own.ended()
        self.assertEqual(self.launch(), (7, ["1.10.0 good"]))

    def test_a_download_that_is_not_right_changes_nothing(self):
        for name in self.payload:
            with self.subTest(name=name):
                whole = self.payload[name]
                self.payload[name] = whole[:-9] + b"changed!!"
                own = self.app()
                own.offered("v0.20.0", now=True)
                self.assertEqual(self.settle(own), "failed")
                self.assertIn("connection", own.message()["why"])
                self.assertEqual(self.desk.quits, [])
                self.payload[name] = whole
        self.assertEqual([p.name for p in self.folder.iterdir()], [])

    def test_one_changed_after_it_was_fetched_does_not_go_in(self):
        self.own.offered("v0.20.0", now=False)
        self.settle()
        with (self.folder / "1.10.0/crosstalk_1.10.0_all.deb").open("ab") as file:
            file.write(b"more")
        self.own.install()
        self.assertEqual((self.own.step, self.desk.quits), ("failed", []))

    def test_one_that_needs_more_goes_through_the_software_manager(self):
        self.payload = self.release(package("1.10.0", needs=2), "1.10.0")
        self.own.offered("v0.20.0", now=False)
        self.assertEqual(self.settle(), "failed")
        self.assertIn("software manager", self.own.message()["why"])
        opened = []

        class Files:
            def update(self, tag, running):
                opened.append((tag, running))

        class Window:
            files = Files()
        self.own.offered("v0.20.0", now=True, window=Window())
        self.assertEqual(opened, [("v0.20.0", "1.0.0")])

    def test_one_that_did_not_start_is_told_about_once_and_not_tried_again(self):
        self.have("1.10.0", "broken")
        start.write_state(self.folder, use="1.10.0", trying="1.10.0", tag="v0.20.0")
        self.launch(patience=2)
        self.own.launched()
        self.assertEqual((self.own.step, self.own.version), ("failed", "1.10.0"))
        self.own.up()
        self.assertEqual([p.name for p in self.folder.iterdir() if p.is_dir()], [])
        again = self.app()
        again.launched()
        self.assertEqual(again.step, "none")
        again.offered("v0.20.0", now=False)
        self.assertEqual((again.step, self.asked), ("none", []))
        again.offered("v0.20.0", now=True)
        self.assertEqual(self.settle(again), "installing")

    def test_the_new_version_tidies_up(self):
        self.have("1.9.0")
        self.have("1.10.0")
        (self.folder / "new-left").mkdir()
        start.write_state(self.folder, use="1.10.0", before="1.9.0", trying="1.10.0")
        self.app("1.10.0").up()
        self.assertEqual([p.name for p in self.folder.iterdir() if p.is_dir()], ["1.10.0"])
        self.assertEqual(start.read_state(self.folder), {"use": "1.10.0"})

    def test_an_installed_package_that_caught_up_clears_the_rest(self):
        self.have("1.10.0")
        start.write_state(self.folder, use="1.10.0")
        self.app("1.11.0").up()
        self.assertEqual([p.name for p in self.folder.iterdir()], ["state.json"])


if __name__ == "__main__":
    unittest.main()
