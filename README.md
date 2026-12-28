# Crosstalk

**Chat with Claude Code and Codex from your phone, while they work on your own computer.**

Crosstalk runs the official coding agents on a computer you leave on, signed in to *your* plan. You chat with them
from any phone, tablet or browser: start a chat in a folder, watch them work, answer their questions, approve what
they run, and pick it up later on another device.

<p align="center">
  <img src="docs/images/phone-home.png" width="250" alt="Home: your agents, how much of each plan is left, and what is waiting for you">
  <img src="docs/images/phone-chat.png" width="250" alt="A chat: the agent's reply, its steps, and a command waiting for your approval">
  <img src="docs/images/phone-chats.png" width="250" alt="The chat list: what needs you first, then what's working, then the rest">
</p>

- **Your plan, your computer.** Agents use your own Claude or ChatGPT subscription (or an API key) on your own
  hardware. Crosstalk never sees your passwords: each agent signs in through its own official sign-in.
- **Private.** Your phone reaches your computer over [Tailscale](https://tailscale.com), a private network between
  your own devices. Nothing is on the open internet unless you switch on
  [Claude Duet's connector](docs/CLAUDE-DUET.md), and there is no Crosstalk account or server.
- **Made for phones.** It installs to the Home Screen like an app, with notifications when an agent finishes or
  needs you.

## Get started

About ten minutes. You need a computer that stays on (a Mac, a Linux machine, or a Windows 10/11 PC), a Claude or
ChatGPT plan (or an API key from another service), and a phone.

**1. Tailscale.** Install [Tailscale](https://tailscale.com/download) (free) on the computer and on your phone, and
sign in to both with the same account. Then turn on **HTTPS Certificates** on its
[DNS page](https://login.tailscale.com/admin/dns). *(On Windows, only the phone: the installer handles the PC.)*

**2. Install Crosstalk.** On the computer, open a terminal and paste one line:

```bash
# Mac or Linux
curl -fsSL https://raw.githubusercontent.com/channelramble/crosstalk-app/main/install.sh | bash
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/channelramble/crosstalk-app/main/install.ps1 | iex
```

It sets Crosstalk up to run by itself in the background, and ends with a QR code.

**3. Pair your phone.** Point its camera at the QR code. On an iPhone, tap **Share → Add to Home Screen** first and
pair from the new icon; on Android, choose **Install app**. *(At a desktop, Crosstalk also opens in the computer's
own browser, ready to pair.)* There are [apps](#choose-your-app) for phones and desktops too.

**4. Set up an agent.** The welcome card has one button for each: **Set up Claude Code** or **Sign in to Codex**. It
installs the agent if the computer doesn't have it, then you sign in on the agent's own page, from your phone. Start
a chat, pick a folder, say hello.

Stuck? **[The step-by-step guide](docs/GETTING-STARTED.md)** has pictures and a fix for each thing that can go wrong.

## Choose your app

The page in your browser does everything, so you don't need an app. If you'd like one that looks and feels like your
system, with its own chat list, menus, files and notifications, open **Settings → This device → Get the app** on that
device. It picks the right file from the [newest release](https://github.com/channelramble/crosstalk-app/releases/latest):

| Device | File |
| --- | --- |
| Mac, macOS 15 or newer | `Crosstalk-macos.zip` |
| Windows 10 and 11 | `Crosstalk-windows-x64-setup.exe`, on Arm `Crosstalk-windows-arm64-setup.exe` |
| Android 8 or newer | `Crosstalk-android.apk` |
| Ubuntu 24.04, Debian 13 or newer | `crosstalk_<version>_all.deb` |
| Other Linux systems, Intel or AMD | `Crosstalk.flatpak` |
| iPhone and iPad, iOS 18 or newer | [Built with your own Apple ID](docs/APPS.md#iphone-and-ipad) on a Mac |
| Apple Watch, watchOS 11 or newer | [With the iPhone app](docs/APPS.md#apple-watch), from TestFlight |

Once installed, the Mac, Windows, Linux and Android apps keep themselves up to date.

<p align="center">
  <img src="docs/images/native-mac.webp" width="285" alt="The Mac app in dark mode: the chat list, a chat, and a file change waiting for approval">
  <img src="docs/images/native-windows.webp" width="255" alt="The Windows app in light mode with the same chat">
  <img src="docs/images/native-linux.webp" width="256" alt="The Linux app on GNOME in dark mode with the same chat">
</p>
<p align="center">
  <img src="docs/images/native-iphone.webp" width="176" alt="The iPhone app: the chat list, with what needs you above the rest">
  <img src="docs/images/native-android.webp" width="184" alt="The Android app: a chat with a file change waiting for approval">
  <img src="docs/images/native-ipad.webp" width="250" alt="The iPad app: the chat list next to an open chat">
</p>

**[How to install, pair and update each one](docs/APPS.md)**, with notifications and a fix for what can go wrong. How they
are built is in [the technical guide](docs/NATIVE.md).

## What you can do

**In a chat**
- One chat per task, each in a folder on the computer. A new chat asks for the folder and nothing else.
- One Chat settings sheet per chat: the model and effort, what the agent may do, who helps it, what it remembers.
- Keep typing while the agent works: your message goes into the running reply, and **Interrupt** stops it to answer
  you now.
- Questions and permission requests arrive as cards (and notifications) to answer or approve.
- Rewind to any point, or edit or unsend a message: the agent forgets what came after.
- Attach files, photos and whole folders; bookmark messages; search every chat; export or duplicate a chat.
- Ask another agent or model for a second opinion on any message, side by side.
- Out of messages in the middle of a job? **Switch agent** hands the same chat to another account or agent, with what
  was said and done so far. A message you hide from other models stays out of it.
- Group chats: several agents in one chat, say one that builds and one that reviews.
- Helpers on another account: let an agent hand side jobs to an API key, another agent or one of your own models,
  so your plan's limits go on the main work.

**Across chats**
- The chat list shows what needs you first, then what's working, then the rest.
- More than one Claude or ChatGPT plan side by side: see what each has left, and new chats start on one that can answer.
- Usage for each plan's limits, costs per chat and per account, and spending limits. A reply stopped by a plan limit
  carries on when the limit resets.
- Templates for prompts you use often.
- **Settings → This device → Theme** changes the look on that device. Choose a dark, light or colourful
  theme, or make one with your own colours, gradient or picture.
- Browse **Consoles**, **Android**, **iOS** and **Windows** for 21 looks inspired by earlier and current
  interfaces. Flat shows the theme’s own controls. You can also try Skeuomorphic, Aqua, Liquid glass or
  Aero over the same colours and background.

<p align="center">
  <img src="docs/images/phone-chat-settings.png" width="250" alt="Chat settings: Answers with, May do, Helpers, Memory and usage, This chat">
</p>
<p align="center">
  <img src="docs/images/phone-theme-metal.webp" width="200" alt="A chat in the Skeuomorphic texture, on its dark grey Metal theme: brushed metal, plates and raised buttons">
  <img src="docs/images/phone-theme-aqua.webp" width="200" alt="A chat in the Aqua texture, on its white theme: pinstripes and gel">
  <img src="docs/images/phone-theme-glass.webp" width="200" alt="A chat in the Liquid glass texture, on its dark grey Pools theme">
  <img src="docs/images/phone-theme-aero.webp" width="200" alt="A chat in the Aero texture, on its true black Beams theme">
</p>

<details>
<summary>Preview the four new theme collections</summary>

<p align="center">
  <img src="docs/images/phone-collection-ps2.webp" width="200" alt="Consoles with PS2 selected">
  <img src="docs/images/phone-collection-material-you.webp" width="200" alt="Android with Material You selected">
  <img src="docs/images/phone-collection-ios6.webp" width="200" alt="iOS with iOS 6 selected">
  <img src="docs/images/phone-collection-windows-8.webp" width="200" alt="Windows with Windows 8 selected">
</p>

</details>

**More than Claude and ChatGPT**
- **Claude Duet** as the agent of a chat: it works in your folder, on your plan or your Duet credit
  ([how](docs/CLAUDE-DUET.md)).
- Other services with an API key (OpenRouter, DeepSeek, Kimi, Mistral, Groq, xAI, Gemini and more).
- Models on your own computer: find, download and run open models with Ollama, LM Studio or llama.cpp. Crosstalk
  says whether a model fits your machine first.

**The computer itself**
- **Screen**: see the computer's screen live and take control from your phone; agents can use it too, for apps with
  no command line ([how](docs/SCREEN.md)).
- Several computers in one app, and remote computers your agents can run commands on.
- On a Mac, warnings about what would stop it running unattended (sleep, automatic login, a dialog waiting on its
  screen), most fixable from your phone.

## Updating and removing

**Update:** when a new version is out, the app says so: tap **Update** on Home or in Settings → Machines. It downloads,
checks itself, and starts when your chats are quiet. Your chats, settings and accounts stay, and open pages offer to
reload. Running the install line again does the same. Set `CROSSTALK_NO_UPDATE_CHECK=1` to stop Crosstalk looking by
itself.

**Remove:** add `-s -- --uninstall` to the install line ([details](docs/GETTING-STARTED.md#uninstall)). Your chats
stay in `~/.crosstalk` until you delete that folder.

## Questions

**Does it cost anything?** Crosstalk is free. Agents use your own plan or API key, so they cost what they'd cost you
anyway.

**Who can reach my computer?** Only devices on your own Tailscale network that you've paired with a code. Codes work
once and expire. A device that sends no message for 30 days is signed out and pairs again. Remove a device any time
in Settings → This device → Paired devices. If you let Claude Duet in, its connector alone gets a public address, with a
key. [More on security](docs/SECURITY.md).

**Can agents break things?** They're real coding agents with real access to the computer. Each has a permission level
per chat, from "Read-only" to "Full access"; anything above it comes to your phone to approve first. Start each chat
in a project's own folder, not your home folder.

**Do I need to keep my phone open?** No. The agents run on the computer; the app shows what they're doing.

**Can I use it on a laptop too?** Yes: open the same address in any browser on your Tailscale network.

## More

**Guides:** [getting started, step by step](docs/GETTING-STARTED.md) · [the screen](docs/SCREEN.md) · [Claude Duet](docs/CLAUDE-DUET.md) ·
[group chats](docs/GROUP-CHATS.md) · [the menu-bar app](docs/HUB-APP.md) ·
[setting up with an AI agent](docs/SETUP-FOR-AGENTS.md) · [security](docs/SECURITY.md) · [what's new](CHANGELOG.md)

**For developers:** [building it from source](docs/DEVELOPMENT.md) · [how your own models work](docs/LOCAL-MODELS.md) ·
[the image editor](docs/IMAGE-EDITOR.md)
