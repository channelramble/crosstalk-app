"""Only use a Linux package whose manifest and bytes match a signed release."""
from __future__ import annotations

from base64 import b64decode
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_der_public_key

KIND = "flatpak" if Path("/.flatpak-info").exists() else "deb"
# Public keys for SHA256SUMS.sig, in sync with hub/src/selfUpdate.ts.
KEYS = ("MCowBQYDK2VwAyEATsmjDiyf6XOvgvjT6pLBZPL6AuyohLDMFRG8cIEuVHI=",)
RELEASE = "https://github.com/channelramble/crosstalk-app/releases/download/"
HOSTS = {"github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com",
         "github-releases.githubusercontent.com"}
VERSION = r"[0-9]+\.[0-9]+\.[0-9]+"


def valid_tag(tag):
    return isinstance(tag, str) and len(tag) <= 64 and re.fullmatch("v" + VERSION, tag) is not None


class ReleaseRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        dest = urlsplit(newurl)
        if dest.scheme != "https" or dest.netloc not in HOSTS:
            raise ValueError("Unexpected release redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def check_signature(sums, signature, keys):
    signature = b64decode(signature.strip(), validate=True)
    for key in keys:
        public = load_der_public_key(b64decode(key, validate=True))
        if isinstance(public, Ed25519PublicKey):
            try:
                public.verify(signature, sums)
                return
            except InvalidSignature:
                continue
    raise ValueError("Unknown release signature")


def checksum(sums, name):
    matches = re.findall(r"^([0-9a-f]{64}) [ *]" + re.escape(name) + r"$", sums.decode(), re.M)
    if len(matches) != 1:
        raise ValueError("Missing or duplicate release checksum")
    return matches[0]


def version(number):
    if not isinstance(number, str) or len(number) > 64 or not re.fullmatch(VERSION, number):
        raise ValueError("Unknown version")
    return tuple(map(int, number.split(".")))


def newer_installed(running):
    """The person's software manager put a newer package in while this version runs."""
    try:
        from start import BASE
        return version((BASE / "VERSION").read_text().strip()) > version(running)
    except (OSError, ValueError):
        return False


def installer(tag, installed, directory, cancelled, *, kind=KIND, keys=KEYS, opener=None, progress=None):
    """No session, hub URL, supplied path or auth header participates in this download.

    The signed list stays beside the package, so its next reader can check it again."""
    if not valid_tag(tag):
        raise ValueError("Invalid release tag")
    base = RELEASE + tag + "/"
    reader = opener or build_opener(ReleaseRedirect())

    def fetch(name, limit):
        if cancelled():
            raise InterruptedError
        with reader.open(Request(base + name), timeout=30) as stream:
            data = stream.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Release metadata is too large")
        return data

    sums = fetch("SHA256SUMS", 256 * 1024)
    signature = fetch("SHA256SUMS.sig", 1024)
    check_signature(sums, signature, keys)
    raw = fetch("apps.json", 1024 * 1024)
    if checksum(sums, "apps.json") != hashlib.sha256(raw).hexdigest():
        raise ValueError("Invalid release metadata checksum")
    manifest = json.loads(raw)
    if not isinstance(manifest, dict) or version(manifest.get("version")) <= version(installed):
        raise ValueError("This release has no newer app")
    name = {"deb": f"crosstalk_{manifest['version']}_all.deb", "flatpak": "Crosstalk.flatpak"}[kind]
    files = manifest.get("files")
    item = files.get(kind) if isinstance(files, dict) else None
    if not isinstance(item, dict) or item.get("name") != name:
        raise ValueError("Missing Linux installer")
    size = item.get("size")
    digest = checksum(sums, name)
    if type(size) is not int or not 0 < size <= 512 * 1024 ** 2 or item.get("sha256") != digest:
        raise ValueError("Invalid installer metadata")
    result = directory / name
    actual = hashlib.sha256()
    with reader.open(Request(base + name), timeout=60) as stream, result.open("xb") as sink:
        while not cancelled():
            block = stream.read(128 * 1024)
            if not block:
                break
            if sink.tell() + len(block) > size:
                raise ValueError("Unexpected download size")
            actual.update(block)
            sink.write(block)
            if progress:
                progress(sink.tell() * 100 // size)
        if cancelled():
            raise InterruptedError
        if sink.tell() != size or actual.hexdigest() != digest:
            raise ValueError("Invalid installer checksum")
    (directory / "SHA256SUMS").write_bytes(sums)
    (directory / "SHA256SUMS.sig").write_bytes(signature)
    return result, manifest["version"]
