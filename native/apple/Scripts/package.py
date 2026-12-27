"""Build the ad hoc universal Mac archive or the unsigned iPhone and iPad archive."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import zipfile

NATIVE = Path(__file__).resolve().parents[2]
ROOT = NATIVE.parent
sys.path.insert(0, str(NATIVE))
from test_hub import locks

OUTPUT = {"macos": "Crosstalk-macos.zip", "ios": "Crosstalk-ios-unsigned.ipa"}
SCHEME = {"macos": "CrosstalkMac", "ios": "CrosstalkiOS"}


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def build_number(revision="HEAD"):
    # Apple's format supports four digits, then two pairs of digits.
    n = int(os.getenv("GITHUB_RUN_NUMBER") or subprocess.check_output(
        ["git", "rev-list", "--count", revision], cwd=ROOT))
    require(0 < n < 99990000, "Build counter outside the bundle version range")
    return f"{1 + n // 10000}.{n // 100 % 100}.{n % 100}"


def space(minimum):
    require(shutil.disk_usage("/tmp").free >= minimum * 1024**3, "Apple packaging needs more free space")


def mac_icons(project):
    catalog = project / "Icons.xcassets"
    app = catalog / "AppIcon.appiconset"
    app.mkdir(parents=True)
    info = {"author": "xcode", "version": 1}
    (catalog / "Contents.json").write_text(json.dumps({"info": info}))
    images = []
    public = project.parents[1] / "web/public"
    for size in [16, 32, 128, 256, 512]:
        for scale in [1, 2]:
            name = f"icon-{size}@{scale}x.png"
            subprocess.run(["sips", "-Z", str(size * scale), public / "icon-macos-1024.png",
                            "--out", app / name], check=True, stdout=subprocess.DEVNULL)
            images.append(dict(idiom="mac", size=f"{size}x{size}", scale=f"{scale}x", filename=name))
    (app / "Contents.json").write_text(json.dumps({"images": images, "info": info}))


def stage(work, platform, revision, spec="project.yml", env=None):
    # No local projects, profiles, derived data, untracked resources or personal IDE state.
    snapshot = work / "sources.zip"
    subprocess.run(["git", "archive", "--format=zip", "-o", snapshot, revision,
                    "native/apple", "native/VERSION", "native/legacy.js",
                    "web/public/icon-square-1024.png", "web/public/icon-macos-1024.png"], cwd=ROOT, check=True)
    with zipfile.ZipFile(snapshot) as archive:
        archive.extractall(work)
    project = work / "native/apple"
    if platform == "ios":
        # Use exactly the project in the repository, including its generated iOS artwork.
        subprocess.run(["xcodegen", "generate", "--no-env", "--spec", spec], cwd=project, check=True, env=env)
        return project
    mac_icons(project)
    spec = json.loads(subprocess.check_output(["xcodegen", "dump", "--type", "json", "--no-env"], cwd=project))
    target = spec["targets"][SCHEME[platform]]
    # The Mac Share extension requires an App Group.
    target["dependencies"] = [entry for entry in target["dependencies"] if entry["target"] != "CrosstalkMacShare"]
    target["sources"].append("Icons.xcassets")
    target["settings"]["ASSETCATALOG_COMPILER_APPICON_NAME"] = "AppIcon"
    (project / "package.json").write_text(json.dumps(spec))
    subprocess.run(["xcodegen", "generate", "--spec", "package.json", "--no-env"], cwd=project, check=True)
    return project


def compile_app(work, platform, version, number, revision):
    project = stage(work, platform, revision)
    mac = platform == "macos"
    command = ["xcodebuild", "-quiet", "-project", "Crosstalk.xcodeproj", "-scheme", SCHEME[platform],
               "-configuration", "Release", "-destination", "generic/platform=" + ("macOS" if mac else "iOS"),
               "-derivedDataPath", work / "build", "-jobs", "2", "-disableAutomaticPackageResolution",
               "ARCHS=" + ("arm64 x86_64" if mac else "arm64"), "ONLY_ACTIVE_ARCH=NO",
               "MARKETING_VERSION=" + version, "CURRENT_PROJECT_VERSION=" + number,
               "DEVELOPMENT_TEAM=", "CODE_SIGNING_ALLOWED=NO", "CODE_SIGNING_REQUIRED=NO",
               "CODE_SIGN_IDENTITY=", "PROVISIONING_PROFILE_SPECIFIER=", "COMPILER_INDEX_STORE_ENABLE=NO",
               "DEBUG_INFORMATION_FORMAT=dwarf", "COPY_PHASE_STRIP=YES", "build"]
    subprocess.run(["df", "-h", "/System/Volumes/Data"], check=True)
    space(5.5)
    with subprocess.Popen(command, cwd=project, start_new_session=True) as process:
        try:
            while process.poll() is None:
                space(4.4)
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    continue
            require(process.returncode == 0, "Apple build failed")
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
    result = work / "build/Build/Products" / ("Release" if mac else "Release-iphoneos") / "Crosstalk.app"
    if mac:
        # Sign nested code first. A dash selects an ad hoc signature with no signing identity.
        for item in [*result.rglob("*.framework"), *result.rglob("*.appex"), result]:
            subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", item], check=True)
        return result
    payload = work / "Payload"
    payload.mkdir()
    result.rename(payload / result.name)
    return payload


def validate(app, platform, version, number):
    mac = platform == "macos"
    contents = app / "Contents" if mac else app
    plugins = sorted((contents / "PlugIns").glob("*.appex"))
    require(len(plugins) == (0 if mac else 1), "Unexpected embedded extensions")
    require(not list(app.rglob("demo.html")) and not list(app.rglob("fixtures")), "Examples in release")

    def check_arches(binary):
        arches = set(subprocess.check_output(["lipo", "-archs", binary], text=True).split())
        require(arches == ({"arm64", "x86_64"} if mac else {"arm64"}), f"Unexpected architectures {arches}")

    check_arches(contents / "Frameworks/CrosstalkKit.framework/CrosstalkKit")
    require(not list(app.rglob("*.mobileprovision")) and not list(app.rglob("*.provisionprofile")), "Unexpected profile")
    for bundle in [app, *plugins]:
        base = bundle / "Contents" if mac else bundle
        info = plistlib.loads((base / "Info.plist").read_bytes())
        require(info.get("CFBundleVersion") == number and info.get("CFBundleShortVersionString") == version,
                "Wrong bundle version")
        if bundle != app:
            require(info["CFBundleIdentifier"] == "app.crosstalk.ios.widgets", "Unexpected extension")
        if bundle == app:
            require(info.get("NSSpeechRecognitionUsageDescription"), "Missing dictation permission text")
            require(not mac or info.get("LSFileQuarantineEnabled") is True, "Missing macOS quarantine")
            require(info["CFBundleIdentifier"] == "app.crosstalk." + platform, "Unexpected application identifier")
            require("CFBundleIconFile" in info if mac else "CFBundleIcons" in info, "Missing application icon")
            # A single colour takes a few hundred bytes.
            require(mac or (app / "AppIcon60x60@2x.png").stat().st_size > 3000, "Blank application icon")
            if not mac:
                require(set(info["UIDeviceFamily"]) == {1, 2}, "Missing phone or tablet support")
                require(info.get("CTUpdates") == "", "This archive's updates don't come from TestFlight")
                require(info.get("NSPhotoLibraryAddUsageDescription"), "Saving a picture would ask for the whole photo library")
        binary = (base / "MacOS" if mac else base) / info["CFBundleExecutable"]
        check_arches(binary)
    if mac:
        subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
        for bundle in [app, *plugins, *app.rglob("*.framework")]:
            signature = subprocess.check_output(["codesign", "--display", "--verbose=2", bundle], stderr=subprocess.STDOUT)
            require(b"Signature=adhoc" in signature and b"Authority=" not in signature, "Unexpected signing identity")
    else:
        require(not list(app.rglob("_CodeSignature")), "Unexpected iOS signature directory")
        for item in app.rglob("*"):
            if item.is_file() and os.access(item, os.X_OK):
                require(b"LC_CODE_SIGNATURE" not in subprocess.check_output(["otool", "-l", item]),
                        "Unexpected iOS signature")


def launch_on_hosted_runner(app, work):
    # Normal first launch is limited to an empty, disposable GitHub-hosted runner.
    if os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
        return
    profile = work / "launch"
    profile.mkdir()
    process = subprocess.Popen([app / "Contents/MacOS/Crosstalk", "-ApplePersistenceIgnoreState", "YES"],
                               env=dict(os.environ, HOME=str(profile), CFFIXED_USER_HOME=str(profile)))
    try:
        time.sleep(8)
        require(process.poll() is None, "Packaged Mac application exited during launch")
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def package(platform, directory):
    # Anchor release sources, the version and the local build number to the same commit.
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    version = subprocess.check_output(["git", "show", revision + ":native/VERSION"], cwd=ROOT, text=True).strip()
    require(re.fullmatch(r"\d+\.\d+\.\d+", version), "Invalid native/VERSION")
    number = build_number(revision)
    destination = directory / OUTPUT[platform]
    require(not destination.exists(), "Choose an empty output directory")
    with locks(), tempfile.TemporaryDirectory(prefix="ct-native-package-", dir="/tmp") as temp:
        space(5.5)
        work = Path(temp)
        source = compile_app(work, platform, version, number, revision)
        archive = work / OUTPUT[platform]
        subprocess.run(["ditto", "-c", "-k", "--norsrc", "--keepParent", source, archive], check=True)
        with zipfile.ZipFile(archive) as bundle:
            require(bundle.testzip() is None, "Archive failed its CRC check")
            require(all(name.startswith(source.name + "/") for name in bundle.namelist()), "Unexpected archive root")
        unpacked = work / "check"
        subprocess.run(["ditto", "-x", "-k", archive, unpacked], check=True)
        app = unpacked / ("Crosstalk.app" if platform == "macos" else "Payload/Crosstalk.app")
        validate(app, platform, version, number)
        if platform == "macos":
            launch_on_hosted_runner(app, work)
        directory.mkdir(parents=True, exist_ok=True)
        with archive.open("rb") as src, destination.open("xb") as dst:
            shutil.copyfileobj(src, dst)
        print(f"Verified {destination.name}, version {version}, build {number}, {destination.stat().st_size} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=OUTPUT)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    package(args.platform, args.output.resolve())
