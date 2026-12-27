"""Run XCUITest against two disposable profiles and a private production preview hub."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid

from preview import APPLE, DEVICES, SIMCTL, clean_env, expect, launch_mac, locks, preview_server, request, sim, space
from test_hub import PREVIEW_PORT

BUNDLE = "app.crosstalk.ios.audit"
RUNNER = "app.crosstalk.audit.mobile.xctrunner"


def simulator(platform, runtimes):
    """Choose a device type on an installed runtime. Never select an existing device."""
    family = {"iphone": "iPhone", "ipad": "iPad"}[platform]
    prefix = "com.apple.CoreSimulator.SimDeviceType."
    preferred = prefix + DEVICES[platform]
    candidates = []
    for runtime in runtimes:
        if (not runtime.get("isAvailable") or runtime.get("isInternal")
                or not runtime["identifier"].startswith("com.apple.CoreSimulator.SimRuntime.iOS-")
                or "arm64" not in runtime.get("supportedArchitectures", ["arm64"])):
            continue
        version = tuple(map(int, runtime["version"].split(".")))
        if version < (18,):
            continue
        for device in runtime.get("supportedDeviceTypes", []):
            identifier = device["identifier"]
            if device.get("productFamily") == family and identifier.startswith(prefix + family + "-"):
                candidates.append((version, identifier == preferred, identifier, runtime["identifier"]))
    if not candidates:
        raise RuntimeError(f"No available iOS 18+ runtime supports an Apple silicon {family} simulator.")
    return max(candidates)[2:]


def runner_picture(udid):
    try:
        path = subprocess.check_output([*SIMCTL, "get_app_container", udid, RUNNER, "data"],
                                       text=True, timeout=4, stderr=subprocess.DEVNULL)
        source = Path(path.strip()) / "Documents/audit-window.png"
        if source.is_file() and source.stat().st_size > 10000:
            return source
    except (OSError, subprocess.SubprocessError):
        pass
    return None


def run(*args, timeout=180):
    """Stop while there is still headroom to shut down a simulator cleanly."""
    with subprocess.Popen(args, cwd=APPLE, env=clean_env(), start_new_session=True) as child:
        deadline = time.monotonic() + timeout
        try:
            while child.poll() is None:
                if shutil.disk_usage("/System/Volumes/Data").free < 4.45 * 1024**3:
                    raise RuntimeError("Near the shared disk reserve. Retry with more free space.")
                if time.monotonic() > deadline:
                    raise TimeoutError("The Apple test did not finish.")
                time.sleep(.5)
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=12)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait(timeout=8)
        return child.returncode


def prepare(bundle, fixtures):
    # Give only the runner the two short-lived fixture codes. The generated test run and
    # both homes live inside the private scratch directory and are deleted on exit.
    plan = plistlib.loads(bundle.read_bytes())
    # Schemes emit the flat format. Test plans wrap the same records in configurations.
    records = ([t for config in plan["TestConfigurations"] for t in config["TestTargets"]]
               if "TestConfigurations" in plan else list(plan.values()))
    targets = [target for target in records if isinstance(target, dict) and
               (target.get("IsUITestBundle") or target.get("UITargetAppPath"))]
    if len(targets) != 1:
        raise RuntimeError("Expected exactly one UI test target.")
    target = targets[0]
    target["SystemAttachmentLifetime"] = "keepNever"
    target["UserAttachmentLifetime"] = "keepAlways"
    target.setdefault("EnvironmentVariables", {}).update(fixtures)
    bundle.write_bytes(plistlib.dumps(plan))


def collect(scratch, result, platform, udid, pictures):
    if udid:
        docs = Path(sim("get_app_container", udid, BUNDLE, "data")) / "Documents"
        source = runner_picture(udid)
        if source is None:
            output = scratch / "attachments"
            subprocess.run(["xcrun", "xcresulttool", "export", "attachments", "--path", result,
                            "--output-path", output], check=True)
            manifest = json.loads((output / "manifest.json").read_text())
            files = [output / item["exportedFileName"] for case in manifest for item in case["attachments"]
                     if item["suggestedHumanReadableName"].startswith("Crosstalk-accessibility")]
            if len(files) != 1:
                raise RuntimeError("Missing the simulator's test-window picture.")
            source = files[0]
    else:
        docs = scratch / "client"
        source = docs / "a-mac-accessibility.png"
    if not (docs / "audit-large-ready").exists() or not source.is_file() or source.stat().st_size < 10000:
        raise RuntimeError("The app did not confirm the accessibility appearance.")
    pictures.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, pictures / ("a-" + platform + "-accessibility.png"))
    if platform == "mac":
        contrast = json.loads((docs / "contrast.json").read_text())
        print("Mac contrast signals:", contrast)
        if not contrast.get("simulated"):
            raise RuntimeError("The Mac window did not use the high contrast colors.")
    if platform == "iphone":
        if not (docs / "swipe-cancelled").exists():
            print("Swipe checkpoints:", sorted(p.name for p in docs.iterdir() if p.name.startswith(("swipe-", "failed-"))))
            raise RuntimeError("UIKit did not confirm a cancelled interactive pop with the original chat and draft.")
        print("UIKit reported a cancelled swipe and the original chat and draft remained visible.")


def diagnose(udid, platform, pictures):
    """A watchdog abort can interrupt xcresult finalization. Save only the test window."""
    def documents(bundle):
        output = subprocess.check_output([*SIMCTL, "get_app_container", udid, bundle, "data"],
                                         text=True, timeout=4, stderr=subprocess.DEVNULL)
        return Path(output.strip()) / "Documents"

    try:
        docs = documents(BUNDLE)
        if (docs / "trace").is_file():
            print("Last app checkpoint:", (docs / "trace").read_text())
        if (docs / "swipe-cancelled").is_file():
            print("UIKit reported a cancelled swipe and the original chat and draft remained visible.")
        if (docs / "audit-large-ready").is_file():
            source = runner_picture(udid)
            if source is not None:
                pictures.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, pictures / ("a-" + platform + "-accessibility.png"))
                print("Saved the runner's window picture. The audit did not pass.")
    except (OSError, subprocess.SubprocessError):
        pass  # The watchdog can run before either app has been installed.


def mac_picture(scratch, pictures, app):
    # A machine without XCTest automation permission can still render its own window.
    # This path never claims an audit result and never changes a system permission.
    output = scratch / "client"
    output.mkdir()
    with preview_server(scratch) as code:
        env = dict(CT_STAGE="audit-large", CT_PROFILE=str(uuid.uuid4()), CT_CODE=code)
        with launch_mac(app, env, output) as process:
            try:
                expect(output, "audit-large-ready", process)
                collect(scratch, None, "mac", None, pictures)
            finally:
                if process.poll() is None:
                    process.terminate()
    print("Captured the Mac accessibility layout only. No XCTest audit was run.")


def audit(scratch, platform, pictures, picture_only=False):
    mobile = platform in DEVICES
    space(6.45 if mobile else 4.9)
    subprocess.run(["xcodegen", "generate"], cwd=APPLE, check=True)
    scheme = "CrosstalkMobileAudit" if mobile else "CrosstalkDesktopAudit"
    build = scratch / "build"
    result = scratch / "audit.xcresult"
    generic = "generic/platform=iOS Simulator" if mobile else "platform=macOS,arch=arm64"
    if run("xcodebuild", "-quiet", "-project", "Crosstalk.xcodeproj", "-scheme", scheme,
           "-configuration", "Debug", "-destination", generic, "-derivedDataPath", build,
           "-jobs", "2", "ARCHS=arm64", "DEVELOPMENT_TEAM=", "CODE_SIGN_IDENTITY=-",
           "COMPILER_INDEX_STORE_ENABLE=NO", "CT_BUNDLE_SUFFIX=.audit",
           "CT_ADDITIONAL_SWIFT_FLAGS=CT_PREVIEW", "build-for-testing"):
        raise RuntimeError("Building the Apple audit failed.")
    # test-without-building consumes Products only. Reclaim temporary compiler
    # outputs before creating the simulator, which has its own data volume.
    for folder in [build / "Build/Intermediates.noindex", build / "ModuleCache.noindex"]:
        if folder.is_dir():
            shutil.rmtree(folder)
    if picture_only:
        return mac_picture(scratch, pictures, build / "Build/Products/Debug/Crosstalk.app")
    bundle, = (build / "Build/Products").glob("*.xctestrun")
    udid = None
    try:
        destination = generic
        if mobile:
            space(6.0)
            device, runtime = simulator(platform, json.loads(sim("list", "runtimes", "-j"))["runtimes"])
            print("Audit simulator:", device, runtime)
            udid = sim("create", "Crosstalk audit", device, runtime)
            destination = "platform=iOS Simulator,id=" + udid
            sim("boot", udid)
            if run(*SIMCTL, "bootstatus", udid):
                raise RuntimeError("The disposable simulator did not start.")
            sim("status_bar", udid, "override", "--time", "9:41", "--batteryLevel", "100",
                "--batteryState", "charged", "--wifiBars", "3", "--cellularBars", "4")
        space(4.8)
        (scratch / "client").mkdir()
        with preview_server(scratch) as code:
            token = json.loads((scratch / f"crosstalk-browser-state-{PREVIEW_PORT}.json").read_text())["token"]
            prepare(bundle, {
                "CT_AUDIT_CODE": code,
                "CT_AUDIT_LARGE_CODE": json.loads(request(PREVIEW_PORT, "/api/pairing-codes", token))["code"],
                "CT_AUDIT_OUTPUT": str(scratch / "client"),
                "CT_AUDIT_PLATFORM": platform,
            })
            failed = run("xcodebuild", "-xctestrun", bundle, "-destination", destination,
                         "-resultBundlePath", result, "-parallel-testing-enabled", "NO",
                         "-collect-test-diagnostics", "never", "test-without-building", timeout=300)
            summary = json.loads(subprocess.check_output([
                "xcrun", "xcresulttool", "get", "test-results", "summary", "--path", result]))
            for failure in summary.get("testFailures", []):
                print(failure.get("failureText", "XCUITest reported an issue."))
            collect(scratch, result, platform, udid, pictures)
            if failed or summary.get("passedTests") != 2:
                raise RuntimeError("The two accessibility tests did not both pass.")
            print("Passed list, chat and large-text accessibility audits on", platform)
    except Exception:
        if udid:
            diagnose(udid, platform, pictures)
        raise
    finally:
        if udid:
            subprocess.run([*SIMCTL, "shutdown", udid], stderr=subprocess.DEVNULL)
            sim("delete", udid)


def hosted_xcode():
    # Newer SwiftUI title APIs require the iOS 26 SDK. Use a per-process override,
    # never change the machine's developer directory or install another runtime.
    if (os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_OS") != "macOS"
            or os.environ.get("RUNNER_ARCH") != "ARM64" or os.environ.get("CT_APPLE_RUNNER") != "github-hosted"):
        raise RuntimeError("The CI suite requires an Apple silicon GitHub-hosted macOS runner.")
    candidates = []
    for app in Path("/Applications").glob("Xcode*.app"):
        info = app / "Contents/Info.plist"
        if not info.is_file() or "beta" in app.name.lower():
            continue
        metadata = plistlib.loads(info.read_bytes())
        if metadata.get("CFBundleIdentifier") != "com.apple.dt.Xcode":
            continue
        version = tuple(map(int, metadata["CFBundleShortVersionString"].split(".")))
        if version >= (26,):
            candidates.append((version, str(app / "Contents/Developer")))
    if not candidates:
        raise RuntimeError("No installed Xcode 26 or newer on this runner.")
    return max(candidates)[1]


def hosted(pictures):
    """Exercise all three targets, keep a short report, and fail on any audit failure."""
    env = dict(clean_env(), DEVELOPER_DIR=hosted_xcode())
    pictures.mkdir(parents=True, exist_ok=True)
    if any(pictures.iterdir()):
        raise RuntimeError("Use an empty pictures directory for the CI suite.")
    subprocess.run(["xcodebuild", "-version"], env=env, check=True)
    failed = []
    with (pictures / "apple-audit.log").open("x") as report:
        def run_target(target, *options):
            command = [sys.executable, "-Bu", __file__, target, "--pictures", pictures, *options]
            print("Starting", target, *options, file=report, flush=True)
            with subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                  text=True, errors="replace") as child:
                for line in child.stdout:
                    print(line, end="", flush=True)
                    # Only the app's synthetic labels and the audit outcome belong in artifacts.
                    if line.startswith(("Audit simulator:", "Accessibility [", "UIKit reported",
                                        "Last app checkpoint:", "Passed list,", "Saved the runner",
                                        "Captured the Mac accessibility layout")):
                        print(line, end="", file=report, flush=True)
                status = child.wait()
            print(target, *options, "failed" if status else "passed", file=report, flush=True)
            return status

        for target in ("iphone", "ipad", "mac"):
            if run_target(target):
                failed.append(target)
                if target == "mac" and not (pictures / "a-mac-accessibility.png").is_file():
                    # Headless runners may not have XCTest automation permission.
                    # Capture the app's own window without changing any permission.
                    run_target(target, "--picture-only")
    if failed:
        raise RuntimeError("Apple accessibility audits failed: " + ", ".join(failed))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=["mac", *DEVICES, "ci"])
    parser.add_argument("--pictures", required=True, type=Path)
    parser.add_argument("--picture-only", action="store_true", help="Mac window only when UI automation is unavailable")
    args = parser.parse_args()
    if args.picture_only and args.platform != "mac":
        parser.error("--picture-only is for the Mac")
    if args.platform == "ci":
        hosted(args.pictures.resolve())
    else:
        with locks(), tempfile.TemporaryDirectory(prefix="ct-native-audit-", dir="/tmp") as directory:
            audit(Path(directory), args.platform, args.pictures.resolve(), args.picture_only)
