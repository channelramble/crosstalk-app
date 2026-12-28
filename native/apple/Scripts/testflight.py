"""Build the iPhone and iPad app, and with it the Apple Watch app, with your own paid team and upload it to TestFlight, for testers inside your team only.

CT_NAME=yourname CT_TEAM=ABCDE12345 python3 Scripts/testflight.py
The steps around it are in docs/APPS.md, under "TestFlight". After a build in Xcode it knows both from there.
"""
import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile

import package
from package import ROOT, require

APPLE = ROOT / "native/apple"
# What Xcode says, and what helps. The first match counts.
HELP = [
    ("com.apple.security.application-groups entitlement", "Xcode can't make the App Group from here. Add it once at developer.apple.com/account/resources:\n"
     "under Identifiers a new App Group, group.{app}, then in the App Groups setting of {app}, {app}.share and {app}.widgets."),
    ("App record with bundle identifier", "Add the app once at appstoreconnect.apple.com: Apps, +, New App, iOS, any name that's free, the bundle ID {app}, any SKU."),
    ("cannot be registered to your development team", "Someone else has the name {app}. Choose another one with CT_NAME."),
    ("No Accounts", "Add your Apple ID in Xcode's settings, under the accounts."),
    ("session has expired", "Sign in to your Apple ID again in Xcode's settings, under the accounts."),
]


def saved(key):
    file = APPLE / "Version.xcconfig"
    found = re.search(rf"^{key} = \.?(\S+)$", file.read_text(), re.M) if file.exists() else None
    return found and found[1]


def advice(output, app):
    return next((help.format(app=app) + "\nThen run this again." for words, help in HELP if words in output), "")


def xcodebuild(arguments, cwd, app):
    done = subprocess.run(["xcodebuild", *map(str, arguments), "-allowProvisioningUpdates"], cwd=cwd,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    if done.returncode:
        lines = dict.fromkeys(line for line in done.stdout.splitlines() if "error:" in line)
        raise SystemExit("\n".join([*lines] or [done.stdout[-3000:]]) + "\n\n" + advice(done.stdout, app))


def rights(item):
    return plistlib.loads(subprocess.check_output(["codesign", "-d", "--entitlements", "-", "--xml", item], stderr=subprocess.DEVNULL))


def has_watch():
    """Xcode's watchOS part is a download of its own."""
    return "watchos" in subprocess.run(["xcodebuild", "-showsdks"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True).stdout


def check_watch(bundle, app, version, number):
    parts = {"": bundle, ".widgets": bundle / "PlugIns/CrosstalkWatchWidgets.appex", ".notifications": bundle / "PlugIns/CrosstalkWatchNotifications.appex"}
    require({*(bundle / "PlugIns").iterdir()} == {*parts.values()} - {bundle}, "Unexpected parts in the watch app")
    for suffix, item in parts.items():
        info, may = plistlib.loads((item / "Info.plist").read_bytes()), rights(item)
        require(info["CFBundleIdentifier"] == app + ".watchkitapp" + suffix, f"Unexpected identifier {info['CFBundleIdentifier']}")
        require((info["CFBundleShortVersionString"], info["CFBundleVersion"]) == (version, number), f"Wrong version of the watch's {item.name}")
        require(suffix == ".notifications" or (item / "PrivacyInfo.xcprivacy").is_file(), f"No privacy declaration in the watch's {item.name}")
        require(may["keychain-access-groups"][-1] == info["CTPushGroup"], f"The watch's {item.name} can't read its keys")
        if not suffix:
            require(info["WKCompanionAppBundleIdentifier"] == app and may["aps-environment"], "The watch app doesn't belong to this iPhone app")


def check(bundle, app, version, number, watch):
    """Every part has its version, its rights and what Apple asks an upload to declare."""
    watches = [*(bundle / "Watch").glob("*.app")]
    require(len(watches) == watch, "The watch app is missing" if watch else "Unexpected watch app")
    for item in watches:
        check_watch(item, app, version, number)
    parts = {"": bundle, ".widgets": bundle / "PlugIns/CrosstalkWidgets.appex", ".share": bundle / "PlugIns/CrosstalkShare.appex",
             ".notifications": bundle / "PlugIns/CrosstalkNotificationService.appex"}
    require({*(bundle / "PlugIns").iterdir()} == {*parts.values()} - {bundle}, "Unexpected parts in the app")
    for suffix, item in parts.items():
        info, may = plistlib.loads((item / "Info.plist").read_bytes()), rights(item)
        require(info["CFBundleIdentifier"] == app + suffix, f"Unexpected identifier {info['CFBundleIdentifier']}")
        require((info["CFBundleShortVersionString"], info["CFBundleVersion"]) == (version, number), f"Wrong version of {item.name}")
        if suffix == ".notifications":
            require(may["keychain-access-groups"][-1] == info["CTPushGroup"], "The notification service can't read its keys")
            continue
        require((item / "PrivacyInfo.xcprivacy").is_file(), f"No privacy declaration in {item.name}")
        require(may["com.apple.security.application-groups"] == [info["CTAppGroup"]] == ["group." + app], f"Wrong App Group for {item.name}")
        if not suffix:
            require(may["aps-environment"] and may["keychain-access-groups"][-1] == info["CTPushGroup"], "No instant notifications")
            require(info["CTUpdates"] == "testflight" and info["ITSAppUsesNonExemptEncryption"] is False, "Missing TestFlight settings")
    require((bundle / "Frameworks/CrosstalkKit.framework/PrivacyInfo.xcprivacy").is_file(), "No privacy declaration in CrosstalkKit")


def upload(name, team, send):
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    version = subprocess.check_output(["git", "show", revision + ":native/VERSION"], cwd=ROOT, text=True).strip()
    number = package.build_number(revision)
    app = "app.crosstalk.ios." + name
    # For the build Xcode signs with your development certificate. The export signs it again, and turns push to production.
    settings = {"MARKETING_VERSION": version, "CURRENT_PROJECT_VERSION": number, "DEVELOPMENT_TEAM": team, "CT_APP_GROUP": "group." + app,
                "CT_PUSH_GROUP": f"{team}.{app}.push", "CT_APNS_ENVIRONMENT": "development", "CT_UPDATES": "testflight",
                "COMPILER_INDEX_STORE_ENABLE": "NO"}
    watch = has_watch()
    if not watch:
        print("Without the Apple Watch app: Xcode hasn't got its watchOS part. This gets it: xcodebuild -downloadPlatform watchOS")
    with package.locks(), tempfile.TemporaryDirectory(prefix="ct-testflight-", dir="/tmp") as temp:
        package.space(5.5)
        work = Path(temp)
        project = package.stage(work, "ios", revision, "watch.yml" if watch else "push.yml", dict(os.environ, CT_NAME=name))
        archive = work / "Crosstalk.xcarchive"
        print(f"Building Crosstalk {version} ({number}) as {app}.", flush=True)
        xcodebuild(["-quiet", "-project", "Crosstalk.xcodeproj", "-scheme", "CrosstalkiOS", "-configuration", "Release",
                    "-destination", "generic/platform=iOS", "-archivePath", archive, "-derivedDataPath", work / "build",
                    "-jobs", "4", *map("=".join, settings.items()), "archive"], project, app)
        check(archive / "Products/Applications/Crosstalk.app", app, version, number, watch)
        options = work / "options.plist"
        # If this build number was used before, Xcode takes the next free one.
        options.write_bytes(plistlib.dumps({"method": "app-store-connect", "destination": "upload" if send else "export", "teamID": team,
                                            "signingStyle": "automatic", "testFlightInternalTestingOnly": True}))
        print("Uploading it." if send else "Signing it for TestFlight.", flush=True)
        xcodebuild(["-exportArchive", "-archivePath", archive, "-exportOptionsPlist", options, "-exportPath", work / "export"], work, app)
    print("Done. Apple prepares it for some minutes, then TestFlight has it." if send else "It would go through. Nothing was uploaded.")


def push_key(file, name, team):
    """Give your push key to the hub on this computer. It notices the file by itself."""
    key = re.fullmatch(r"AuthKey_([A-Z0-9]{10})\.p8", file.name)
    home = Path(os.getenv("CROSSTALK_HOME") or Path.home() / ".crosstalk")
    require(key and file.is_file(), "Choose the key as Apple named it: AuthKey_, ten letters and digits, .p8.")
    require(home.is_dir(), "Run this on the computer Crosstalk runs on.")
    new = home / "apple-push.json.new"
    with open(os.open(new, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as out:
        json.dump({"keyId": key[1], "teamId": team, "topic": "app.crosstalk.ios." + name, "environment": "production",
                   "privateKey": file.read_text()}, out)
    new.replace(home / "apple-push.json")
    print("Notifications come at once from the next time you open the app on your iPhone.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="build and sign it, but don't upload it")
    parser.add_argument("--push-key", type=Path, metavar="FILE", help="only give this APNs key (.p8) to the hub on this computer")
    args = parser.parse_args()
    name, team = os.getenv("CT_NAME") or saved("CT_BUNDLE_SUFFIX"), os.getenv("CT_TEAM") or saved("DEVELOPMENT_TEAM")
    if not re.fullmatch(r"[A-Za-z0-9-]+", name or ""):
        sys.exit("Give the app a name of its own: CT_NAME=yourname (letters, digits and hyphens).")
    if not re.fullmatch(r"[A-Z0-9]{10}", team or ""):
        sys.exit("Give your team ID: CT_TEAM=, the ten letters and digits under Membership at developer.apple.com/account.")
    if args.push_key:
        push_key(args.push_key, name, team)
    else:
        upload(name, team, not args.check)
