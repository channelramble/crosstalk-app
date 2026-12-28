# Crosstalk for GNOME

Open Crosstalk from the application menu, then paste the pairing link or enter the address and code shown on the other computer. You can leave out the scheme for a local address. Check which computer you are connecting to before you confirm. Pairing rejects redirects and checks certificates.

For development, run `/usr/bin/python3 native/linux/app.py` in a GNOME session with an unlocked Secret Service keyring. Use `--background` to start without a window. Review pictures use a disposable test hub.

## Runtime

Use the distribution's Python 3, python3-cryptography and PyGObject with GTK 4, libadwaita 1.5 or later, WebKitGTK 6.0, libsoup 3, librsvg and libsecret 1. GTK and Adwaita draw the controls. The desktop keyring stores the sign-in. WebKit keeps drafts and preferences under the app’s XDG data directory and assets under its XDG cache directory. Signing out yourself clears both. If your home computer ends your sign-in, pair again or open another paired computer. Your drafts and settings stay on this device. An interrupted clear resumes before the next pairing.

Ubuntu 24.04 limits the user namespaces WebKit uses for its sandbox. The Debian install manifest includes an AppArmor profile for the fixed `/usr/bin/crosstalk-desktop` launcher. This launcher starts Python in isolated mode. The package’s installation script loads its profile when AppArmor 4 is running. A development invocation of Python does not match the profile. If the sandbox cannot start, use the packaged launcher and reinstall the package if necessary. Leave WebKit’s sandbox enabled.

## Install and update

On Ubuntu 24.04 or later, open the downloaded `crosstalk_<version>_all.deb` in your software manager. Approve the system’s installation prompt. For a terminal install, run `sudo apt install ./crosstalk_*_all.deb` from a folder containing only the current package. Remove it with `sudo apt remove crosstalk`.

On x86-64 Linux with Flatpak, open `Crosstalk.flatpak` in a Flatpak-capable software manager, or run `flatpak install --user ./Crosstalk.flatpak`. Approve the GNOME runtime from Flathub if asked. Launch with `flatpak run app.crosstalk.Linux` and remove with `flatpak uninstall --user app.crosstalk.Linux`.

Most changes arrive from the hub automatically. The app updates itself too, without a password: it gets the new package, checks the project’s Ed25519 signature on SHA256SUMS, both release checksums, version, package name and byte count, and goes over to it when nobody uses the app. **Settings → This device → This app** shows how far it is, has **Restart now**, and switches this off.

`start.py` picks the version to run. A newer one lies in `crosstalk/app` in the person’s data folder as the signed package. The launcher checks it again at every start and runs its code from memory, never from loose files there, because the launcher may use user namespaces that other programs may not. If a new version doesn’t say within 45 seconds that it’s up, the one before it is back and that release isn’t tried again by itself. The installed package stays as it is. Raise the number in `NEEDS` when the app needs something new from the package around it, such as another library, desktop file or launcher. Such a version opens in the software manager instead.

## Build

On an x86-64 Linux builder with Python 3, dpkg and Flatpak, run `python3 native/linux/package.py all dist` at the repository root. Replace `all` with `deb` or `flatpak` to select one package. Both use `native/VERSION`. The Flatpak builder uses the GNOME Platform 50 runtime, reads the pinned wheel URLs and SHA-256 hashes in `wheels.json` and fetches them into a temporary staging area. It does not change the builder’s installed runtimes or remotes.

## Checks

From the repository root, run `(cd native/linux && python3 -B -m unittest -v test_protocol test_updates ReviewFiles test_review_notes test_review_lifecycle test_review_compat test_review_shell)` for portable checks with an in-memory keyring and a loopback server.

In an isolated Linux environment, install the repository dependencies and run `bun run build:web` followed by `bash native/linux/verify.sh pictures`. The script runs the portable checks and GTK smoke tests for HTTP 503, narrow navigation, reconnection, alerts, sign-out and a simulated older hub, then runs the two production WebKit tests. They use a private X11 display, temporary home, fake agents and an in-memory keyring.

* `python3 native/test_hub.py linux` pairs two devices with a disposable hub, restores a chat in a second GTK window, opens both local settings dialogs, adds a shared draft and sends a message. A separate GTK window offers a text file to the desktop. The test moves the pointer from that window into the open chat and checks the file appeared once beside the existing draft. A synthetic folder drop exercises upload, native draft insertion and unpacking of a nested file. The second device’s real notes socket receives an approval. In-memory replacements for the desktop portal and lock service exercise the locked and unlocked responses. The test restarts the hub with a replacement web bundle and checks that the draft, theme and exactly one message survive. Three fresh processes check that a theme and draft survive a quit and are erased at sign-out.
* `python3 native/test_hub.py linux --pictures pictures` captures the real app window by its X11 ID for six views in each color scheme, plus a narrow chat and a picture preview. Only fictional conversations are used.

* On a disposable Ubuntu 24.04 runner after installing the built Debian package, with `kernel.apparmor_restrict_unprivileged_userns=1`, run `/usr/bin/python3 -B native/linux/installed.py pictures`. This starts the installed executable under its AppArmor profile and a private X11 session. It uses a fresh temporary keyring, checks the native and WebKit AT-SPI trees and Tab cycle, then relaunches for a large-type, high-contrast Arabic screenshot with animations off. It compares the rendered chat title height at the two text sizes.
* When the test host is idle, run `/usr/bin/python3 -B native/linux/memory.py` with the same environment as the source smoke test. It holds one synthetic tool reply open for 20 minutes and reports RSS and, when accessible, PSS across the whole process tree once a minute.

Ubuntu test packages include `python3-gi python3-gi-cairo gir1.2-adw-1 gir1.2-webkit-6.0 gir1.2-secret-1 gir1.2-rsvg-2.0 gir1.2-soup-3.0 xvfb xauth dbus-daemon imagemagick adwaita-icon-theme fonts-cantarell librsvg2-common python3-cryptography python3-pyatspi at-spi2-core xdotool xsettingsd gnome-keyring apparmor dbus-x11 flatpak language-pack-gnome-ar`.

## Desktop behavior

* F10 opens the main menu and Ctrl+W closes a window. The main menu opens a new window, shares clipboard text into a draft and lists the current keyboard shortcuts. Ctrl+Shift+N opens a window. Ctrl+K focuses the native search field. Shift+F10 opens a row’s context menu.
* The desktop entry registers `crosstalk://` links and accepts files from Open With. A pairing link names the machine and asks before connecting. Open With asks you to confirm the destination. Dropping a regular file adds it to the open draft. You still choose when to send it. Transfers validate a paired origin and an allowed resource path, reject redirects and use the desktop file chooser.
* In **Settings → This device → Desktop integration**, background notifications, start at sign-in and a global keyboard shortcut are optional. The desktop controls the [background permission](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Background.html) and [shortcut assignment](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.GlobalShortcuts.html). The optional tray icon offers Open, Desktop Settings and About on supported desktops. GNOME Shell search is disabled by default. If enabled in GNOME Settings, it searches the cached unfiltered chat titles in an unlocked session, including after a restart. Sign-out clears the cache.
* [Desktop notifications](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Notification.html) are grouped by machine and chat. A failed portal call leaves delivery unconfirmed. Approval buttons require an explicit approval and an active, unlocked logind session. Questions open the chat. Only an answer marked for replies offers a Reply button. An unsent reply goes to its original draft. Choose **Main menu → Unsent Drafts** to find failed replies and shares the page hasn't confirmed. Check the chat first. If the draft is missing, **Add again** reuses the original destination and uploaded file references. The page can recognize recent copies for up to one day. With an older computer, copy the text or attach the file yourself. Confirmation, removing the copy and signing out clear the protected copy.
* The browser profile and last window state are private to the application. The offline page uses the last unfiltered chat titles and computer names. An established chat connection retries without throwing away the WebKit document. The old-hub compatibility script keeps both legacy sign-in keys in memory.
* Use **Attach → A folder** for a folder picker or drag a folder onto a chat. The client archives the tree for the hub, skipping Git metadata, dependency folders and desktop clutter. Links and special files are rejected. A dropped folder goes to a draft only after confirmation.

The test desktop does not validate the actual GNOME shell, real portal services, hardware capture, dictation, codecs, Orca, Wayland or an existing login keyring.
