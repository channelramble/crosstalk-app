# Crosstalk as an app

The apps show the same chats as the web app, with your system's own chat list, menus, share sheet, file picker and
notifications. Your agents keep running on your computer, so [set Crosstalk up there](GETTING-STARTED.md) first. You
don't need an app to use Crosstalk: the page in your browser does the same.

New features reach the apps when Crosstalk on your computer updates, just like the web app. The app itself changes rarely,
and [updates itself](#updates).

- [Get it](#get-it): [Mac](#mac) · [Windows](#windows) · [Linux](#linux) · [Android](#android) · [iPhone and iPad](#iphone-and-ipad) · [Apple Watch](#apple-watch)
- [Pair it](#pair-it) · [Notifications](#notifications) · [Look](#look) · [Updates](#updates) · [If something doesn't work](#if-something-doesnt-work)

## Get it

On the device you want it on, open Crosstalk in the browser and go to **Settings → This device → Get the app**. It picks
the right file from the [newest release](https://github.com/channelramble/crosstalk-app/releases/latest). If your device
isn't listed there yet, keep using the page.

The apps come straight from this project, not from a store, so your system asks once whether you trust them. If you'd
like to be sure of a file first, [check its signature](NATIVE.md#check-a-download).

### Mac

macOS 15 or newer.

1. Open the ZIP and drag **Crosstalk** into **Applications**.
2. Open it. If macOS says it couldn't check the app, choose **Done**, then **Open Anyway** in **System Settings → Privacy
   & Security**.

### Windows

Windows 10 or 11. Run the setup file: most PCs need the one for Intel or AMD. If Windows says it protected your PC, choose
**More info → Run anyway**. It installs for your user only, without an administrator.

### Linux

- **Ubuntu 24.04, Debian 13 or newer:** open the `.deb` with your software manager, or run
  `sudo apt install ./crosstalk_*_all.deb`.
- **Other systems with an Intel or AMD processor:** the Flatpak, `flatpak install --user ./Crosstalk.flatpak`.

Your desktop needs a password store (GNOME Keyring, KeePassXC or KDE's wallet): that's where your sign-in is kept.

### Android

Android 8 or newer. Open the APK. Android asks you to allow your browser to install apps. You can turn that off again
afterwards. For its own updates, Crosstalk asks for the same once.

### iPhone and iPad

iOS 18 or newer. Apple only runs apps from outside its store if you sign them yourself, so **the web app on your Home
Screen is the easy way**: open Crosstalk in Safari, choose **Share → Add to Home Screen** and pair from the new icon. It
has every feature, and it gets notifications at once.

For the native app you need a Mac with Xcode 27, [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`)
and an Apple ID.

1. In Terminal, with a word of your own instead of `yourname` (letters and digits):

   ```sh
   git clone https://github.com/channelramble/crosstalk-app.git
   cd crosstalk-app/native/apple
   CT_NAME=yourname xcodegen generate
   open Crosstalk.xcodeproj
   ```

2. Add your Apple ID in Xcode's settings, under the accounts.
3. Click **Crosstalk** at the top of the file list. For the targets **CrosstalkiOS** and **CrosstalkWidgets**, open
   **Signing & Capabilities** and choose your team.
4. Connect the iPhone, choose **CrosstalkiOS** and your iPhone at the top of the window, and press **Run**. The first time,
   the iPhone wants **Developer Mode** (Settings → Privacy & Security) and your trust in your own Apple ID (Settings →
   General → VPN & Device Management).

With a free Apple ID the app stops opening after 7 days, until you press **Run** again. To update the app, run `git pull` and
`xcodegen generate` in the same folder, then press **Run**: your name and team are kept. If you already have a way to sign
apps, each release also has an unsigned `.ipa`.

#### TestFlight

With a paid developer account the app installs and updates like any other, without a cable or the 7 days. It also has
everything: notifications at once, Crosstalk in the Share menu, widgets, a button for Control Center and the [Apple
Watch app](#apple-watch). Only people in your own developer team can install it.

1. Add your Apple ID in Xcode's settings, under the accounts.
2. In the folder `native/apple`, with a word of your own and the team ID that
   [your developer account](https://developer.apple.com/account) shows under Membership:

   ```sh
   CT_NAME=yourname CT_TEAM=ABCDE12345 python3 Scripts/testflight.py
   ```

   The first time it stops twice, and says what to add on Apple's website: the App Group, then the app in App Store Connect.
   Run it again after each. If App Store Connect says an agreement is outdated, accept the new one under **Business** first.
3. In [App Store Connect](https://appstoreconnect.apple.com), open the app's **TestFlight** page, add a group under
   **Internal Testing** with automatic distribution, and add yourself to it.
4. On the iPhone, get **TestFlight** from the App Store, accept the invitation and install Crosstalk.
5. For notifications at once, add a key for the Apple Push Notifications service (APNs) under **Keys** in your developer
   account and download it. Then, on the computer Crosstalk runs on:

   ```sh
   CT_NAME=yourname CT_TEAM=ABCDE12345 python3 Scripts/testflight.py --push-key ~/Downloads/AuthKey_ABC123DEFG.p8
   ```

A build works for 90 days. To update, run `git pull` and the command from step 2 again.

### Apple Watch

The watch app comes with the iPhone app from [TestFlight](#testflight). To build it, Xcode needs its watchOS part once:
`xcodebuild -downloadPlatform watchOS`. Open it on the watch with the iPhone near: it signs itself in. It shows your
chats, lets you answer and approve, and has complications for your watch face.

Away from the iPhone, a watch can't reach your computer by itself, because it can't join Tailscale. **Settings → This device →
Apple Watch → Works without the iPhone** opens a small address on the internet that answers only your watch. Everything the
two send each other is sealed on the way.

## Pair it

1. On your computer, open Crosstalk in the browser: **Settings → This device → Paired devices → Pair a new device**. Or run
   `crosstalk-hub pair` in a terminal.
2. On a phone, scan the QR code in the app. On a computer, paste the link, or type the address and the code.

The app keeps its own sign-in, apart from the one in your browser. Computers you add under **Settings → Machines** share one
chat list.

## Notifications

Turn them on in the app under **Settings → This device → Notifications**. If this device also gets them from the web app,
turn them off there, or each one comes twice.

| | While the app is in the background | After you quit it |
| --- | --- | --- |
| Mac | At once, also with all its windows closed | None |
| Windows | At once, from the system tray | None |
| Linux | At once. With all its windows closed, only if you allow it there | None |
| Android | At once, through your phone's push service or a background connection you can turn on | The same |
| iPhone, iPad | Now and then, when iOS lets it look, and only for requests. At once from [TestFlight](#testflight) with a push key | The same. The web app gets them at once |

A request that fits into the notification can be approved or denied right there. A longer one opens its chat.

## Look

The apps start in Crosstalk's own colours, like the web app, with your system's own windows, bars, menus and buttons. Pick any
theme in **Settings → This device → Theme**, your system's own look in light and dark too: the app takes over its colours, and
themes with a style of their own draw the whole window.

## Updates

The app gets a newer version of itself, checks that it's from this project, and puts it in while you aren't using it. It
opens again with the same chat, and you stay signed in. No website, no installer.

**Settings → This device → This app** shows the installed version and how far a newer one is. **Restart now** doesn't wait for
a quiet moment. **Update by itself** switches this off: then you choose when.

| | When a newer version goes in by itself | If it doesn't start |
| --- | --- | --- |
| Mac, Windows, Linux | You haven't used the app for a few minutes and nothing is being sent, or you quit it | The version before is back, and says so |
| Android 12 or newer | Two minutes after you left the app. The first time, Android asks whether Crosstalk may install apps | Android keeps no older version. Install the APK again |
| Android 8 to 11 | Android asks each time: tap **Install now** in the app | The same |
| iPhone, iPad | [TestFlight](#testflight) updates it. Otherwise, build it again | |

An app from before version 1.2 still asks you to open the new version yourself, one last time.

## If something doesn't work

| What you see | What helps |
| --- | --- |
| "Can't reach …" | Is that computer awake, with Crosstalk running? Is Tailscale on, on both? |
| The code isn't accepted | A code works once and for 30 minutes. Make a new one. |
| "This device was signed out of …" | The computer signs out devices that send nothing for 30 days. Pair it again: your drafts and your other computers are still there. To turn this off, open **Settings → This device → Paired devices** on that computer. |
| Mac: it asks to use your keychain | Choose **Always Allow**, so Crosstalk can read its saved sign-in. This comes once, if you replaced the app by hand. |
| "… didn't install" under This app | It says why, and what helps. **Try again** gets it once more. The app you have keeps working meanwhile. |
| Linux: an empty window | Start it with `WEBKIT_DISABLE_DMABUF_RENDERER=1 crosstalk-desktop`, or for the Flatpak `flatpak run --env=WEBKIT_DISABLE_DMABUF_RENDERER=1 app.crosstalk.Linux`. |

To build an app yourself or see how they work, read [the technical guide](NATIVE.md).
