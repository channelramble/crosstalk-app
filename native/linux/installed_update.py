"""The installed launcher with newer versions the app would have got by itself. Only for a disposable hosted runner.

The packages are the installed one again under higher numbers, signed with a key made up here. The runner's copy of the app
is told to trust that key. A good one has to come up inside the launcher's AppArmor profile, a broken one has to give way.
"""
from base64 import b64encode
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from installed import APP, pairing_smoke

UPDATES = Path("/usr/lib/crosstalk/linux/updates.py")


def newer(package, number, folder, key, change=lambda root: None):
    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch) / "package"
        subprocess.run(["dpkg-deb", "-R", package, root], check=True)
        (root / "usr/lib/crosstalk/VERSION").write_text(number + "\n")
        control = root / "DEBIAN/control"
        control.write_text(re.sub(r"(?m)^Version: .*$", "Version: " + number, control.read_text()))
        change(root)
        place = folder / "packages" / number
        place.mkdir(parents=True)
        file = place / f"crosstalk_{number}_all.deb"
        subprocess.run(["dpkg-deb", "-Zxz", "--root-owner-group", "--build", root, file], check=True)
        sums = f"{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.name}\n".encode()
        (place / "SHA256SUMS").write_bytes(sums)
        (place / "SHA256SUMS.sig").write_bytes(b64encode(key.sign(sums)))


def breaks(root):
    file = root / "usr/lib/crosstalk/linux/app.py"
    file.write_text(file.read_text().replace("def main():\n", "def main():\n    raise RuntimeError('This version is broken')\n", 1))


def inside(folder):
    """On the private display: start it, see its first screen, and read what the launcher made of it."""
    def in_profile(process):
        children = Path(f"/proc/{process.pid}/task/{process.pid}/children").read_text().split()
        for pid in [str(process.pid), *children]:
            mode = Path(f"/proc/{pid}/attr/current").read_text().rstrip("\0\n")
            if "crosstalk-desktop" not in mode:
                raise RuntimeError("The new version runs outside the launcher's profile: " + mode)
        if not children:
            raise RuntimeError("The launcher didn't watch the new version's first start")

    folder, packages = folder / "data/crosstalk/app", folder / "packages"
    folder.mkdir(parents=True)
    state = folder / "state.json"
    for words, expected in (
            (dict(use="99.0.0", trying="99.0.0", tag="v99.0.0"), {"use": "99.0.0"}),
            (dict(use="99.1.0", before="99.0.0", trying="99.1.0", tag="v99.1.0"), {"use": "99.0.0", "failed": "v99.1.0"})):
        # Only what's in use stays: a version that's up clears out the others.
        shutil.copytree(packages / words["use"], folder / words["use"])
        state.write_text(json.dumps(words))
        pairing_smoke([str(APP)], in_profile if words["use"] == "99.0.0" else None, settle=5)
        found = json.loads(state.read_text())
        print("After", words, "the state is", found, flush=True)
        if found != expected:
            raise AssertionError(f"Expected {expected}")


def main(package):
    if os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
        raise RuntimeError("Use a fresh hosted runner")
    key = Ed25519PrivateKey.generate()
    public = b64encode(key.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)).decode()
    source = UPDATES.read_text()
    trusting = re.sub(r'(?m)^KEYS = .*$', f'KEYS = ("{public}",)', source)
    if trusting == source:
        raise RuntimeError("The key's line has changed")
    with tempfile.TemporaryDirectory(prefix="ct-native-update-", dir="/tmp") as scratch:
        root = Path(scratch)
        newer(package, "99.0.0", root, key, lambda root: (root / "usr/lib/crosstalk/linux/updates.py").write_text(trusting))
        newer(package, "99.1.0", root, key, breaks)
        env = dict(os.environ, HOME=scratch, XDG_DATA_HOME=str(root / "data"), GDK_BACKEND="x11", GSK_RENDERER="cairo",
                   GTK_A11Y="atspi", LIBGL_ALWAYS_SOFTWARE="1", WEBKIT_DISABLE_DMABUF_RENDERER="1")
        try:
            subprocess.run(["sudo", "tee", UPDATES], input=trusting.encode(), stdout=subprocess.DEVNULL, check=True)
            subprocess.run(["xvfb-run", "-a", "dbus-run-session", "--", "/usr/bin/python3", "-B", __file__, "--inside", root],
                           env=env, check=True, timeout=240)
        finally:
            subprocess.run(["sudo", "tee", UPDATES], input=source.encode(), stdout=subprocess.DEVNULL, check=True)


if __name__ == "__main__":
    if sys.argv[1] == "--inside":
        inside(Path(sys.argv[2]))
    else:
        main(Path(sys.argv[1]).resolve())
