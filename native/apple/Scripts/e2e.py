"""Run one real WebKit session against the isolated browser fixtures, without the Keychain."""
import json
import os
import signal
import time
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

APPLE = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(APPLE.parent))
from test_hub import clean_env, isolated_server, locks, seed_chat
from test_link import test_link

SIMCTL = ["xcrun", "simctl"]


def run(*args, **kwargs):
    subprocess.run(args, check=True, cwd=APPLE, **kwargs)


def space(minimum=4):
    run("df", "-h", "/System/Volumes/Data")
    if shutil.disk_usage("/System/Volumes/Data").free < minimum * 1024**3:
        raise RuntimeError(f"Free {minimum} GB before running the Apple tests.")


def test_simulator(*args, env, timeout):
    # Loading a fresh iOS image can consume nearly two GiB after the initial check.
    with subprocess.Popen(args, cwd=APPLE, env=env, start_new_session=True) as process:
        deadline = time.monotonic() + timeout
        try:
            while process.poll() is None:
                if shutil.disk_usage("/System/Volumes/Data").free < 4.45 * 1024**3:
                    raise RuntimeError("Near the disk reserve. Wait for more space before retrying.")
                if time.monotonic() > deadline:
                    raise subprocess.TimeoutExpired(args, timeout)
                time.sleep(.5)
            if process.returncode:
                raise subprocess.CalledProcessError(process.returncode, args)
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                process.wait(timeout=12)


def check_folder(scratch):
    copies = list(scratch.glob("crosstalk-browser-*/**/Garden/notes/basil.txt"))
    if not any(file.read_bytes() == b"Plant seeds" for file in copies):
        raise RuntimeError("Missing nested folder upload on the disposable hub")
    print("Verified the folder and its contents on the hub.")


def test(scratch, platform):
    with isolated_server(scratch) as (_, token), test_link() as port:
        # Keep the developer tools' ordinary home. Only the two fixture servers need a temporary one.
        env = clean_env()
        code = seed_chat(token, "Garden calendar", "full")
        if platform == "mac":
            space()
            run("swift", "test", "--jobs", "2", "--scratch-path", scratch / "swift",
                "--filter", "testHubInWebKit", env=dict(env, CT_APP_TEST_CODE=code, CT_APP_TEST_PORT=port), timeout=110)
            check_folder(scratch)
            return
        space(6.45)
        run("xcodegen", "generate")
        udid = subprocess.check_output([*SIMCTL, "create", "Crosstalk test",
                                        "com.apple.CoreSimulator.SimDeviceType.iPhone-16e",
                                        "com.apple.CoreSimulator.SimRuntime.iOS-27-0"], text=True).strip()
        try:
            space()
            test_simulator("xcodebuild", "-quiet", "-scheme", "CrosstalkWebKitTests", "-project", "Crosstalk.xcodeproj",
                "-destination", "platform=iOS Simulator,id=" + udid, "-derivedDataPath", scratch / "xcode",
                "-resultBundlePath", scratch / "result.xcresult",
                "-parallel-testing-enabled", "NO", "-collect-test-diagnostics", "never",
                "-jobs", "2", "CODE_SIGN_IDENTITY=-", "DEVELOPMENT_TEAM=",
                "COMPILER_INDEX_STORE_ENABLE=NO", "test", env=dict(env, TEST_RUNNER_CT_APP_TEST_CODE=code, TEST_RUNNER_CT_APP_TEST_PORT=port), timeout=120)
            summary = json.loads(subprocess.check_output(
                ["xcrun", "xcresulttool", "get", "test-results", "summary", "--path", scratch / "result.xcresult"]))
            if summary.get("passedTests") != 1:
                raise RuntimeError("The WebKit integration test did not pass.")
            check_folder(scratch)
            print("Passed the iOS WebKit integration test.")
        finally:
            subprocess.run([*SIMCTL, "shutdown", udid], stderr=subprocess.DEVNULL)
            run(*SIMCTL, "delete", udid)


if __name__ == "__main__":
    if sys.argv[1:] not in (["ios"], ["mac"]):
        sys.exit("Use python3 Scripts/e2e.py mac or python3 Scripts/e2e.py ios")
    with locks(), tempfile.TemporaryDirectory(prefix="ct-native-apple-", dir="/tmp") as directory:
        test(Path(directory), sys.argv[1])
