#!/usr/bin/env python3
"""Assemble the two Linux release files from one explicit list of runtime files."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DEBIAN = HERE / "debian"
APP = "app.crosstalk.Linux"
VERSION = (ROOT / "native/VERSION").read_text().strip()
RUNTIME = "50"
REPO = "https://dl.flathub.org/repo/flathub.flatpakrepo"


def copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)
    target.chmod(0o755 if source.name == "crosstalk-desktop" else 0o644)


def stage(root, flatpak=False):
    for item in (DEBIAN / "crosstalk-desktop.install").read_text().splitlines():
        name, directory = item.split()
        source = ROOT / name
        if flatpak:
            if not directory.startswith("usr/"):
                continue
            directory = directory[4:]
        target = root / directory / source.name
        copy(source, target)
    prefix = root if flatpak else root / "usr"
    counter = os.environ.get("GITHUB_RUN_NUMBER", "1")
    if not re.fullmatch(r"[1-9][0-9]{0,9}", counter):
        raise ValueError("Invalid build number")
    (prefix / "lib/crosstalk/BUILD").write_text(counter + "\n")
    icon = prefix / "share/icons/hicolor/scalable/apps" / (APP + ".svg")
    icon.parent.mkdir(parents=True, exist_ok=True)
    (prefix / "share/crosstalk/icon.svg").replace(icon)
    (prefix / "share/crosstalk").rmdir()
    if flatpak:
        service = prefix / "share/dbus-1/services" / (APP + ".service")
        service.write_text(service.read_text().replace("/usr/bin/", "/app/bin/"))
        entry = prefix / "share/applications" / (APP + ".desktop")
        entry.write_text(entry.read_text().replace("/usr/bin/crosstalk-desktop", "crosstalk-desktop"))
    else:
        control = root / "DEBIAN"
        control.mkdir()
        (control / "control").write_text((DEBIAN / "control").read_text().replace("@VERSION@", VERSION))
        for action in ("postinst", "prerm"):
            copy(DEBIAN / action, control / action)
            (control / action).chmod(0o755)
        (control / "conffiles").write_text("/etc/apparmor.d/usr.bin.crosstalk-desktop\n")


def deb(output, scratch):
    root = scratch / "deb"
    stage(root)
    dest = output / f"crosstalk_{VERSION}_all.deb"
    # The app unpacks its next version itself, and Python can read xz everywhere.
    subprocess.run(["dpkg-deb", "-Zxz", "--root-owner-group", "--build", root, dest], check=True)
    subprocess.run(["dpkg-deb", "--info", dest], check=True)
    return dest


def wheels(destination):
    # GNOME 50's CPython runtime provides PyGObject. Ship the signature verifier
    # and its binary dependencies alongside our modules, never in system Python.
    for entry in json.loads((HERE / "wheels.json").read_text()):
        with urllib.request.urlopen(entry["url"], timeout=45) as reply:
            raw = reply.read(20 * 1024 * 1024 + 1)
        if hashlib.sha256(raw).hexdigest() != entry["sha256"]:
            raise ValueError("Invalid Flatpak dependency checksum")
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            for name in archive.namelist():
                if Path(name).is_absolute() or ".." in Path(name).parts:
                    raise ValueError("Invalid wheel entry")
                # CFFI has a tiny backend module for each supported CPython ABI.
                if entry.get("backend_only") and not name.startswith("_cffi_backend."):
                    continue
                archive.extract(name, destination)


def flatpak(output, scratch):
    work = scratch / "flatpak"
    work.mkdir()
    (work / "var").mkdir()
    stage(work / "files", flatpak=True)
    wheels(work / "files/lib/crosstalk/linux")
    # No compilation or build-time access to the host's runtime installation.
    # A bundle's architecture describes the runtime and the Python ABI wheels.
    (work / "metadata").write_text(
        f"[Application]\nname={APP}\nruntime=org.gnome.Platform/x86_64/{RUNTIME}\n"
        f"sdk=org.gnome.Sdk/x86_64/{RUNTIME}\n"
        # Ubuntu 24.04 has no --see-name option. The metadata format
        # allows observing the Shell owner without granting method calls.
        "\n[Session Bus Policy]\norg.gnome.Shell=see\n")
    repo = scratch / "repo"
    dest = output / "Crosstalk.flatpak"
    subprocess.run([
        "flatpak", "build-finish", "--command=crosstalk-desktop", "--share=network", "--share=ipc",
        "--socket=wayland", "--socket=fallback-x11", "--socket=pulseaudio", "--device=dri",
        "--talk-name=org.kde.StatusNotifierWatcher",
        "--system-talk-name=org.freedesktop.login1",
        # WebKit's subprocess sandbox uses the Flatpak portal.
        "--talk-name=org.freedesktop.portal.Flatpak", work], check=True)
    if "org.gnome.Shell=see" not in (work / "metadata").read_text().splitlines():
        raise RuntimeError("The runtime lost the restricted Shell visibility policy")
    subprocess.run(["flatpak", "build-export", repo, work, "stable"], check=True)
    subprocess.run(["flatpak", "build-bundle", "--arch=x86_64", "--runtime-repo=" + REPO,
                    repo, dest, APP, "stable"], check=True)
    return dest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("format", choices=("deb", "flatpak", "all"))
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", VERSION):
        parser.error("Expected an application version with three numbers.")
    args.output.mkdir(parents=True, exist_ok=True)
    os.umask(0o022)
    with tempfile.TemporaryDirectory(prefix="ct-native-packages-") as scratch:
        for kind in (deb, flatpak):
            if args.format in ("all", kind.__name__):
                dest = kind(args.output, Path(scratch))
                if not dest.is_file() or not dest.stat().st_size:
                    raise RuntimeError("The package is empty.")
                print(f"{dest.name} ({dest.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
