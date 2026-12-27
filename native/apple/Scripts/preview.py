"""Build isolated review clients, exercise a real restart, and optionally capture their own windows."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

APPLE = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(APPLE.parent))
from test_hub import PREVIEW_PORT, clean_env, locks, preview_server, request

SIMCTL = ["xcrun", "simctl"]
SCENES = ["list", "chat", "sheet", "settings", "custom", "console"]
STEPS = [f"{scene}-{scheme}" for scheme in ["light", "dark"] for scene in SCENES]
BUNDLE = "app.crosstalk.ios.preview"
DEVICES = {"iphone": "iPhone-16e", "ipad": "iPad-mini-A17-Pro"}


def space(required=4.0):
    subprocess.run(["df", "-h", "/System/Volumes/Data"], check=True)
    if shutil.disk_usage("/System/Volumes/Data").free < required * 1024**3:
        raise RuntimeError(f"Free at least {required} GB before these tests.")


def build(scratch, mobile, configuration="Debug"):
    space()
    subprocess.run(["xcodegen", "generate"], cwd=APPLE, check=True)
    platform = "iOS Simulator" if mobile else "macOS"
    scheme = "CrosstalkiOS" if mobile else "CrosstalkMac"
    subprocess.run(["xcodebuild", "-quiet", "-project", "Crosstalk.xcodeproj", "-scheme", scheme,
                    "-configuration", configuration, "-destination", "generic/platform=" + platform,
                    "-derivedDataPath", scratch / "build", "-jobs", "2", "ARCHS=arm64", "DEVELOPMENT_TEAM=",
                    "COMPILER_INDEX_STORE_ENABLE=NO", "CODE_SIGN_IDENTITY=-", "CT_BUNDLE_SUFFIX=.preview",
                    "CT_ADDITIONAL_SWIFT_FLAGS=CT_PREVIEW", "build"],
                   check=True, cwd=APPLE, timeout=150)
    config = configuration + ("-iphonesimulator" if mobile else "")
    return scratch / "build" / "Build" / "Products" / config / "Crosstalk.app"


def expect(directory, name, process=None):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if shutil.disk_usage("/System/Volumes/Data").free < 4.3 * 1024**3:
            raise RuntimeError("Disk space is near the 4 GB reserve.")
        failure = next(directory.glob("failed-*"), None)
        if failure:
            raise RuntimeError("Review app " + failure.name)
        if (directory / name).is_file():
            return
        if process is not None and process.poll() is not None:
            raise RuntimeError("Review app quit early.")
        time.sleep(.15)
    last = (directory / "trace").read_text() if (directory / "trace").exists() else "startup"
    raise TimeoutError("Review app timed out waiting for " + name + " after " + last)


def launch_mac(app, env, output, *, font_size=None):
    args = [app / "Contents/MacOS/Crosstalk", "-ApplePersistenceIgnoreState", "YES"]
    if env.get("CT_STAGE") == "audit-large":
        font_size = 39
        args += ["-AppleLanguages", "(ar)", "-AppleLocale", "ar_SA", "-NSForceRightToLeftWritingDirection", "YES"]
    if font_size:
        # Volatile argument domain for this disposable process only.
        args += ["-NSSystemFontSize", str(font_size)]
    return subprocess.Popen(args,
                            env=dict(clean_env(), HOME=str(output), CFFIXED_USER_HOME=str(output),
                                     TMPDIR=str(output), CT_OUTPUT=str(output), **env),
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def sim(*args):
    return subprocess.check_output([*SIMCTL, *args], text=True, timeout=80).strip()


def exercise(scratch, app, platform, destination, udid=None, *, recovery=False):
    if udid:
        sim("install", udid, app)
        shutil.rmtree(scratch / "build")
        output = Path(sim("get_app_container", udid, BUNDLE, "data")) / "Documents"
    else:
        output = scratch / "mac"
    output.mkdir(exist_ok=True)
    with preview_server(scratch) as first_code:
        profile = str(uuid.uuid4())
        stages = ["recovery"] if recovery else ["capture" if destination else "store", "restore", "browser"]
        for stage in stages:
            code = first_code
            if stage in ("restore", "browser"):
                token = json.loads((scratch / f"crosstalk-browser-state-{PREVIEW_PORT}.json").read_text())["token"]
                code = json.loads(request(PREVIEW_PORT, "/api/pairing-codes", token))["code"]
            env = dict(CT_STAGE=stage, CT_CODE=code, CT_PROFILE=profile)
            if stage in ("recovery", "restore"):
                fixtures = APPLE.parent / "protocol/fixtures"
                env["CT_ENDED"] = (fixtures / "signed-out-by-home.json").read_text().strip()
                env["CT_SIGNED_OUT"] = (fixtures / "signed-out.json").read_text().strip()
            done = {"recovery": "recovered", "restore": "restored", "browser": "compared"}.get(stage, "stored")
            if udid:
                child = dict(clean_env(), **{"SIMCTL_CHILD_" + k: v for k, v in env.items()})
                subprocess.run([*SIMCTL, "launch", udid, BUNDLE], check=True, env=child, timeout=40)
                try:
                    if stage in ("capture", "recovery"):
                        for step in (["notice-light", "ended-light"] if recovery else STEPS):
                            try:
                                expect(output, step)
                            except (RuntimeError, TimeoutError):
                                if shutil.disk_usage("/System/Volumes/Data").free > 4.4 * 1024**3:
                                    sim("io", udid, "screenshot", Path("/tmp") / f"ct-native-apple-{platform}-diagnostic.png")
                                raise
                            space()
                            sim("io", udid, "screenshot", destination / f"a-{platform}-{step}.png")
                            if step == "console-light":
                                sim("ui", udid, "appearance", "dark")
                            (output / (step + ".done")).touch()
                    expect(output, done)
                finally:
                    sim("terminate", udid, BUNDLE)
            else:
                with launch_mac(app, env, output) as process:
                    try:
                        if stage == "capture":
                            for step in STEPS:
                                name = "a-mac-" + step + ".png"
                                expect(output, name, process)
                                shutil.copyfile(output / name, destination / name)
                        expect(output, done, process)
                        if stage == "capture" and (output / "inactive").exists():
                            print("Review includes inactive Mac windows. The desktop did not grant activation.", flush=True)
                        if process.wait(timeout=15) != 0:
                            raise RuntimeError("Review app quit with an error.")
                    finally:
                        if process.poll() is None:
                            process.terminate()
            if recovery:
                print("Verified the notice, home-ended sign-in, preserved peer and draft, and explicit sign-out.")
                return
            if stage != "restore":
                kind = "browser" if stage == "browser" else "native"
                _, first, second, third = next(output.glob(kind + "-*")).name.split("-")
                print(f"{kind} list in {first} ms after navigation, reloads {second} and {third} ms", flush=True)
        print("The draft and chosen theme survived app exit. Signing out cleared the web profile.")
        if destination:
            for step in STEPS:
                if (destination / f"a-{platform}-{step}.png").stat().st_size < 10000:
                    raise RuntimeError("Empty " + step)
            from sheet_guard import check_sheet
            for scheme in ("light", "dark"):
                check_sheet(destination / f"a-{platform}-sheet-{scheme}.png", platform)
            print("Captured all 12 scenes on", platform)


def preview(platform, destination, recovery=False):
    if destination:
        destination.mkdir(parents=True, exist_ok=True)
    with locks(), tempfile.TemporaryDirectory(prefix="ct-native-live-", dir="/tmp") as directory:
        scratch = Path(directory)
        if platform in DEVICES:
            space(5.9)
        app = build(scratch, platform in DEVICES)
        if platform == "mac":
            exercise(scratch, app, platform, destination)
            return
        space(5.65)
        udid = sim("create", "Crosstalk review", "com.apple.CoreSimulator.SimDeviceType." + DEVICES[platform],
                   "com.apple.CoreSimulator.SimRuntime.iOS-27-0")
        try:
            sim("boot", udid)
            sim("bootstatus", udid)
            space(4.5)
            sim("status_bar", udid, "override", "--time", "9:41", "--batteryLevel", "100",
                "--batteryState", "charged", "--wifiBars", "3", "--cellularBars", "4")
            exercise(scratch, app, platform, destination, udid, recovery=recovery)
        finally:
            subprocess.run([*SIMCTL, "shutdown", udid], stderr=subprocess.DEVNULL)
            sim("delete", udid)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=["iphone", "ipad", "mac"])
    parser.add_argument("--pictures", type=Path, help="Capture all 12 review scenes in this folder")
    parser.add_argument("--recovery", action="store_true", help="Capture only notice and home sign-out on iPhone")
    args = parser.parse_args()
    if args.recovery and (args.platform != "iphone" or not args.pictures):
        parser.error("--recovery requires iphone --pictures DIR")
    preview(args.platform, args.pictures.resolve() if args.pictures else None, args.recovery)
