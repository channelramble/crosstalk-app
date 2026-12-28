"""The Mac app changes places with a newer version of itself: a good one, one that doesn't start, and one while it quits.

Builds the app once under a name of its own (app.crosstalk…trial), beside any Crosstalk that's installed. The newer versions
are the same app under higher numbers. Its window is on the screen for a minute. Nothing is paired and nothing is fetched.
"""
import json
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time

APPLE = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path[:0] = [str(APPLE.parent), str(APPLE / "Scripts")]
from preview import space
from test_hub import locks

LIBRARY = Path.home() / "Library"
REGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"


def run(*command, **options):
    return subprocess.run([str(part) for part in command], check=True, **options)


def build(scratch):
    space()
    run("xcodegen", "generate", cwd=APPLE)
    run("xcodebuild", "-quiet", "-project", "Crosstalk.xcodeproj", "-scheme", "CrosstalkMac", "-configuration", "Release",
        "-destination", "generic/platform=macOS", "-derivedDataPath", scratch / "build", "-jobs", "2", "ARCHS=arm64",
        "DEVELOPMENT_TEAM=", "COMPILER_INDEX_STORE_ENABLE=NO", "CODE_SIGN_IDENTITY=-", "CT_BUNDLE_SUFFIX=.trial",
        "CT_ADDITIONAL_SWIFT_FLAGS=CT_TRIAL", "build", cwd=APPLE, timeout=400)
    return scratch / "build/Build/Products/Release/Crosstalk.app"


def info(app):
    return plistlib.loads((app / "Contents/Info.plist").read_bytes())


def numbered(app, number, target, broken=False):
    """The same app under another number, signed again: on this Mac only."""
    run("/usr/bin/ditto", app, target)
    words = info(target)
    words["CFBundleShortVersionString"] = number
    (target / "Contents/Info.plist").write_bytes(plistlib.dumps(words))
    if broken:
        run("/usr/bin/clang", "-x", "c", "-", "-o", target / "Contents/MacOS/Crosstalk", input=b"int main(void) { return 1; }")
    run("/usr/bin/codesign", "--force", "--sign", "-", "--preserve-metadata=entitlements,flags", target, stderr=subprocess.DEVNULL)
    return target


def zipped(app):
    file = app.parent / "Crosstalk.zip"
    run("/usr/bin/ditto", "-c", "-k", "--keepParent", app, file)
    return file


def running(app):
    found = subprocess.run(["/usr/bin/pgrep", "-f", f"^{app}/Contents/MacOS/Crosstalk"], capture_output=True, text=True).stdout.split()
    return [int(pid) for pid in found]


def wait(what, ready, seconds=60):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = ready()
        if value:
            return value
        time.sleep(.3)
    raise TimeoutError("Timed out waiting for " + what)


def opened(app, zip, version, **words):
    given = dict(CT_TRIAL_ZIP=zip, CT_TRIAL_VERSION=version, **words)
    run("/usr/bin/open", "-g", *(part for key, value in given.items() for part in ("--env", f"{key}={value}")), app)
    return wait("the app to open", lambda: running(app))[0]


def quit_app(app):
    for pid in running(app):
        subprocess.run(["/bin/kill", str(pid)])
    wait("the app to quit", lambda: not running(app), 15)


def main():
    with locks(), tempfile.TemporaryDirectory(prefix="ct-update-", dir="/private/tmp") as directory:
        scratch = Path(directory)
        source = build(scratch)
        name = info(source)["CFBundleIdentifier"]
        if not name.endswith(".trial"):
            raise RuntimeError("Not the trial's own name: " + name)
        own = LIBRARY / "Application Support" / name / "Updates"

        def saved(key):
            found = subprocess.run(["/usr/bin/defaults", "read", name, key], capture_output=True, text=True)
            return found.stdout.strip() if found.returncode == 0 else None

        for number in ("98.0.0", "98.1.0", "99.0.0"):
            (scratch / number).mkdir()
        good, broken = (zipped(numbered(source, number, scratch / number / "Crosstalk.app", number == "99.0.0"))
                        for number in ("98.1.0", "99.0.0"))
        place = numbered(source, "98.0.0", scratch / "98.0.0/Crosstalk.app")
        version = lambda: info(place)["CFBundleShortVersionString"]
        # A made-up sign-in. A version that couldn't read it by itself would wait for an answer on the screen, and not come up.
        session = json.dumps(dict(machines=[dict(key="", name="Trial", url="http://127.0.0.1:9", token="made-up", home=True)]))
        read = lambda number: wait(f"{number} to read the sign-in", lambda: saved("trial-home-" + number), 20) == "http://127.0.0.1:9" or \
            sys.exit(f"{number} lost the sign-in.")
        try:
            first = opened(place, good, "98.1.0", CT_TRIAL_SESSION=session)
            wait("the newer version in its place", lambda: version() == "98.1.0")
            wait("the newer version to run", lambda: [pid for pid in running(place) if pid != first])
            wait("the word that it's up", lambda: saved("update-tried") is None and saved("update-failed") is None, 20)
            read("98.1.0")
            print("A newer version took the app's place, runs, and is signed in without a question.", flush=True)

            quit_app(place)
            subprocess.run(["/usr/bin/defaults", "delete", name, "trial-home-98.1.0"])
            opened(place, broken, "99.0.0")
            wait("the broken version in its place", lambda: version() == "99.0.0", 30)
            wait("the version before to come back", lambda: version() == "98.1.0", 90)
            wait("the version before to run", lambda: running(place))
            wait("the word about what happened", lambda: saved("update-failed") == "v99.0.0", 20)
            read("98.1.0")
            print("A version that doesn't start gave way to the one before, which runs again and knows why.", flush=True)

            quit_app(place)
            again = zipped(numbered(source, "98.2.0", scratch / "98.0.0/new/Crosstalk.app"))
            opened(place, again, "98.2.0", CT_TRIAL_QUIT="yes")
            wait("the app to quit by itself", lambda: not running(place), 30)
            if version() != "98.2.0":
                raise RuntimeError("Quitting left the newer version outside.")
            time.sleep(3)
            if running(place):
                raise RuntimeError("It opened again after the person quit.")
            run("/usr/bin/codesign", "--verify", "--deep", "--strict", place)
            run("/usr/bin/open", "-g", place)
            read("98.2.0")
            print("A version that waited went in while the app quit, and opens signed in.", flush=True)
        except Exception:
            print(json.dumps(dict(version=version(), running=running(place), tried=saved("update-tried"), failed=saved("update-failed"),
                                  folder=[str(p.relative_to(own)) for p in own.glob("*")] if own.is_dir() else None)), flush=True)
            raise
        finally:
            for pid in running(place):
                subprocess.run(["/bin/kill", str(pid)])
            subprocess.run([REGISTER, "-u", str(place)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            subprocess.run(["/usr/bin/defaults", "delete", name], stderr=subprocess.DEVNULL)
            while subprocess.run(["/usr/bin/security", "delete-generic-password", "-s", name + ".session"], capture_output=True).returncode == 0:
                pass
            for folder in ("Application Support", "Caches", "WebKit", "HTTPStorages"):
                shutil.rmtree(LIBRARY / folder / name, ignore_errors=True)
            shutil.rmtree(LIBRARY / "Saved Application State" / (name + ".savedState"), ignore_errors=True)


if __name__ == "__main__":
    main()
