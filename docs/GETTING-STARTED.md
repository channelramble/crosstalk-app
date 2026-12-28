# Getting started with Crosstalk

About 15 minutes, start to first chat. You'll set up two things:

- **The machine**: the computer your agents work on. It runs Crosstalk and stays on. Mac, Linux or Windows.
- **Your phone** (and any other device): where you chat. Nothing to install but a browser.

They talk over [Tailscale](https://tailscale.com), a free private network between your own devices, so the machine is never
on the open internet.

---

## 1. Tailscale

1. Install Tailscale on the machine and on your phone: <https://tailscale.com/download>.
2. Sign in to **both** with the same account (Google, Microsoft, GitHub or Apple all work).
3. Open the [admin console's DNS page](https://login.tailscale.com/admin/dns) and turn on **HTTPS Certificates**.
   (MagicDNS, on the same page, should already be on.)

> **Windows:** skip installing Tailscale on the PC itself. The installer puts it inside WSL for you (step 2).

## 2. Install Crosstalk

On the machine, open a terminal (**Terminal** on a Mac, **PowerShell** on Windows) and paste the line for your
system.

### Mac

```bash
curl -fsSL https://raw.githubusercontent.com/channelramble/crosstalk-app/main/install.sh | bash
```

What it does, in order: puts Crosstalk in `~/.local/bin`, runs it in the background (it starts by itself when you
log in), asks for your Mac password once to keep the Mac awake and bring it back after a power cut, and publishes it
to your own devices over Tailscale.

Worth doing on a Mac that runs on its own:
- **Automatic login** (System Settings → Users & Groups): after a restart, Crosstalk only starts once someone logs in.
  It isn't available while FileVault is on.
- **Xcode** from the App Store, opened once, if your agents will build iPhone or Mac apps.

### Linux

```bash
curl -fsSL https://raw.githubusercontent.com/channelramble/crosstalk-app/main/install.sh | bash
```

Needs systemd (Ubuntu, Debian, Fedora and most others). It puts Crosstalk in `~/.local/bin`, adds a user service
that keeps running after you log out (asks for your password once), and publishes it to your own devices over
Tailscale. Install `git` if it says it's missing.

### Windows

```powershell
irm https://raw.githubusercontent.com/channelramble/crosstalk-app/main/install.ps1 | iex
```

Crosstalk runs on Linux, so on Windows it runs inside **WSL2**, Microsoft's built-in Linux. The installer:

1. Installs WSL2 and Ubuntu if needed. It opens an administrator window for that. Windows may ask you to **restart**:
   do, then paste the same line again.
2. On Ubuntu's first start, asks you to pick a Linux **username and password**. Remember the password: the next steps
   ask for it.
3. Installs Tailscale inside Ubuntu and shows a link: open it to add Ubuntu to your tailnet.
4. Installs Crosstalk inside Ubuntu.
5. Keeps Ubuntu running whenever you're logged in to Windows, and offers to stop the PC sleeping while plugged in.

Your projects live in Ubuntu's own files (`\\wsl$\Ubuntu-24.04\home\<you>` in File Explorer). Crosstalk runs while you're
logged in to Windows; for a PC that runs unattended, turn on automatic sign-in.

### When it's done

A first install ends like this:

```
Crosstalk
  ✓ Installed version 0.9.0
  ✓ Running. It starts by itself when you log in.
  ✓ This Mac stays awake.
  ✓ Your devices reach it at https://your-computer.tail1234.ts.net (only yours: it's on your Tailscale network).

Pair your phone
  Pairing code: ABCD-EFGH  (valid until 4:32 PM)

  Scan this with your phone's camera to pair it:
  █▀▀▀▀▀█ …
```

A line starting with **!** instead of **✓** says the one thing still to do (usually: Tailscale isn't signed in yet, or
HTTPS Certificates is off), and to run the same line again afterwards. If you're sitting at the computer, Crosstalk
also opens in its browser, ready to pair that too.

Lost the code? Run `~/.local/bin/crosstalk-hub pair` on the machine for a new one (on Windows:
`wsl -- ~/.local/bin/crosstalk-hub pair`).

## 3. Pair your phone

1. On your phone, make sure Tailscale is **on**.
2. Point the phone's camera at the QR code the installer printed, or open the address it printed in Safari or Chrome.
3. Make it an app. **iPhone:** do this before pairing: **Share → Add to Home Screen**, then open Crosstalk from its
   new icon (the icon is what gets notifications, and it doesn't share Safari's pairing). **Android:** **⋮ → Install
   app**, before or after pairing.
4. Enter the pairing code (it's filled in if you scanned the QR code in that same app) and tap **Pair this device**.

To add more devices later: **Settings → This device → Paired devices → Pair a new device** shows a code and a QR code.

## 4. Sign in an agent

The app opens on a **Welcome** card with three steps.

<img src="images/phone-welcome.png" width="280" alt="The welcome card: sign in an agent, pick a folder, say hello">

1. Tap **Set up Claude Code** (or **Set up Codex**). If the machine doesn't have the agent yet, Crosstalk installs it
   right there, and its sign-in opens when it's in. (An agent that's already installed says **Sign in to…**.)
   - **Claude Code**: tap **Open the sign-in page**, sign in with the Claude account that has your Pro or Max plan,
     then copy the code it shows and paste it back into Crosstalk.
   - **Codex**: tap **Open the sign-in page** and enter the short code it shows, signed in with your ChatGPT account.

   You do this from your phone; you never need to be at the machine. Crosstalk never sees your password.
2. Tap **Start a chat** and pick a folder: one of the folders listed, or **A new folder**, or type a path.

   <img src="images/phone-new-chat.png" width="280" alt="New chat: a new folder, the folders you've used, or a path">

3. Say hello.

Don't have a Claude or ChatGPT plan? **Use another kind of account** adds one with an API key (OpenRouter, DeepSeek, Kimi,
Gemini and more).

### Use more than one Claude or ChatGPT account

In **Settings → Accounts**, tap **Add an account**, then **Sign in to Claude Code with your plan** or **Sign in to
Codex with your plan** (**Another Claude Code account** or **Another Codex account** while your first one is signed
out). Name it, open the sign-in page, and check the email before approving. If the browser uses the wrong login, copy
the link into a private tab. Claude's page gives you a code to paste back into Crosstalk. ChatGPT's asks for the code
that Crosstalk shows. Each sign-in has its own profile on that machine.

Choose an account above **Folder** in a new chat. To keep working in a chat you already have, open
**Chat settings → Answers with → Switch agent** and select the other account. You can also add an account there or
switch directly from a usage-limit notice. Review what carries over before confirming. Another account of the same
agent goes on in the same conversation, so you don't have to explain anything again. Other chats keep their
accounts. Signing into the same plan twice doesn't give it a second allowance.

## 5. Make it yours (optional)

- **Notifications**: Settings → This device → Notifications → turn notifications on for this device.
- **Theme**: Settings → This device → Theme, for a different look on this device (or your own colours or picture).
  Browse **Consoles**, **Android**, **iOS** or **Windows** and tap a preview to apply it. If you have a texture
  such as Aero turned on, **Use original controls** switches back to Flat and restores the theme’s buttons and bars.
- **Agent defaults**: Settings → New chats → each agent's model, effort and permission level for new chats.
- **Templates**: Settings → New chats → Templates, for prompts you use often.
- **Another machine**: Settings → Machines → Add a machine that runs Crosstalk.
- **Let an AI agent finish the setup**: Settings → Machines → Advanced → *Set up with an AI agent* gives one command that lets
  Claude Code or Codex on the machine check everything and fix what it can, asking you first.

---

## Troubleshooting

**The address doesn't open on my phone.**
Tailscale must be on, on both. Check the machine shows as connected in the Tailscale app. If the installer said
`tailscale serve failed`, run what it suggests (`sudo tailscale set --operator=$USER`) and run the install line again.
HTTPS certificates must be on in the admin console (step 1.3).

**"That code didn't work."**
Codes are used once and expire. Make a new one on the machine with `~/.local/bin/crosstalk-hub pair`.

**The agent says it isn't installed.**
Settings → Accounts → the agent → **Install**. It runs the agent's official installer where you can watch it. Nothing
else is needed first: for the agents that run on Node.js (Gemini CLI, OpenCode), Crosstalk gets one for its own use
when the machine has none.

**Sign-in finished but the agent still says it isn't signed in.**
Tap **Check** next to the agent in Settings → Accounts, or try **Sign in** once more.

**It worked, then stopped after a restart.**
Crosstalk starts when you log in to the machine. Turn on automatic login (Mac), automatic sign-in (Windows), or check
the service on Linux: `systemctl --user status crosstalk-hub`.

**Where are the logs?**
Mac: `~/Library/Logs/Crosstalk/hub.log`. Linux and Windows (inside Ubuntu): `journalctl --user -u crosstalk-hub`.

## Backups

Crosstalk keeps no second copy of your chats by itself. If you make one, copy these:

- `~/.crosstalk`: your chats (`crosstalk.db`), settings, keys and saved sign-ins. The database is in use while Crosstalk
  runs, so copy it with `sqlite3 ~/.crosstalk/crosstalk.db "VACUUM INTO '/path/to/copy.db'"`, not as a file.
- `~/crosstalk-workspaces`: the chats' folders, with what you sent in them.
- `~/.claude`, `~/.claude.json` and `~/.codex`: what the agents remember of each chat.

Whoever has the copy can read your chats and use the sign-ins in it, so keep it where only you get at it.

**Let Crosstalk run it.** Put your own script at `~/.crosstalk/bin/backup.sh`. Crosstalk runs it every hour, and
Settings → Machines → Storage shows when the last copy was made. For that, the script writes how it went to
`~/.crosstalk/backup.json`, with times in seconds since 1970 (0 for never):

```json
{ "state": "ok", "words": "Backed up.", "checked": 1767225600, "chats": 1767225600, "everything": 1767222000 }
```

`state` is `ok`, `failed` or `no-disk`; `words` is shown when it isn't `ok`. When `chats` is more than a day old, your
phone gets a notification.

## Updating

Run the install line again. Your chats, settings and accounts stay.

## Uninstall

This removes the background service. Your chats stay in `~/.crosstalk` (delete it to remove them too), and the
program in `~/.local/bin/crosstalk-hub`.

```bash
# Mac or Linux
curl -fsSL https://raw.githubusercontent.com/channelramble/crosstalk-app/main/install.sh | bash -s -- --uninstall
```

On Windows, run the same line inside Ubuntu (`wsl`), then remove the task that keeps it running:
`Unregister-ScheduledTask -TaskName "Crosstalk hub (WSL)"` in PowerShell.
