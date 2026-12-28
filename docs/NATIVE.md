# How the native apps work

This is the technical guide: how the apps are put together, built, tested and released. To install one, pair it or fix a problem with it, read [Crosstalk as an app](APPS.md).

## Check a download

Find your package, `SHA256SUMS` and `SHA256SUMS.sig` in the **same** [project release](https://github.com/channelramble/crosstalk-app/releases/latest). Check the signature before trusting the checksum. For example, in a directory with just those files, use OpenSSL 3 or newer and Python 3. (The `openssl` that comes with a Mac is LibreSSL and can't check this signature. `brew install openssl` has the right one.) Replace the example package name with yours. Use the public key from an independently trusted copy of [the updater](../hub/src/selfUpdate.ts) if the project has rotated its keys.

```sh
python3 -c 'import base64,pathlib; pathlib.Path("release.der").write_bytes(base64.b64decode("MCowBQYDK2VwAyEATsmjDiyf6XOvgvjT6pLBZPL6AuyohLDMFRG8cIEuVHI="))'
openssl base64 -d -in SHA256SUMS.sig -out sums.sig
openssl pkeyutl -verify -pubin -inkey release.der -keyform DER -rawin -in SHA256SUMS -sigfile sums.sig
```

Stop if OpenSSL reports an error. Then check the package itself.

```sh
python3 - Crosstalk-macos.zip <<'PY'
import hashlib, pathlib, sys
file = pathlib.Path(sys.argv[1])
lines = pathlib.Path("SHA256SUMS").read_text().splitlines()
expected = [line[:64] for line in lines if line[64:] == "  " + file.name]
with file.open("rb") as src:
    h = hashlib.sha256()
    for block in iter(lambda: src.read(1024 * 1024), b""):
        h.update(block)
if expected != [h.hexdigest()]:
    sys.exit("Checksum missing or different. Do not open this file.")
print("Checksum matches.")
PY
```

On Windows, after signature verification, use `Get-FileHash .\Crosstalk-windows-x64-setup.exe -Algorithm SHA256` in PowerShell. Match all 64 hexadecimal characters on the corresponding filename line. Stop if the name is missing, duplicated or different. For an unverified package, use the web app.

## What runs where

SwiftUI with UIKit or AppKit, Jetpack Compose, WinUI 3 and GTK 4 with libadwaita draw platform controls. One embedded browser per window renders the conversation, composer and detailed settings supplied by the paired hub. The hub owns chat history and agent operations. The browser uses the same page without a host. A client advertises supported surfaces and platform capabilities before the page starts. The [protocol](../native/PROTOCOL.md) describes the data and the matching actions. New controls can appear through the hub without shipping another binary.

The app holds the pairing session in platform storage. The page gets its own session in memory and keeps device preferences and unsent text in the app’s web profile. Signing out yourself clears the profile. If the home computer ends your session, your drafts, settings and other computers stay on the device. Pair again using the address shown or open another trusted computer. Unsent attachments and active editor state require care during a reload. The app can reload a saved home-chat draft automatically after a hub update when no transient work would be lost. Other screens keep the reload banner.

## Build and test

Start in a clean checkout at the repository root. Install Bun, Python 3 and the relevant platform tools. The integration checks start a temporary hub, fake agents and private web assets on loopback. Use the repository’s test environment and a disposable machine or simulator. Never run an installed-package test on a personal computer.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build:web
bun run test
bun run test:browser -- native.spec.ts
bun test native/scripts/release.test.ts
```

### Mac

![The Mac app in dark mode: the chat list, a chat, and a file change waiting for approval](images/native-mac.webp)

Use Xcode 27 and XcodeGen 2.46.0. The hosted build verifies the archive checksum before running XcodeGen. The package script takes the committed source at HEAD and checks every bundled binary for Intel and Apple silicon support. It verifies the ad hoc signature after extracting the archive.

```sh
(cd native/apple && swift test --jobs 2)
python3 -B native/apple/Scripts/e2e.py mac
python3 -B native/apple/Scripts/preview.py mac --pictures pictures
python3 -B native/apple/Scripts/package.py macos dist
```

If you replace the app by hand, macOS asks once whether the new copy may read your saved sign-in. Choose **Always Allow** if you trust it. An update the app makes itself asks nothing: the old version hands the sign-in to the new one through a pipe, which puts it in the keychain as its own. `python3 -B native/apple/Scripts/update.py` tries that with a build under a name of its own: a good version, one that doesn't start and one that goes in while the app quits. If macOS doesn't open a download, choose **Open Anyway** in **System Settings → Privacy & Security** after verifying the download.

The Mac archive supports Services and Dock drops. For the Share menu extension, open the full project, assign the same App Group to the app and extension and set `CT_APP_GROUP`, `CT_MAC_ENTITLEMENTS=Mac/Crosstalk.entitlements` and `CT_MAC_SHARE_ENTITLEMENTS=Mac/ShareExtension/Share.entitlements` with matching profiles.

In an idle test session, run `python3 -B native/apple/Scripts/performance.py --native-only --seconds 1200` for a streamed reply, typing latency and resident memory. Use `--runs 3` without those flags to alternate between the app and the plain page. Summed RSS can count shared pages more than once.

### iPhone and iPad

The default project generates the app icon and includes the app, in-app Shortcuts and the widget extension for Live Activities. It needs no App Group. From a fresh checkout with Xcode and XcodeGen installed, check an unsigned simulator build with these commands.

```sh
cd native/apple
xcodegen generate
xcodebuild -scheme CrosstalkiOS -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

For a paid team, choose one of these optional configurations in `native/apple` before opening Xcode. Each command regenerates the project, so choose the configuration before editing signing settings.

| Command | Included features | Setup |
|---|---|---|
| `xcodegen generate --spec groups.yml` | Adds Share, chat widgets and Control Center | Assign the same App Group to the app, Share and widget targets. Set `CT_APP_GROUP` to its identifier. |
| `xcodegen generate --spec push.yml` | Also adds the notification service | Set up the same App Group, then follow [Apple capabilities](../native/apple/README.md) for push and the shared Keychain group. |

To run on your own device, follow [the steps for iPhone and iPad](APPS.md#iphone-and-ipad). `CT_NAME` gives the app and its extensions identifiers of your own, `app.crosstalk.ios.yourname` and below. `Scripts/prepare.sh` keeps this name and the team you choose in Xcode in `Version.xcconfig`, which Git ignores, so the project can be generated again.

`Scripts/testflight.py` builds the `push.yml` configuration for [TestFlight](APPS.md#testflight) from the current commit and uploads it, for testers inside your own team. With `--check` it stops before the upload. It passes the App Group, the Keychain group and `CT_UPDATES=testflight`, which makes the app leave its updates to TestFlight.

The downloadable IPA is unsigned. Opening it in Safari does not install it. When signing an existing IPA, provide matching profiles for the app and embedded Live Activities extension. Sign frameworks and the extension before the containing app. Keep bundle identifiers stable across updates.

Run these development checks from the repository root.

```sh
python3 -B native/apple/Scripts/e2e.py ios
python3 -B native/apple/Scripts/opening.py
python3 -B native/apple/Scripts/preview.py iphone --pictures pictures
python3 -B native/apple/Scripts/preview.py ipad --pictures pictures
python3 -B native/apple/Scripts/package.py ios dist
```

`Scripts/opening.py` is the one that runs the app as it goes out, with notifications on: it's closed and opened again, and opened by a notification. Run it before an upload to TestFlight. The previews never ask for notifications, and iOS ends an app for some mistakes only then.

The Apple test harness keeps simulator review profiles separate. Use `python3 -B native/apple/Scripts/audit.py iphone --pictures pictures` for the UI audit. Substitute `ipad` or `mac` for the other targets. The Mac test runner needs UI automation access. A window-only picture does not establish that the audit passed. Apple previews use a separate loopback port (18451) from the browser tests (8451). A manual run of the Native previews workflow also runs these audits on a hosted Apple silicon Mac, using the simulator runtime already there. The job keeps only its short report and the test windows. A captured window alone still counts as an incomplete audit.

### Android

Use JDK 21 and the [Android SDK versions in the build instructions](../native/android/README.md). The release build is unsigned until the separate signing job runs. Use a disposable emulator for the last two commands.

```sh
(cd native/android && ./gradlew --no-daemon testDebugUnitTest assembleDebug assembleDebugAndroidTest assembleRelease)
python3 native/test_hub.py android
python3 native/test_hub.py android --pictures native/android/build/pictures
```

### Windows

![The Windows app: the chat list, a chat, and a file change waiting for approval](images/native-windows.webp)

Use Windows with the .NET 10 SDK, Windows SDK, WebView2 Runtime, PowerShell 7 and Inno Setup 6. The [Windows guide](../native/windows/README.md) covers installation, shortcuts and tests. Each per-user package includes an uninstaller. The test profile never needs a production password or a signed-in hub.

```powershell
./native/windows/verify.ps1 -BuildOnly
python native/test_hub.py windows-core
python native/test_hub.py windows --pictures pictures
python native/test_hub.py windows
./native/windows/package.ps1 -Output "$PWD/dist"
```

### Linux

![The Linux app on GNOME in dark mode: the chat list, a chat, and a file change waiting for approval](images/native-linux.webp)

If the window opens blank on NVIDIA graphics or in a virtual machine, try `WEBKIT_DISABLE_DMABUF_RENDERER=1 crosstalk-desktop`. For Flatpak use `flatpak run --env=WEBKIT_DISABLE_DMABUF_RENDERER=1 app.crosstalk.Linux`.

Use Ubuntu 24.04 and the [GNOME dependencies](../native/linux/README.md). The installed check uses the package’s specific AppArmor profile. Keep WebKit’s sandbox enabled. In a disposable Ubuntu runner with user namespace restrictions enabled, run the following after building the web assets.

```sh
python3 native/linux/package.py all dist
sudo apt install ./dist/crosstalk_*_all.deb
/usr/bin/python3 -B native/linux/installed.py pictures
```

## Releases and updates

The optional jobs each have a 40-minute deadline. On disposable runners the workflow opens the Mac app from the extracted archive, installs and opens the Windows x64 and Linux packages, and launches a test-signed copy of the Android release APK. The test key is destroyed before the signing job. The x64 worker cannot run the Windows ARM64 binary. An unsigned device IPA cannot run in a simulator. Those builds have package checks, with simulator tests in the separate preview workflow.

Increment [native/VERSION](../native/VERSION) for a new app version. Regenerate the Apple project with XcodeGen after a version change. The release workflow supplies its increasing run number as the build counter. Local Android builds use the version components instead. The workflow compares the committed native tree with the previous stable release. Changes trigger the optional platform builds. Unchanged native code uses the prior signed manifest and verifies each file before copying it. If a package is missing there, all of them are built again, and the previous package stands in for a build that fails. Android signing is isolated from compilation. A new APK is omitted when the project’s signing secrets are absent. A missing optional package leaves the hub release available.

Only the final job can create a release. It signs one list of checksums for the hub, installers, client packages and `apps.json`. Existing releases are never overwritten. The manifest names each available package, version, minimum hub version, size, SHA-256 and notes. The hub verifies the list and manifest during its update check. A paired personal device can request this information using `GET /api/native`.

The page tells the app about a release, and the app does the rest: [the contract](../native/PROTOCOL.md#apps-that-update-themselves) says what each one has to do. It takes a fixed package from the project’s GitHub release and verifies it independently. Desktop clients check the release signature. Android requires an APK matching the installed signer, package and a newer build. A failed check stops the update and leaves the app as it is.

| | How it changes places | A real update, tried by |
| --- | --- | --- |
| Mac | Swaps the two apps in one step (`Kit/SelfUpdate.swift`) | `Scripts/update.py`, on any Mac |
| Windows | Runs the setup program without questions. It keeps the version before until the new one is up (`App/SelfUpdate.cs`, `Setup.iss`) | `update.ps1`, in the preview workflow |
| Linux | Runs the newer signed package from the person’s data folder, checked again at every start (`selfupdate.py`, `start.py`) | `installed_update.py`, in the preview workflow |
| Android | Hands the package to Android, which asks nothing from version 12 on if Crosstalk may install apps (`SelfUpdate.kt`) | `ci-update.sh`, in the preview workflow |
