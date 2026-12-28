"""Open the app people get, not its preview: signed in to a private hub, with notifications on, closed and opened again, and opened by a notification.

The other checks run a preview, which never asks for notifications. iOS ends an app for some mistakes only once they're on.
"""
import json
from pathlib import Path
import subprocess
import tempfile
import threading

from audit import prepare, run, simulator
from preview import APPLE, SIMCTL, locks, preview_server, sim, space
from test_hub import PREVIEW_PORT


def notify(udid, app, file, done):
    file.write_text(json.dumps({"Simulator Target Bundle": app, "aps": {"alert": {"title": "Garden planner", "body": "Ready for you"}}}))
    while not done.wait(7):
        # Before the app may show any, and while it isn't there yet, the simulator says no.
        subprocess.run([*SIMCTL, "push", udid, file], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def opening(scratch):
    space(6.45)
    subprocess.run(["xcodegen", "generate", "--spec", "push.yml", "--project", "."], cwd=APPLE, check=True)
    app, build, result = "app.crosstalk.ios.opening", scratch / "build", scratch / "opening.xcresult"
    # Release, as it goes out.
    if run("xcodebuild", "-quiet", "-project", "Crosstalk.xcodeproj", "-scheme", "CrosstalkMobileAudit", "-configuration", "Release",
           "-destination", "generic/platform=iOS Simulator", "-derivedDataPath", build, "-jobs", "4", "ARCHS=arm64", "DEVELOPMENT_TEAM=",
           "CODE_SIGN_IDENTITY=-", "COMPILER_INDEX_STORE_ENABLE=NO", "CT_BUNDLE_SUFFIX=.opening", "CT_APP_GROUP=group." + app,
           "CT_PUSH_GROUP=" + app + ".push", "CT_APNS_ENVIRONMENT=development", "build-for-testing", timeout=900):
        raise RuntimeError("Building the app failed.")
    bundle, = (build / "Build/Products").glob("*.xctestrun")
    done = threading.Event()
    udid = sim("create", "Crosstalk opening", *simulator("iphone", json.loads(sim("list", "runtimes", "-j"))["runtimes"]))
    try:
        sim("boot", udid)
        if run(*SIMCTL, "bootstatus", udid):
            raise RuntimeError("The disposable simulator did not start.")
        threading.Thread(target=notify, args=(udid, app, scratch / "notification.json", done), daemon=True).start()
        with preview_server(scratch) as code:
            prepare(bundle, {"CT_OPENING_LINK": f"http://127.0.0.1:{PREVIEW_PORT}/#pair={code}"})
            failed = run("xcodebuild", "-xctestrun", bundle, "-destination", "platform=iOS Simulator,id=" + udid, "-resultBundlePath", result,
                         "-only-testing:CrosstalkMobileAudit/Opening", "-parallel-testing-enabled", "NO", "-collect-test-diagnostics", "never",
                         "test-without-building", timeout=400)
        summary = json.loads(subprocess.check_output(["xcrun", "xcresulttool", "get", "test-results", "summary", "--path", result]))
        for failure in summary.get("testFailures", []):
            print(failure.get("failureText", "XCUITest reported an issue."))
        if failed or summary.get("passedTests") != 1:
            raise RuntimeError("The app didn't stay open.")
        print("The app stayed open: closed and opened again, and notifications tapped while it was open, in the background and closed.")
    finally:
        done.set()
        subprocess.run([*SIMCTL, "shutdown", udid], stderr=subprocess.DEVNULL)
        sim("delete", udid)


if __name__ == "__main__":
    with locks(), tempfile.TemporaryDirectory(prefix="ct-native-opening-", dir="/tmp") as directory:
        opening(Path(directory))
