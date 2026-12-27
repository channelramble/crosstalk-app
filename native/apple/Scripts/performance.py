"""Compare the Mac app with ordinary web content in the identical WKWebView.
Use --seconds 3600 for a sustained run on a dedicated test host. Each mode
runs for that duration unless --native-only is set. RSS counts shared pages in each process.
"""
import argparse
import ctypes
import json
import os
import shutil
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

from preview import build, expect, launch_mac, locks, preview_server, space


def usage(pid):
    # WebKit services are launched by launchd, and a directly spawned test
    # app may share responsibility with its launcher. Read no command lines.
    responsible = ctypes.CDLL("/usr/lib/libSystem.B.dylib").responsibility_get_pid_responsible_for_pid
    rows = subprocess.check_output(["ps", "-axo", "pid=,rss=,comm="], text=True).splitlines()
    host, services = None, {}
    for row in rows:
        fields = row.split(None, 2)
        if len(fields) < 3:
            continue
        child, rss = map(int, fields[:2])
        if child == pid:
            host = rss
        # The browser suite may run WebKit.Development under the same
        # responsible process. ucomm truncates both names to com.apple.WebKit.
        elif fields[2].startswith("/System/") and Path(fields[2]).name in {
            "com.apple.WebKit.GPU", "com.apple.WebKit.Networking", "com.apple.WebKit.WebContent"
        }:
            services[child] = (responsible(child), rss)
    return host, services, responsible(pid)


def memory(pid, before):
    host, services, owner = usage(pid)
    helpers = [rss for child, (parent, rss) in services.items()
               if child not in before and parent > 0 and parent in (pid, owner)]
    if not host or len(helpers) < 2:
        raise RuntimeError("Could not identify the app and its WebKit services. Use a dedicated test session.")
    print("host MiB", round(host / 1024, 1), "WebKit processes", len(helpers),
          "total RSS MiB", round((host + sum(helpers)) / 1024, 1), flush=True)


def measure(app, directory, mode, code, seconds):
    output = directory / "client"
    output.mkdir()
    env = dict(CT_CODE=code, CT_STAGE=mode, CT_MEASURE="1", CT_PROFILE=str(uuid.uuid4()))
    before = usage(os.getpid())[1]
    with launch_mac(app, env, output) as process:
        try:
            expect(output, "sample", process)
            print(mode, json.loads((output / "sample").read_text()), flush=True)
            start = time.monotonic()
            next_sample = 0
            while True:
                elapsed = int(time.monotonic() - start)
                if process.poll() is not None:
                    raise RuntimeError("The review window closed during the test.")
                if elapsed >= next_sample or elapsed >= seconds:
                    space(4.3)
                    print(mode, elapsed, "seconds", end=" ")
                    memory(process.pid, before)
                    if elapsed >= seconds:
                        break
                    next_sample = elapsed + 60
                time.sleep(1)
            (output / "finish").touch()
            if process.wait(timeout=30) != 0:
                raise RuntimeError("The review app lost the draft or exited early.")
        finally:
            if process.poll() is None:
                process.terminate()


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--seconds", type=int, default=0)
    args.add_argument("--runs", type=int, default=1, choices=range(1, 6))
    args.add_argument("--native-only", action="store_true")
    options = args.parse_args()
    seconds = options.seconds
    if seconds < 0 or seconds > 3600:
        args.error("Choose a duration between zero and 3600 seconds.")
    os.environ["CT_NATIVE_SPEED"] = "1"
    with locks(), tempfile.TemporaryDirectory(prefix="ct-native-timing-", dir="/tmp") as scratch:
        root = Path(scratch)
        app = root / "Crosstalk.app"
        build(root, False, "Release").rename(app)
        # Only the app bundle is needed during sampling. Release derived data first.
        shutil.rmtree(root / "build")
        for turn in range(options.runs):
            # Alternate order to avoid consistently warming the OS caches for one mode.
            for mode in (("browser", "performance") if turn % 2 else ("performance", "browser")):
                if options.native_only and mode == "browser":
                    continue
                space(4.5)
                with tempfile.TemporaryDirectory(dir=root) as folder:
                    directory = Path(folder)
                    with preview_server(directory) as code:
                        measure(app, directory, mode, code, seconds)
