"""Drive one dedicated Windows test profile. Never put pairing codes on the command line."""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

parser = argparse.ArgumentParser()
parser.add_argument("--pictures", type=Path)
args = parser.parse_args()
if sys.platform != "win32" or sys.stdin.isatty():
    sys.exit("Pipe fresh disposable 8451 test hub codes to this Windows check.")
build = Path(__file__).resolve().parents[1] / "artifacts"
executable = build / "fixture/Crosstalk.exe"
output = (args.pictures or build / "checks").resolve()
output.mkdir(parents=True, exist_ok=True)
crash = Path(os.environ["LOCALAPPDATA"]) / "Crosstalk/windows-crash.log"
log = output / ("windows-preview.log" if args.pictures else "windows-live.log")

with tempfile.TemporaryDirectory(prefix="ct-native-windows-", ignore_cleanup_errors=True) as temp:
    env = dict(os.environ, TEMP=temp, TMP=temp)
    with log.open("w", encoding="utf-8") as stream:
        for mode in (["--preview"] if args.pictures else ["--approval", "--restore"]):
            code = sys.stdin.readline(16).strip()
            if not re.fullmatch(r"[a-zA-Z0-9]{4}-?[a-zA-Z0-9]{4}", code):
                sys.exit("The fixture must provide an eight-character pairing code for each launch.")
            before = time.time_ns()
            try:
                result = subprocess.run([executable, "--capture", mode], input=code + "\n", text=True,
                                        cwd=output, env=env, stderr=stream, timeout=340 if args.pictures else 180)
            finally:
                if crash.exists() and crash.stat().st_mtime_ns >= before:
                    shutil.copyfile(crash, output / crash.name)
            if result.returncode:
                print(log.read_text(encoding="utf-8", errors="replace"), file=sys.stderr)
                sys.exit(f"The Windows fixture check failed at stage {result.returncode}.")
print(log.read_text(encoding="utf-8", errors="replace"))
if args.pictures:
    print("Captured the Windows list, chat, sheet, settings, custom and console themes in both schemes.")
else:
    print("Verified pairing, notification approval and withdrawal, relaunch, shared draft, folder, restart and sign-out.")
