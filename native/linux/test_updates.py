"""Synthetic release, local streams only. No signing credentials or release downloads."""
from base64 import b64encode
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from urllib.request import Request

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from updates import installer, valid_tag, RELEASE, ReleaseRedirect


class Release(unittest.TestCase):
    def setUp(self):
        key = Ed25519PrivateKey.generate()
        self.key = key
        self.public = b64encode(key.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo))
        self.requests = []
        self.body = b"fictional installer"
        self.manifest = {"version": "1.10.0", "files": {
            kind: {"name": name, "size": len(self.body), "sha256": hashlib.sha256(self.body).hexdigest()}
            for kind, name in (("deb", "crosstalk_1.10.0_all.deb"), ("flatpak", "Crosstalk.flatpak"))
        }}
        self.payload = {entry["name"]: self.body for entry in self.manifest["files"].values()}
        self.sign()

    def sign(self, extra=b""):
        self.payload["apps.json"] = json.dumps(self.manifest).encode()
        sums = "".join(f"{hashlib.sha256(body).hexdigest()}  {name}\n"
                       for name, body in self.payload.items() if not name.startswith("SHA256SUMS")).encode() + extra
        self.payload["SHA256SUMS"] = sums
        self.payload["SHA256SUMS.sig"] = b64encode(self.key.sign(sums)) + b"\n"

    def open(self, request, timeout):
        self.assertFalse(request.has_header("Authorization"))
        name = request.full_url.rsplit("/", 1)[1]
        self.assertEqual(request.full_url, RELEASE + "v0.15.4/" + name)
        self.requests.append(name)
        return io.BytesIO(self.payload[name])

    def attempt(self, kind="deb", current="1.9.9", stop=lambda: False):
        with tempfile.TemporaryDirectory() as folder:
            file, version = installer("v0.15.4", current, Path(folder), stop, kind=kind, keys=(self.public,), opener=self)
            self.assertEqual(version, "1.10.0")
            self.assertEqual(file.name, self.manifest["files"][kind]["name"])
            self.assertEqual(file.read_bytes(), self.body)

    def test_native_versions_are_distinct_from_the_hub_version(self):
        self.attempt()
        self.attempt("flatpak")
        for current in ("1.10.0", "2.0.0", "nightly"):
            with self.assertRaises(ValueError):
                self.attempt(current=current)

    def test_restart_only_when_installed_copy_is_newer(self):
        from updates import newer_installed
        from unittest.mock import patch
        with patch.object(Path, "read_text", return_value="1.10.0"):
            self.assertTrue(newer_installed("1.9.9"))
            self.assertFalse(newer_installed("1.10.0"))
            self.assertFalse(newer_installed("2.0.0"))

    def test_only_signed_manifests(self):
        for name in ("SHA256SUMS", "SHA256SUMS.sig", "apps.json"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.sign()
                self.payload[name] += b"changed"
                self.attempt()
        self.assertFalse(any(n.endswith(".deb") for n in self.requests))

    def test_wrong_size_hash_paths_and_duplicate_checksums(self):
        self.sign(self.payload["SHA256SUMS"].splitlines(keepends=True)[0])
        with self.assertRaises(ValueError):
            self.attempt()
        item = self.manifest["files"]["deb"]
        for prop, value in (("size", True), ("size", 1), ("size", 100), ("size", 2 ** 40),
                            ("sha256", "0" * 64), ("name", "../malformed.deb")):
            original = item[prop]
            with self.subTest(prop=prop, value=value), self.assertRaises(ValueError):
                item[prop] = value
                self.sign()
                self.attempt()
            item[prop] = original
        self.sign()
        self.payload["Crosstalk.flatpak"] = b"X" * len(self.body)
        with self.assertRaises(ValueError):
            self.attempt("flatpak")

    def test_user_cancellation(self):
        with self.assertRaises(InterruptedError):
            self.attempt(stop=lambda: True)
        self.assertEqual(self.requests, [])

    def test_tag_and_redirects(self):
        for value in (1, None, "", "v1.2", "1.2.3", "v1.2.3\n", "v1.2.3/../other", "v１.2.3"):
            self.assertFalse(valid_tag(value))
        self.assertTrue(valid_tag("v0.15.4"))
        handler = ReleaseRedirect()
        for url in ("http://github.com/a", "https://other.invalid/", "https://user@github.com/"):
            with self.assertRaises(ValueError):
                handler.redirect_request(Request(RELEASE), None, 302, "Found", {}, url)
        target = "https://release-assets.githubusercontent.com/test"
        self.assertEqual(handler.redirect_request(Request(RELEASE), None, 302, "Found", {}, target).full_url, target)
