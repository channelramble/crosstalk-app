"""Starts the newest Crosstalk there is: this package's, or one the app got by itself.

A version the app got lies in the person's data folder, where every program of theirs can write. This launcher may use
user namespaces that others may not, so it never runs code from loose files there: at every start it checks the signed
package again and runs what's in it from memory. `start` itself always comes from the installed package. A newer app
relies on nothing in it but BASE and `versions`.
"""
from __future__ import annotations

import hashlib
import importlib.abc
import importlib.util
import io
import json
import os
from pathlib import Path
import signal
import sys
import tarfile
import tempfile
import time

from updates import KEYS, check_signature, checksum, version

# Where the installed package has its app.
BASE = Path(__file__).resolve().parents[1]
INSIDE = "usr/lib/crosstalk/"
# How long a new version has to come up before the one before it is back.
PATIENCE = 45


def versions():
    """The folder for what the app got by itself, one folder for each version, and state.json."""
    data = os.environ.get("XDG_DATA_HOME", "")
    return (Path(data) if data.startswith("/") else Path.home() / ".local/share") / "crosstalk/app"


def read_state(folder):
    try:
        state = json.loads((folder / "state.json").read_text())
    except (OSError, ValueError):
        return {}
    return state if isinstance(state, dict) else {}


def write_state(folder, **changes):
    """Changed in one step. None takes a word out."""
    state = {k: v for k, v in dict(read_state(folder), **changes).items() if v is not None}
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=folder, mode="w", delete=False) as temp:
        json.dump(state, temp)
    os.replace(temp.name, folder / "state.json")
    return state


def contents(raw):
    """The app's files in a Debian package, by their path below lib/crosstalk."""
    if raw[:8] != b"!<arch>\n":
        raise ValueError("Not a package")
    place, files = 8, {}
    while place + 60 <= len(raw):
        name, size = raw[place:place + 16].decode("ascii").strip().rstrip("/"), int(raw[place + 48:place + 58])
        place += 60
        if name.startswith("data.tar"):
            with tarfile.open(fileobj=io.BytesIO(raw[place:place + size])) as archive:
                for member in archive:
                    path = member.name.removeprefix("./")
                    if member.isfile() and path.startswith(INSIDE):
                        files[path[len(INSIDE):]] = archive.extractfile(member).read()
        place += size + size % 2
    if not {"linux/app.py", "VERSION"} <= files.keys():
        raise ValueError("Not the Crosstalk app")
    return files


def signed(folder, number, keys=KEYS):
    """The files of one version, only if Crosstalk's own key signed for all of them."""
    sums = (folder / "SHA256SUMS").read_bytes()
    check_signature(sums, (folder / "SHA256SUMS.sig").read_bytes(), keys)
    name = f"crosstalk_{number}_all.deb"
    raw = (folder / name).read_bytes()
    if checksum(sums, name) != hashlib.sha256(raw).hexdigest():
        raise ValueError("Invalid package checksum")
    files = contents(raw)
    if files["VERSION"].decode().strip() != number:
        raise ValueError("Another version than it says")
    return files


def needs(raw):
    """What the app wants from the installed package around it, as a number that only grows."""
    return int(raw.decode().strip())


def pick(folder, state, keys=KEYS):
    """The version to run and its files, or nothing: then it's the installed package's."""
    installed = version((BASE / "VERSION").read_text().strip())
    for word in ("use", "before"):
        number = state.get(word)
        try:
            if number and version(number) > installed:
                files = signed(folder / number, number, keys)
                if needs(files["NEEDS"]) <= needs((BASE / "NEEDS").read_bytes()):
                    return number, files
        except Exception:
            # Missing, damaged or changed by something else: whatever it is, it isn't run.
            continue
    return None


class Packaged(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    """The app's modules out of its signed package."""

    def __init__(self, files, folder):
        self.files = {name[6:-3]: raw for name, raw in files.items()
                      if name.startswith("linux/") and name.endswith(".py") and name.count("/") == 1}
        self.folder = folder

    def find_spec(self, name, path=None, target=None):
        if name in self.files:
            return importlib.util.spec_from_loader(name, self, origin=str(self.folder / "linux" / (name + ".py")))

    def create_module(self, spec):
        return None

    def exec_module(self, module):
        module.__file__ = module.__spec__.origin
        exec(compile(self.files[module.__name__], module.__file__, "exec", dont_inherit=True), module.__dict__)


def run(found, folder):
    if found:
        number, files = found
        place = folder / number
        # A style sheet and the like are read from the disk, as in the package. No code is.
        for name, raw in files.items():
            if not name.endswith(".py"):
                target = place / name
                if not target.is_file() or target.read_bytes() != raw:
                    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                    target.write_bytes(raw)
        modules = Packaged(files, place)
        for name in modules.files:
            if name != "start":
                sys.modules.pop(name, None)
        sys.meta_path.insert(0, modules)
    from app import main
    return main()


def comes_up(child, folder, patience=PATIENCE):
    """Waits until the app says that it's up. Then this is only its parent, until it ends. None: it didn't start."""
    def passed_on(number, _):
        try:
            os.kill(child, number)
        except ProcessLookupError:
            pass
    for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(number, passed_on)
    end = time.monotonic() + patience
    while "trying" in read_state(folder):
        gone, status = os.waitpid(child, os.WNOHANG)
        if gone:
            # Closed again right away isn't broken. One that breaks says so with its status.
            return 0 if status == 0 else None
        if time.monotonic() > end:
            os.kill(child, signal.SIGKILL)
            os.waitpid(child, 0)
            return None
        time.sleep(.2)
    return os.waitstatus_to_exitcode(os.waitpid(child, 0)[1])


def main(keys=KEYS, patience=PATIENCE):
    folder = versions()
    state = read_state(folder)
    found = pick(folder, state, keys) if state else None
    tried = state.get("trying")
    if tried and (not found or found[0] != tried):
        # The new version went missing or was damaged since it was put there, or the package has caught up with it.
        try:
            newer = version(tried) > version((BASE / "VERSION").read_text().strip())
        except Exception:
            newer = False
        state = write_state(folder, use=found[0] if found else None, before=None, trying=None, tag=None,
                            failed=state.get("tag") if newer else None, broke=tried if newer else None)
    if not found or state.get("trying") != found[0]:
        return run(found, folder)
    child = os.fork()
    if not child:
        return run(found, folder)
    status = comes_up(child, folder, patience)
    if status is not None:
        return status
    for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(number, signal.SIG_DFL)
    state = write_state(folder, use=state.get("before"), before=None, trying=None, tag=None,
                        failed=state.get("tag"), broke=found[0])
    return run(pick(folder, state, keys), folder)
