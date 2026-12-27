"""Standalone storage and origin checks with no live hub, UI, network or session."""
import io
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from protocol import NoRedirect, external, on_hub
from transfers import download, filename, resource

HOME = "https://studio.invalid"
ROOM = HOME + "/api/rooms/garden/uploads/calendar.txt"


class ReviewFiles(unittest.TestCase):
    def test_remote_and_local_navigation_are_distinct(self):
        self.assertTrue(on_hub(HOME, HOME + "/#/room/garden"))
        self.assertTrue(external("https://garden.invalid/herbs"))
        self.assertIsNone(NoRedirect().redirect_request(None, None, 302, "Found", {}, "https://garden.invalid/"))
        for address in ["file:///calendar", "desk:calendar", "data:text/plain,calendar"]:
            self.assertFalse(external(address))
        for address in [ROOM, "https://garden.invalid/", HOME + ":8443/", HOME + "/?q=garden"]:
            self.assertFalse(on_hub(HOME, address))
        with self.assertRaises(ValueError):
            resource([{"url": HOME}], ROOM.replace(HOME, "https://garden.invalid"))

    def test_staged_file_never_uses_a_launcher_suffix(self):
        for label in ("Garden.desktop", "Garden.LNK", "Garden.command"):
            with self.subTest(label=label):
                self.assertNotIn(Path(filename(label)).suffix.lower(), (".desktop", ".lnk", ".command"))
        self.assertEqual(filename("Garden plan.csv"), "Garden plan.csv")
        self.assertEqual(filename("NUL.txt"), "_NUL.txt")
        label = filename("花" * 100 + ".pdf")
        self.assertLess(len(label.encode("utf8")), 240)
        self.assertTrue(label.endswith(".pdf"))

    def test_no_storage_left_on_a_chunked_response(self):
        source = io.BytesIO(b"seasonal notes")
        source.length = None
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder) / "calendar.txt"
            usage = shutil.disk_usage(folder)._replace(free=0)
            with patch("transfers.authorized", return_value=source), patch("shutil.disk_usage", return_value=usage):
                with self.assertRaises(OSError):
                    download({"url": HOME}, ROOM, dest, lambda: False)
                self.assertFalse(dest.exists() and dest.stat().st_size > 0)

    def test_roomy_staging_area_accepts_a_small_file(self):
        source = io.BytesIO(b"seasonal notes")
        source.length = None
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder) / "calendar.txt"
            usage = shutil.disk_usage(folder)._replace(free=1024**3)
            with patch("transfers.authorized", return_value=source), patch("shutil.disk_usage", return_value=usage):
                download({"url": HOME}, ROOM, dest, lambda: False)
                self.assertEqual(dest.read_bytes(), b"seasonal notes")


if __name__ == "__main__":
    unittest.main()


class TransferCases(unittest.TestCase):
    def test_cancelled_upload_and_progress(self):
        from transfers import upload
        machine = {"url": HOME}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "setup.sh"
            path.write_bytes(b"x" * 160000)
            sizes = []
            with patch("transfers.authorized") as send:
                with self.assertRaises(InterruptedError):
                    upload(machine, "garden", path, lambda: True)
                send.assert_not_called()

                def upload_request(machine, url, body, mime):
                    self.assertEqual(b"".join(body), path.read_bytes())
                    return io.BytesIO(b'{"url":"/api/rooms/garden/uploads/setup.sh"}')
                send.side_effect = upload_request
                result = upload(machine, "garden", path, progress=sizes.append)
                self.assertEqual(sizes, [131072, 160000])
                self.assertEqual(result["name"], "setup.sh")
