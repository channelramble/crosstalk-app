# Crosstalk for Windows

A WinUI 3 client for Windows 11 and Windows 10 (1809 and later). The hub sends the
toolbar, commands and chat list. The conversation and editor are served live from
the paired hub in WebView2. The native list and bar step aside in web theme mode.
A hub that doesn't send protocol 1 still has the whole page.

## Windows release notes · Unreleased

- Open a second window to follow two chats. The keyboard shortcuts and search
  field act on the window you're using. A chat link opens the right conversation
  even if Crosstalk is hidden in the tray.
- Use the title bar to hide the chat list. In a narrow window the list opens
  over the conversation. Click outside it or press Escape to return to the chat.
  Themes with their own navigation use the whole window below the title bar.
- Keep typing through brief disconnects. If Windows takes a while to open
  Crosstalk, you can wait, retry or pair with another computer.
- Windows text size now applies once to messages. Unread chats are identified
  for screen readers.
- If a notification reply can't be delivered, open **Unsent replies and drafts** from
  the Crosstalk menu to recover your text. An old approval opens the chat
  so you can check the current request.
- **Paste into a chat** lets you choose a destination before uploading a file.
  You can cancel a transfer while it's running.

## Install and update

Use the release's `Crosstalk-windows-x64-setup.exe` for an Intel or AMD PC,
or `Crosstalk-windows-arm64-setup.exe` for Windows on Arm. These installers
are unsigned. SmartScreen may warn about an unknown publisher. Check the
download against the project's signed release before opening it. Cancel if
you cannot verify its source. WebView2 Runtime is required. The installer
adds a Start menu shortcut and installs for your Windows user without elevation.
Use **Settings → Apps → Installed apps → Crosstalk** to uninstall. Sign out
first to remove saved sign-ins and drafts. Uninstall keeps local app data.

The installed app updates itself (`App/SelfUpdate.cs`). It verifies the
project's signed checksum list and the app manifest, gets the installer for
this processor and checks its size and SHA-256. While nobody uses the app, or
when it quits, that installer runs without questions, keeps the version before
until the new one has started, and brings it back if it doesn't (`Setup.iss`).
**Settings → This device → This app** shows how far it is and switches it off.
A copy that wasn't installed with the installer can't update itself.

To build both installers on Windows with Inno Setup 6.7 and the .NET 10 SDK,
run `./native/windows/package.ps1 -Output "$PWD/dist"` in PowerShell 7.
The version comes from `native/VERSION`. CI supplies the run number as the
build number. The script refuses to overwrite an existing installer.

## Run

Use Windows, the .NET 10 SDK, a current Windows SDK and Microsoft Edge WebView2
Runtime. From the repository root, in PowerShell 7:

```powershell
dotnet publish native/windows/App/Crosstalk.csproj -c Release -r win-x64 -p:Platform=x64 --self-contained true -o native/windows/artifacts/x64
./native/windows/artifacts/x64/Crosstalk.exe
```

For ARM64 substitute `win-arm64`, `ARM64` and an ARM64 output directory.
No app package or certificate is needed. Paste a pairing link, or enter the hub
address and code. Windows protects the sign-in with current-user DPAPI in local app data. The app never writes it to a roaming store. The page keeps drafts, appearance and other settings in this app's
dedicated WebView2 profile. Signing out clears the profile and credential. A fresh
pairing also clears any storage left after an interrupted sign-out. Pairing refuses redirects. The top page of the selected
origin receives the initial session at document creation. Sign-out clears it.
Links outside the app are limited to HTTP, HTTPS, mail and telephone links.

## Verify

```powershell
dotnet run --project native/windows/Tests/Tests.csproj -c Release
./native/windows/verify.ps1 -Pictures "$PWD/pictures"
```

The first command also runs on other .NET 10 hosts. It decodes every protocol
example, exercises the origin and launch checks, pairs with an in-memory HTTP
handler and uses a fake credential store. The second command publishes a Windows
release and a separate Fixture app. Only the Fixture app accepts `--demo --capture` and contains fictional chats. The demo never pairs or
opens the credential locker. Each capture is the app's own client area. WinUI's
RenderTargetBitmap excludes WebView2's separate composition surface, so the
app inserts WebView2's actual PNG capture at its measured bounds. No desktop,
other windows or desktop wallpaper is read. Demo actions have no hub to send to.

## Dependencies

- BouncyCastle.Cryptography 2.7.0 verifies Ed25519 release signatures.
- Axe.Windows 2.4.2 runs only in the separate accessibility scanner.
- Windows App SDK 2.7.2 provides WinUI, windowing and Mica.
- Microsoft.Windows.SDK.BuildTools 10.0.26100.9457 and the .NET Windows SDK
  targeting pack 10.0.26100.87 supply build tools and API definitions.
- Microsoft.Web.WebView2 1.0.4443.33 provides the embedded Edge control APIs.
  The browser runtime is maintained separately by Microsoft.

## Windows features

The first normal launch registers the Crosstalk link handler. A room link opens
only on its paired machine. Pairing links show the destination in a confirmation
dialog. Settings on this device includes Windows preferences, a new window and
a command for pasting text or files into a draft.

When the tray is available the main window hides on close. Use its menu to
open a window or quit. Notifications follow the Windows permission and the
app preference. They stay connected while the window is hidden. Approve and
Deny require a current, structured request and an unlocked interactive session.
Inline reply is limited to notices that explicitly support it. If delivery fails,
the app asks the original chat to add the text to its draft. **Unsent replies and drafts**
keeps a copy protected by Windows until the chat confirms it. This also covers
pastes, drops and Send to. A retry reuses the uploaded files and the same draft
ID. Check the chat first on an older version or after a day. You can also
remove a saved copy yourself. Signing out clears all copies. Startup, the
Ctrl+Shift+Space shortcut and the File Explorer Send to shortcut default to off.

A socket disconnect leaves the editor mounted. When startup cannot reach the hub,
the retry screen shows saved chat names while the app checks for recovery.
The main window saves its size and last selected route. Windows data protection
encrypts the route and recent names for the current user. This cache excludes
messages. Older web clients receive a document-local compatibility layer for
the two historical sign-in keys.

Drop files or text in the sidebar, or use Paste into a chat. The app asks where
to put a draft before uploading. Explorer integration uses **Send to → Crosstalk
draft** because the unpackaged build has no MSIX ShareTarget identity. Outbound
sharing uses the Windows share sheet. Files can be saved through a native picker.
Preview is limited to 64 MB, with a 2 MB limit on plain text. Files shared or saved
to disk keep the Windows download warning. Choose a local Windows folder if
a removable drive cannot store that warning.
PDF preview shows the first page. Save and open is a separate, explicit action
for supported extensions. Use + in a chat to pick a folder or drop it on the conversation.
Dropping a folder on the sidebar explains where to attach it.

Open Crosstalk normally to drag from File Explorer. Windows restricts drag and
drop between windows running with different permissions. For an administrator
window, Crosstalk can use desktop OLE to receive local Unicode file lists or
text at the same permission level. It shows the destination and full paths
before opening any of those files.

## Additional checks

After running the portable tests, evaluate the generated bootstrap against simulated
top-level and child windows with Node.js. The sample contains only fake sign-in data.

```powershell
dotnet native/windows/Tests/bin/Release/net10.0/Tests.dll --sample-bootstrap | node native/windows/Tests/bootstrap.mjs
```

If startup fails, the app writes a note to
`%LOCALAPPDATA%\Crosstalk\windows-crash.log`. It contains the component, exception
types, HRESULTs and stack method names. It omits messages and source paths.
Fixture capture also sends those diagnostics and startup checkpoints to stderr.

## Live Windows checks

The live WebView2 check is only for a disposable Windows x64 runner with WebView2
and Python 3.10 or later. Install the repository dependencies and build the web
app first. From the repository root in PowerShell 7, run:

```powershell
./native/windows/verify.ps1 -BuildOnly
python native/test_hub.py windows
python native/test_hub.py windows --pictures pictures
```

The first command publishes both the normal and test-only builds. Only the
Fixture configuration includes automation. The second command runs the
dedicated hub with a fake agent. Its harness sends one fresh code per launch
over stdin. The first launch pairs in memory, opens Garden planner through the
native sidebar action, sends `ASK_RUN:make`, and exercises the replayed Windows
notification's serialized approval action, withdrawal and the agent's `Decision: accept` reply.
The log distinguishes exercising Windows Notification Center from checking the
Windows notification payload when the service is unavailable. It sets Paper and
types a draft. Another launch checks the draft and theme, shares a file and text,
and exercises WebView2's directory input and real folder upload. The fixture then
restarts the hub on port 8451 through its test control on 8452. A new document
must restore both draft and theme without sending a second message. Finally,
sign-out must clear the profile. Logs go to `native/windows/artifacts/checks`.

The last command starts a separate hub serving the actual web build and
fictional conversations. It captures the native list, chat, sheet, settings and
two extra themes in each scheme. A further capture simulates large text,
high contrast and reduced motion with a right-to-left layout. Axe.Windows
checks both the standard and mirrored native controls. Before loading any
bridge or app content, the test scans an empty document in the same WebView2.
It reports the runtime's own tab and download wrapper bounds separately only
when the same provider paths and rule are reproduced in that reference scan.
Extra occurrences or other errors fail the run. The logs retain every finding.
For Chromium referrals the fixture checks the host's size and visibility and
the WebView2 accessibility tree for named controls and their layout bounds.
Either check can fail the run. The last check collapses and reopens the
sidebar, narrows the window and opens the overlay. It verifies that returning
to desktop width keeps the same conversation view.
The PNGs and diagnostic logs are in the chosen pictures folder. All fixture runs are restricted to `http://127.0.0.1:8451`.
They never read the app's saved sign-ins. The offline demo is independent of
these checks.

## Installed Windows smoke test

On a fresh GitHub-hosted worker the preview job runs `Live/installed.py` after
packaging. It checks system text settings in the separate Fixture app, then
starts the installed x64 app normally and pairs through UI Automation. It
checks the paired window's visibility after closing, the chat title after
protocol activation, a file drag from a different process into the inactive
window, a second window in the same process, replacing the package while
running, restart and removal. The drag test requires a physical input desktop.
It checks that no attachment appears before confirmation, one removable file
appears in the unsent draft, and removing it leaves the same chat open.

Then `update.ps1` puts newer versions in the installed app's place: a good one, one
that doesn't start, and one that goes in while the app quits.
A hosted administrator run does not verify WinUI drag and drop in an ordinary
user session. The test reports unavailable Windows text settings separately. This check does not exercise
the public update service or click an approval button in Notification Center.

WebView2 scales the page by the system text setting. The bridge sends
`textScale: 1` so CSS does not scale the same text twice. At 130% and 200%
the fixture measures an existing word in the conversation and a WinUI label
with the same font, nominal size and word. It also measures that label with
scaling disabled. WinUI's native label can grow more slowly than the requested
percentage. Reducing the whole page to match that one label would shrink the
conversation and give different results at other font sizes. We check both
that the page tracks the requested percentage within 6% of the unscaled
reference and that it stays within 15% of the scaled WinUI label.

## Portable hub integration

After building the web app and running the portable .NET suite, run
`python3 native/test_hub.py windows-core` on a development machine with Bun.
The harness owns the locks and starts a loopback hub in a temporary directory.
It checks the note stream, export, attachment upload and download, preview size
limit, approval routing and withdrawal. This does not exercise the Windows desktop,
real lock screen, system file dialogs, credential locker or notification center.
Release verification uses a disposable in-memory signing key and mock HTTP
responses. The portable suite does not launch an installer or connect to the release service.
