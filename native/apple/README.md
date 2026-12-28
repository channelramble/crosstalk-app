# Crosstalk on Apple platforms

The iPhone and iPad app supports iOS 18 and later. The Mac app supports macOS 15 and later. The two app targets share the Swift code in `Kit`. There are no third-party runtime dependencies. XcodeGen 2.46.0 turns `project.yml` into the Xcode project, keeping machine-specific project state out of Git.

## Build and preview

Run these commands from `native/apple` on a Mac with Xcode 27, the iOS 27 simulator runtime and XcodeGen installed. This build targets an Apple silicon Mac’s simulator.

```sh
swift test --jobs 2
xcodegen generate
xcodebuild -project Crosstalk.xcodeproj -scheme CrosstalkiOS -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath DerivedData \
  -jobs 2 ARCHS=arm64 COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= build

```

The app contains no example pages or command-line preview mode. The review commands below compile a separate, temporary app with its own identity.

## Integration tests

Install the repository's Bun dependencies and run `bun run build:web` at the repository root first. The following commands require Python 3.9 or newer and wait for both project test locks. Only run one at a time.

```sh
python3 Scripts/e2e.py ios
python3 Scripts/e2e.py mac
```

Each invocation starts the repository's isolated browser test hub and production web assets on loopback, creates one fake Codex chat and obtains one disposable pairing code. The test runs UIKit or AppKit with a real WebKit view, an in-memory sign-in store, and the same Swift bridge the apps use. It pairs, verifies the page consumed its one-time session, opens the chat using a list action, sends a message in the web composer, answers the simulated request through the replayed notification, checks withdrawal and the reply, exports the chat, disconnects and restores the test app’s link to the hub without losing a draft, checks automatic recovery after a change of web bundle, uploads a nested folder via the directory input, verifies back navigation and disconnects. The test does not drive SwiftUI gestures or use a device account. The runner removes its temporary home, build products and simulator when finished.

## Live review and restart checks

With the production web bundle built, run these commands one at a time. The Mac run brings the review window forward and captures only that app window. Each mobile run creates and then deletes a simulator. A simulator needs additional free space for its own data.

```sh
python3 Scripts/preview.py mac --pictures DerivedData/live
python3 Scripts/preview.py iphone --pictures DerivedData/live
python3 Scripts/preview.py ipad --pictures DerivedData/live
```

The review build uses a distinct application identifier, an isolated WebKit profile and an in-memory sign-in. It pairs to a temporary loopback hub, captures six live screens in each appearance, chooses a theme, types a draft and restarts. The next process checks both persisted values and verifies that signing out erases the profile. Omit `--pictures` to skip the captures.

The runner also measures the time from requesting the page to receiving the first populated list, then two reloads. It compares a separate WebKit process running the ordinary site with the same synthetic chats, sampled every 20 ms until its rows appear. Those numbers exclude pairing and process startup. They are useful for investigating page load time, not a full cold launch benchmark.

## Bridge boundaries

Each window owns a web view. Windows share the app’s persistent WebKit profile and normal HTTP cache so that drafts and theme choices survive closing the app. Choosing Sign out unloads the windows and erases that profile before pairing again. When the home computer ends the sign-in, the app keeps the profile and offers the other computers while waiting for a new pairing code. The pairing request uses the system trust store and refuses redirects. Only the paired root page in the main frame receives the host descriptor and the one-time sign-in data. Changes of screen within that page use URL fragments. The native message receiver checks the current page, source frame, scheme, hostname and port. Navigation to an external web page requires a link tap or an explicit open request. Credentials are stored as one private Keychain item and are removed on explicit sign-out.

The list and toolbar keep the order, labels and action identifiers sent by the web app. A role, symbol or feature that a client does not know must not become an executable action on the host. Each app declares only the surfaces and capabilities it implements. A web-only theme returns control of the entire interface to the page.

## Notifications

Turn on **Notifications on this device** in Settings → This device → This app. Permission is requested at that point. While the app runs, each paired machine has a separate authenticated notes connection. Prompts are acknowledged only after the system accepts the notification. A question opens its conversation. A structured approval can offer Approve or Deny. A completed agent response that supports a reply offers the system’s reply field. All three actions require authentication. An inactive connection retries with increasing delays.

On iPhone and iPad, app refresh checks for pending approvals when the system grants background time. For immediate delivery while the app is suspended, a signed build with Apple push support and an APNs-enabled hub are both needed. Without that setup, use the installed web app for instant notifications. The simulator review builds never register for push or read a saved sign-in.

The default build uses ad hoc signing and leaves the push group empty. For a separately provisioned build, enable Push Notifications on the application and Keychain Sharing on the application and notification service extension. Pass the following settings to the signed build using the matching provisioning profiles.

| Build setting | Value |
| --- | --- |
| `CT_PUSH_GROUP` | A dedicated Keychain access group with the team's application prefix, identical in the two profiles |
| `CT_IOS_ENTITLEMENTS` | `iOS/Push.entitlements` |
| `CT_EXTENSION_ENTITLEMENTS` | `NotificationService/Shared.entitlements` |
| `CT_APNS_ENVIRONMENT` | `development` for development profiles or `production` for distribution |

The service extension reads only the per-hub push decryption keys from that access group. Device sign-ins remain in the app's own Keychain group. Apple receives a generic alert with the encrypted payload. The extension keeps the generic alert whenever it cannot authenticate and decode a payload.

The ordinary Swift tests require Bun on the command path. They include a round trip with the repository's Bun push encoder and a freshly generated test recipient, entirely on the machine. No APNs account, push service or persistent key is involved. The WebKit integration test uses the test hub's stream and a simulated user action, bypassing the system's notification presentation and lock screen.

## iPhone and iPad extensions

The default `xcodegen generate` command creates the app icon from the square artwork in `web/public` and embeds only a WidgetKit extension for Live Activities. This is also the project used for the unsigned IPA. A paid team can add Share, chat widgets and a Control Center button with `xcodegen generate --spec groups.yml`. To include all of these plus the notification service, run `xcodegen generate --spec push.yml` instead. Both commands regenerate the project. Use your own identifiers and matching profiles for the app and every embedded extension. `Scripts/testflight.py` does all of this for a TestFlight build ([steps](../../docs/APPS.md#testflight)). The main app includes Ask Crosstalk and New Chat intents. The widget shows only titles and status words for chats that are working or need attention. One small Live Activity stands for the chats you opened while they work: what needs your OK first, then what has worked longest. While the app is open it follows the page. With an Apple push key on the hub (see Notifications), the hub keeps it right after that too, and sends Apple no chat names. Without one, iOS marks it as old after three minutes.

To share drafts and widget data in a provisioned build, assign the same App Group to the app, Share extension and widgets. Set `CT_APP_GROUP` at project level to that group. Both optional specs supply the entitlement file paths. For push, configure the shared Keychain group and APNs environment from the table above as well. The default ad hoc test build does not have a provisioned App Group.

Sharing saves a protected draft. Open Crosstalk and select a chat to review the draft before sending. A draft is discarded on sign-out or explicit deletion. Incomplete transfers are cleaned up after 24 hours. Completed drafts stay until accepted, discarded or signed out. A paired hub’s login is never stored in a widget, activity, shared draft or custom URL.

On the pairing screen, scan a QR code from a trusted computer or paste the link. The confirmation shows the computer address. Each iPad window remembers its conversation using an opaque fingerprint. An explicit chat link or notification takes precedence when opening the window.

## Release archives

The downloadable Mac archive is ad hoc signed. Services → Add to Crosstalk and dropping files onto the Dock icon work without an App Group. The sandboxed Share extension is only included when building the full Xcode project. To enable it, assign an App Group to both targets and set `CT_APP_GROUP`, `CT_MAC_ENTITLEMENTS=Mac/Crosstalk.entitlements` and `CT_MAC_SHARE_ENTITLEMENTS=Mac/ShareExtension/Share.entitlements` using a team allowed to sign both identifiers.

The unsigned iPhone/iPad archive contains the app and a WidgetKit extension for Live Activities. New Chat and Ask Crosstalk run inside the app and use its local protected inbox. Share, chat widgets, Control Center and push need a team-provisioned build from this project as described above. The release job excludes these unavailable features instead of showing inactive choices.

To install an unsigned IPA with an existing signing workflow, provide matching development profiles for both the app and the embedded widget extension. Use the same team and an extension identifier prefixed by the app identifier. The signing tool must embed those profiles, sign the frameworks and widget before the main app, and install on a device registered with that team. Keep the same identifiers when updating. If you do not have a signing workflow, build directly from this project in Xcode with your own team.

## Compare text sizes

Run `python3 -B Scripts/scale.py iphone` or `python3 -B Scripts/scale.py ipad` to compare a real message, approval header, button and placeholder against native labels of each element’s nominal size. The test also checks for vertical placeholder clipping. A fresh simulator uses the nearest Dynamic Type categories to 130% and 200%. The test prints the measured percentage and fails on a difference greater than one point. On a Mac, `python3 -B Scripts/scale.py mac` passes 13, 17 and 26 points through the temporary app’s NSSystemFontSize launch argument and reads an unchanged AppKit label in each process. The command never changes Mac system settings.
