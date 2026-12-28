# Crosstalk on Android

This is an Android 8+ application. Compose draws the chat list, search, sections, menus, long-press actions, top and bottom bars and pairing form. A single Android System WebView loads the paired hub. It stays alive while the list is visible. The keyboard resizes the content area through window insets.

## Build and test

Use JDK 21, Android SDK command-line tools, platform 37.0 and build tools 36.0.0. Set ANDROID_HOME to that SDK. From this directory run

```sh
sdkmanager 'platforms;android-37.0' 'build-tools;36.0.0'
./gradlew --no-daemon testDebugUnitTest assembleDebug assembleDebugAndroidTest
```

The Gradle wrapper pins the distribution and checksum. The Android Gradle plugin compiles Kotlin for Android. The Compose compiler and Material 3 provide native layout and system colors. AndroidX Activity handles hosting and back navigation. AndroidX WebKit supplies an origin-scoped message listener and document-start injection. The JUnit, JSON and instrumentation libraries are only for tests. All direct versions are in [the build file](build.gradle.kts).

## Demo and pairing

In the debug app only, choose the example chats on the first screen. Release packages exclude these sample assets. The offline view uses the bundled [example messages](../protocol/fixtures) and [conversation](../protocol/demo.html). The [capture script](ci-screenshots.sh) requires a single disposable Android emulator and checks it is an emulator before installing the two debug APKs. Run it with Bash 5. The four output images go to `build/pictures`.

For live use, paste a pairing link or enter the address and code. Use only a disposable test hub during development. The app stores the sign-in in its private no-backup directory, encrypted with an Android Keystore key. The bridge accepts messages only from the main document of the paired application. It refuses redirects during pairing, never overrides certificate errors and requires a WebView that supports both bridge features. If those features are missing, update Android System WebView before trying again.

## Isolated hub test

Build the web app and both Android debug APKs first. On a Linux runner with one fresh, disposable Android phone emulator, run this command from the repository root.

```sh
python3 native/test_hub.py android
```

The wrapper starts the dedicated fixture hub and creates one test chat. It passes a single-use code to `ci-smoke.sh` on standard input. The script checks the emulator, temporarily maps its loopback port 8451 to the fixture hub with `adb reverse`, and selects only the hub instrumentation test. The test pairs through the native client, checks encrypted storage, starts the app, opens the Compose row, sends a request to the fake agent, selects Approve and verifies the decision in the conversation. The offline screenshot job runs its own test class and needs no server.

### Navigation and storage checks

The live check cancels an Android back gesture, commits another Back and opens the chat again from a page action. Then it picks Paper in device settings, types an unsent draft and stops the test app. A separate instrumentation process verifies both after restart. It checks that signing out erases the Android pairing and the profile’s stored theme and drafts. The app uses the default private WebView profile and HTTP cache. The Android keystore protects the pairing independently.

### Live previews

After the same builds, run this command from the repository root on a fresh CI emulator.

```sh
python3 native/test_hub.py android --pictures native/android/build/pictures
```

The launcher pairs once with the isolated fixture hub. The emulator also compares platform and page type sizes at 130% and 200%, then checks the largest type with high contrast, right-to-left layout and reduced motion. It switches the system between light and dark mode and takes twelve screenshots of the running app. Each appearance shows the list, conversation, chat settings sheet, Settings, a custom theme and a console theme. The files are named `a-android-<scene>-<scheme>.png`. The test removes its temporary pairing and profile after capture. The demo-only screenshot script is independent.

## Android integrations

Use **Settings → This app → Android notifications and shortcuts** to turn on chat alerts, a background connection, or direct sharing. All three are off initially. A push service receives the hub’s VAPID public key. The [UnifiedPush connector](https://unifiedpush.org/kdoc/connector/) handles the subscription and decryption. The [embedded FCM distributor](https://unifiedpush.org/kdoc/embedded_fcm_distributor/org.unifiedpush.android.embedded_fcm_distributor/-embedded-distributor-receiver/) can use that public key on Google Play devices without a Firebase project or an application-specific configuration file. The user can choose an installed distributor instead. The quiet connection uses the Android remote messaging foreground service and one authenticated socket per paired computer.

Notifications are grouped by chat. Android 11 and later also get conversation shortcuts. On Android 13 and later these stay off the launcher until chat shortcuts are enabled. The background connection restarts on boot or update, follows network changes and stops retrying a refused sign-in. A failed inline reply stays encrypted until its own chat draft is saved. An approval needs a matching request ID and tag, plus an unlocked device. A question opens the chat. Inline reply requires an explicit reply flag. The service acknowledges a note only after Android reports it as active. Launcher badges depend on the notification channel and the launcher.

AndroidX Window provides folding feature bounds. Glance draws the optional home-screen widget from an encrypted cache of names and status, without message text. Add the Crosstalk tile from Quick Settings. ZXing scans the pairing QR code locally. OkHttp handles notification sockets and streams file transfers without redirects. File downloads are restricted to the paired origin and supported hub routes. The photo picker, document picker and camera use Android activity results. To paste a picture, use the chat’s overflow menu. Incoming shares and drops ask for a destination, then place the content in an unsent draft.

A pairing link opens a confirmation naming the computer. Chat links may name a paired machine. The app keeps the web document during live socket recovery and asks the page to reconnect. A cold start offers retry, pairing, settings and a confirmed reset. Another computer can open temporarily with only its own sign-in. If the initial page cannot load, the app retries the paired root. Signing out clears the profile, encrypted session, offline rows and temporary shared files.

The isolated hub test now enables notifications only on its disposable emulator. It exercises the quiet service, receives a replayed approval from the fake agent, invokes the notification’s Approve action, checks the reply and the removed notification, and shares text from an Android intent. It resolves another approval outside the app and checks that Android removes the notification. The loopback test controller on port 8452 restarts the isolated hub with a changed web build. The test requires a new document, the unsent draft and exactly one copy of the original request and reply. It never registers for external push.

## Installing and updating

Download `Crosstalk-android.apk` from the project's release. Open it on your phone. If Android asks, enable **Install unknown apps** for the browser or Files app you used, then confirm the installation. You can switch that permission off again afterwards.

The app updates itself. The hub only names a release. The app gets the package straight from the project's GitHub release and requires the installed signer set, package name, a newer build and the version, size and SHA-256 digest listed in the release's `apps.json`. By itself it does so on a connection that isn't metered, and puts the new version in once the app has been left for two minutes and nothing is on its way (`SelfUpdate.kt`). Android 12 and later allow that without a question if Crosstalk may install apps. **Settings → This device → This app** shows how it stands, switches it off, and has **Install now**: the first time Android asks for that permission. Before Android 12 its own installer asks each time. Android keeps no older version, so a version that doesn't start can't be taken back. `ci-update.sh` has a disposable emulator do both ways with made-up newer builds.

## Distribution build

Run `./gradlew --no-daemon testDebugUnitTest assembleRelease` using the prerequisites above. The build produces `build/outputs/apk/release/Crosstalk-release-unsigned.apk`. It uses the three parts of [native/VERSION](../VERSION) as the major, minor and patch numbers, with a thousand build codes reserved per minor version. Bump this version for every new APK. The release workflow signs the artifact separately with Android Build Tools. The project signing key does not belong in this directory. A debug build has a different signer and cannot be updated by a release APK.

**Attach → A folder** uses Android's system folder picker. Crosstalk packages every readable file under the chosen folder, preserving its paths, then passes that ZIP to the same composer and unpacking flow as a web folder upload. Dragged or shared document directories use the same packer after you choose a chat. Providers need to grant access to the directory and its children. Unreadable files, short reads, cycles and unsafe names abort the whole attachment. As on the web, nested dependency installs and Git metadata are omitted. For a provider that cannot grant directory access, use **A zipped folder**.

After the twelve preview scenes the API 35 emulator runs Compose’s accessibility checks on the paired list and conversation. A thirteenth picture (`a-android-accessibility-dark.png`) records 200% text, an RTL app locale, high contrast and reduced motion. The preview script restores the disposable emulator's defaults afterwards.

For the longer memory check on the same idle Linux emulator worker, run `python3 native/android/measure.py` from the repository root after building the web app and both debug APKs. It opens the 300-chat fixture and checks that new text continues to arrive for 20 minutes. It records cold launch, chat opening and typing times, then samples proportional set size for the app and WebView processes every five minutes. It fails if it cannot identify a renderer. Use a fresh emulator with no other WebViews running.
