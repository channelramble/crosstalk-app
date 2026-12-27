"""Validate paired resource URLs before adding any authentication."""
from __future__ import annotations

import json
import re
import shutil
import unicodedata
import urllib.request
from urllib.parse import parse_qsl, quote, unquote, urlsplit

from protocol import NoRedirect, origin


def filename(label):
    cleaned = "".join("_" if c in '/\\:*?"<>|' or unicodedata.category(c).startswith("C") else c for c in label)
    # Keep the true suffix visible. Never stage a desktop launcher as a shortcut.
    name = cleaned.rstrip(". ").encode("utf8")[-220:].decode("utf8", "ignore").lstrip(". ") or "Download"
    if re.match(r"^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)", name, re.I):
        name = "_" + name
    if name.lower().endswith((".desktop", ".command", ".lnk", ".url")):
        name += ".download"
    return name


def resource(machines, address, *, allow_link=False):
    """Return the owning machine, or None for a public chat link."""
    if len(address) > 8192 or re.search(r"%(?![a-f0-9A-F]{2})", address):
        raise ValueError("Invalid URL")
    owner = origin(address)
    machine = next((m for m in machines if m["url"] == owner), None)
    if not machine:
        raise ValueError("Unknown machine")
    url = urlsplit(address)
    if allow_link and not url.query and url.path == "/" and re.fullmatch(r"/room/[A-Za-z0-9_-]+(?:/home)?", url.fragment):
        return None
    segments = [unquote(p, errors="strict") for p in url.path[1:].split("/")]
    if (url.fragment or not url.path.startswith("/") or any(
            part in ("", ".", "..") or re.search(r"[/\\\x00-\x1f\x7f]", part) for part in segments)
            or len(segments) < 4 or segments[0] != "api" or not re.fullmatch("[A-Za-z0-9_-]+", segments[2])):
        raise ValueError("Invalid resource")
    query = parse_qsl(url.query, keep_blank_values=True, strict_parsing=True, max_num_fields=1, errors="strict") if url.query else []
    if query and (not query[0][1] or re.search(r"[\x00-\x1f\x7f]", query[0][1])):
        raise ValueError("Invalid file")
    field = query[0][0] if query else None
    if (segments[1], len(segments), segments[3], field) not in {
        ("chats", 4, "export.md", None), ("rooms", 5, "uploads", None),
        ("rooms", 4, "files", "path"), ("rooms", 6, "folders", "file"),
    }:
        raise ValueError("Unknown resource")
    return machine


def authorized(machine, address, body=None, content_type="application/json"):
    if origin(address) != machine["url"]:
        raise ValueError("Wrong machine")
    request = urllib.request.Request(address, body, {
        "Authorization": "Bearer " + machine["token"], "Content-Type": content_type,
    })
    return urllib.request.build_opener(NoRedirect()).open(request, timeout=30)


def answer(machine, approval_id, decision):
    if not re.fullmatch("[A-Za-z0-9_-]+", approval_id) or decision not in ("approve", "deny"):
        raise ValueError("Invalid decision")
    body = json.dumps({"decision": decision}).encode()
    with authorized(machine, machine["url"] + "/api/approvals/" + quote(approval_id, safe=""), body):
        return True


def download(machine, address, destination, cancelled, progress=lambda _: None):
    resource([machine], address)
    if cancelled():
        raise InterruptedError
    with authorized(machine, address) as source, destination.open("xb") as sink:
        while not cancelled():
            block = source.read(128 * 1024)
            if cancelled():  # A sign-out can happen while read() is blocked.
                raise InterruptedError
            if not block:
                if source.length:
                    raise OSError("Incomplete download")
                return
            # Runtime directories are often small tmpfs volumes. Check what arrives
            # even when there is no Content-Length or the response was compressed.
            if shutil.disk_usage(destination.parent).free < len(block) + 64 * 1024**2:
                raise OSError("Not enough free space for the download")
            sink.write(block)
            progress(sink.tell())
        raise InterruptedError


def upload(machine, room, file, cancelled=lambda: False, progress=lambda _: None):
    if not re.fullmatch("[A-Za-z0-9_-]+", room) or not file.is_file():
        raise ValueError("Invalid upload")
    name = filename(file.name)
    route = "/api/rooms/" + room + "/uploads"
    def chunks(stream):
        while not cancelled():
            data = stream.read(128 * 1024)
            if not data:
                return
            yield data
            progress(stream.tell())
        raise InterruptedError

    if cancelled():
        raise InterruptedError
    with file.open("rb") as stream:
        with authorized(machine, machine["url"] + route + "?name=" + quote(name, safe=""),
                        chunks(stream), "application/octet-stream") as response:
            saved = json.loads(response.read(65536))
    path = saved.get("url") if isinstance(saved, dict) else None
    if not isinstance(path, str) or not path.startswith(route + "/"):
        raise ValueError("The machine returned a file outside this chat.")
    resource([machine], machine["url"] + path)
    return {"name": name, "url": path}


def reply(machine, room, text):
    if not re.fullmatch("[A-Za-z0-9_-]+", room) or not text.strip():
        raise ValueError("Invalid reply")
    body = json.dumps({"text": text, "attachments": []}).encode()
    with authorized(machine, machine["url"] + "/api/rooms/" + room + "/messages", body):
        return True


def pack_folder(directory, target, cancelled):
    """Archive a user-selected tree without following links or reading device files."""
    import os
    import stat
    import zipfile

    def add(parent, parts):
        nonlocal count
        if len(parts) > 39 or not parts[-1] or len(parts[-1]) > 200 or "\\" in parts[-1]:
            raise ValueError("Unsupported folder path")
        with os.scandir(parent) as entries:
            for entry in entries:
                if cancelled():
                    raise InterruptedError
                name = entry.name
                if name in {".DS_Store", "Thumbs.db", "desktop.ini"}:
                    continue
                if len(name) > 200 or re.search(r"[\\\x00-\x1f]", name):
                    raise ValueError("Unsupported file name")
                if entry.is_dir(follow_symlinks=False):
                    if name in {".git", "node_modules"}:
                        continue
                    child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
                    try:
                        add(child, parts + [name])
                    finally:
                        os.close(child)
                    continue
                if not entry.is_file(follow_symlinks=False):
                    raise ValueError("The selected folder contains links or special files")
                fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
                with os.fdopen(fd, "rb") as source:
                    if not stat.S_ISREG(os.fstat(fd).st_mode):
                        raise ValueError("Not a file")
                    with archive.open("/".join(parts + [name]), "w", force_zip64=True) as sink:
                        while block := source.read(128 * 1024):
                            if cancelled():
                                raise InterruptedError
                            sink.write(block)
                    count += 1

    count = 0
    root = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        with zipfile.ZipFile(target, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
            add(root, [directory.name])
            if not count:
                raise ValueError("The folder has no files to attach")
    finally:
        os.close(root)
