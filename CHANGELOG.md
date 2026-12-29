# Changelog

## 0.18.1

- **Going to another chat is instant.** A long chat took up to half a second to show, on every switch, because all of its
  messages and every step in them were drawn first. Now the newest messages are there at once and the older ones follow
  above them, without anything on screen moving. A reply's steps are drawn when you open them, and a list of a thousand
  opens as quickly as one of ten.

## 0.18.0

- **The apps update themselves.** On Mac, Windows, Linux and Android the app gets a newer version of itself, checks that it's
  from this project and puts it in while you aren't using it. It opens again with the same chat, and you stay signed in. No
  website, no installer, no password. On a computer, a version that doesn't start gives way to the one before. Android asks
  you once whether Crosstalk may install apps, and before Android 12 each time. **Settings → This device → This app** shows
  how far it is, and switches it off. The app you have now asks you to open this version yourself, one last time.
- **One look everywhere.** The web app and all the apps now share one chat list: each agent's picture in its own colours, what
  it's doing in words, how many chats a section holds, and what needs you in orange. Windows, bars, menus and buttons are
  still your system's own.
- **An Apple Watch app.** Your chats, requests and questions on the wrist: read, approve, answer, start a chat, or put
  Crosstalk on a watch face. It signs in through the iPhone app. Switched on in Settings, it also works without the iPhone
  near. [The guide](https://github.com/channelramble/crosstalk-app/blob/main/docs/APPS.md#apple-watch) has the steps.
- **The iPhone app got a thorough going-over.** Chats no longer slide sideways. A long press on words selects them, and
  they no longer come off under your finger like a picture. Swiping back works from anywhere in a chat and in Settings,
  and closes a sheet. Pictures and files open with a tap, and a long press copies, saves or shares them. Tables, long
  lists and headings read well on a small screen and with large text. The page before shows under your finger as you
  swipe back in Settings. The note that it's reconnecting no longer covers the buttons.
- **The iPhone app no longer closes by itself.** With notifications on it could close as soon as it opened, and again when
  you tapped a notification. It opens in your theme right away, without a flash of white and buttons while it connects.
- **On a request,** you read why, then the command, once. The folder shows only when it isn't the chat's own. "Always
  allow …" sits next to Approve and Deny where there's room, and a waiting question says that it waits for your answer,
  not your approval.
- **Fields to type in** are easier to see, in light and dark.
- **The chat list stays where you scrolled it.** It jumped to the top when a chat further up got news.
- **A message to Claude Duet** while it's busy with another chat tells you what to send it.
- **Your own backup, looked after.** Put a program at `~/.crosstalk/bin/backup.sh` and Crosstalk runs it every hour.
  Settings → Machines → Storage shows when the last copy was made and runs one now, and your phone hears about it when
  there's been none for a day. [The guide](https://github.com/channelramble/crosstalk-app/blob/main/docs/GETTING-STARTED.md#backups)
  says what to copy.

Coming from 0.17.1 or older? Then 0.17.2 below is new to you too: Claude Duet as an agent in your chats.

## 0.17.2

- **Claude Duet in your chats.** Duet, which works on Anthropic's side, can now be the agent of a Crosstalk chat: it works
  in the chat's folder on your computer, asks for your OK in the chat like the others, and is paid by your Claude plan or
  your Duet credit. Switch it on in **Settings → Accounts → Claude Duet**; three steps set it up. Then pick it in New chat,
  or hand it an open chat with Switch agent, and tell Duet "Do my Crosstalk jobs".
  [The guide](https://github.com/channelramble/crosstalk-app/blob/main/docs/CLAUDE-DUET.md) says how, and what can reach
  your computer: one address with nothing behind it but Duet's connector, a key, and only while you have it on.
- **Crosstalk's own private files** (its keys, saved sign-ins and database) are now closed to the file tools of Crosstalk's
  own agent too, whatever a chat allows. Claude Code and OpenCode were kept out of them already; the key for iPhone
  notifications is on their list now as well.

## 0.17.1

- **The iPhone app through TestFlight.** With a paid developer account of your own, one command uploads the app for your own
  devices: no cable, no 7 days, and with notifications at once, Crosstalk in the Share menu, widgets and a button for
  Control Center. [The guide](https://github.com/channelramble/crosstalk-app/blob/main/docs/APPS.md#testflight) has the steps.
- **The iPhone app has its icon.** It was a black square.
- **Saving a picture from the iPhone app** asks only to add it to your photos, no longer to see them all.
- **An app's update** says what's new in plain, formatted words under its Update button.

## 0.17.0

- **Crosstalk as an app of its own** on Mac, Windows, Linux, Android, iPhone and iPad, next to the web app: with your
  system's own chat list, menus, share sheet, files and notifications, in its look or in your theme. Get it in **Settings →
  This device → Get the app**. New features reach it with the web app, when your computer updates. When the app itself has
  an update, Settings offers it. [The guide](https://github.com/channelramble/crosstalk-app/blob/main/docs/APPS.md)
  has the steps for each system.
- **Notifications in the apps** offer Approve and Deny only when they show the whole request. A longer one opens its chat.
  One from another of your computers says which, and goes away once you've answered.
- **The system's text size** counts in the apps too, up to the largest accessibility sizes.
- **Something shared to Crosstalk** waits on the device until you open the chat it's for, also when the app closes meanwhile.
- **Folders from an iPhone.** The **+** menu no longer says to zip a folder first. From iOS 18.4 on you can pick the folder itself.
- **Try again, Interrupt** and other buttons under your message stay where they are when the pointer reaches them. On a
  computer the chat used to move up at that moment, and the click landed on something else.
- **Attachments that waited** while your phone closed the page behind another app: Crosstalk now says that they're gone and
  have to be attached again.
- **Ten new themes** in the look of iPhone, Android, macOS 27, Windows 11 and GNOME, each in light and dark, with their own
  buttons, switches and lists. They're for the web app too: **Settings → This device → Theme**.
- **The image editor** always says when an edit is done and which device put it in. That line stayed empty when the page
  read the edit twice while it opened.
- **Easier to read:** code in your own messages in Nebula, iOS 27, Beams and over your own pictures, and the open tab's name
  in the original Xbox theme.

## 0.16.0

- **Several ChatGPT accounts.** Add another ChatGPT plan from **Settings → Accounts** or from an open Codex chat, as
  with Claude. Every extra account has what you set up for Claude Code or Codex on that computer: instructions, skills,
  plugins, MCP servers and settings.
- **Another account, same conversation.** A chat that moves to another account of the same agent goes on in the same
  conversation, so nothing has to be explained again. So does a copy of a chat on another account.
- **New chats start where you have messages left.** With your usual plan out, a new chat starts on your other one, and
  says so and until when. Nothing goes to a paid key unless you pick it. Templates keep their account.
- **Accounts you can rely on.** A sign-in check that gets no answer no longer shows an account as signed out. Limits and
  models stay with the sign-in they belong to. Removing an account signs it out first and names the chats that still use
  it. Cancelling a new sign-in leaves nothing behind.
- **The screen no longer bounces on iPhone and iPad.** Tapping into the message box, or coming back to the app with the
  keyboard open, leaves the chat in its place and only the keyboard moves. Until now the whole page jumped down and slid
  back each time. With bigger text, what an empty message box says there ends in "…" instead of half a letter.
- **Switching agents.** The next agent also hears where the last one was heading, the helpers' reports nobody had acted
  on and your answers to its questions. The chat says what the switch ended. You can pick a signed-out account and sign
  it in on the way. If what goes along can't be looked up, the sheet says so and tries again.
- **Helpers' reports don't get lost.** A report waits until a reply has really gone on from it. One that fails, is
  stopped or runs into a limit leaves it for the next.
- **Hidden messages.** Hiding a message takes along what came of it: helpers' reports, later answers, files, the name of
  the chat and its copies, also on another computer. Shown again, it reaches the agent with your next message.
- **Edit and Unsend** also work on a message whose reply a limit had stopped. A chat named after a message is renamed
  when you edit or unsend it.
- **Codex follows the chat's settings** on every reply, also after you wrote in the Codex app. **Can edit** no longer asks
  about files in the chat's own folder. A helper's request stays open until you answer it, and what a helper ran shows
  under the reply that started it.
- **Sending.** Once you tap Send, a message goes once, or Crosstalk says it didn't and gives back every word and photo,
  also when you close the app, have a second tab open or run out of storage on the device.
- **Links and notifications** open their chat as soon as its computer answers, and never another computer's copy of it.
  The chat list no longer stays over a chat you opened from a notification.
- **System themes.** All 21 show their drop-down arrows, react to the mouse and the keyboard, and keep small words
  readable. What waits for you is orange again. iOS 3 and iOS 6 each look like the real one, the Windows themes are
  square throughout, and the console wallpapers are whole. Before a system theme becomes your own, Settings says what
  your copy keeps.
- **Code in your own messages** reads well in every theme and texture, and so do quotes.
- **Keyboards and screen readers.** Escape closes one sheet at a time, and the focus goes along to the next step.
- **Chats that read each other.** An agent can open a long reply of another chat in full while it's still being written.

## 0.15.3

- **Multiple Claude accounts.** Add a named Claude sign-in from Settings or an open chat, even if Main has
  signed out. Compare usage by account, pick a plan when starting a chat, or switch accounts in place.
  If your default Claude login is unavailable, a signed-in Claude plan takes priority over a pay-per-use key.
- **Separate sign-ins.** Each Claude plan keeps its own login and sessions. Signing out or removing an account
  closes its pending sign-in. A change of identity clears stale usage and model information.

## 0.15.2

- **Drafts and sending.** Returning to an Ask others request while it sends keeps it from going twice.
  A delayed answer leaves newer drafts alone. Dictation keeps consecutive phrases, and choosing a character
  with an input method no longer sends the message. A delayed Send confirmation respects Unsend.
- **Linked machines.** A restored copy of a chat keeps its own drafts, attachments and read status.
  Search results, bookmarks, approval notices and Ask others actions follow the chosen machine.
- **Search and bookmarks.** Older results no longer replace newer ones. Removing a bookmark while filtering
  keeps the search box available so you can clear the filter.
- **Switching and privacy.** The handoff preview refreshes when messages are hidden or shown.
  Late responses no longer reverse newer changes. When two hidden prompts share an answer, showing
  both prompts restores the answer in either order. A separately hidden answer stays hidden.
- **Chat settings.** A delayed settings change for a previous account can no longer switch the chat
  back or change permissions on the new account.

## 0.15.1

- **Typing on iPhone.** Returning to a chat with the keyboard open no longer makes the app scroll
  against the browser. Long drafts adjust when the keyboard moves, and the app keeps your zoom level.
- **Sending across chats.** Returning while a message is sending keeps Send locked until it finishes.
  A delayed response leaves your newer draft alone. Switching machines during an upload keeps the
  files and message on their original machine.
- **Reconnecting.** Returning after a long break avoids a second refresh. Late responses no longer
  restore rewound steps or bookmarks, reset a question on hold, or replace newer helper and device updates.
- **Chat privacy.** Hiding a question in a copied group chat now includes replies from other agents in
  that round. Rewinding past an agent switch drops old helper reports that could quote the removed text.
  Content already received by a model cannot be recalled.
- **Attachments.** Copied chats keep files with quotes in their names. Long filenames with emoji
  upload correctly, and image previews work with filenames such as `picture (2).png`.

## 0.15.0

- **21 new themes** with matching controls and previews in **Settings → This device → Theme**.
  Filter the gallery by collection, or find themes by name in Settings search.
  - **Consoles** includes the original Xbox, Xbox 360 Blades, PS2, GameCube, Wii and PS3.
  - **Android** includes Material You, Material You Expressive, Material 2, Material 1, KitKat 4.4,
    Honeycomb 3.0 and Classic Android, inspired by Gingerbread.
  - **iOS** includes versions 3, 6, 10, 15 and 27.
  - **Windows** includes Windows Phone, Windows 8 and Windows 10.
- Flat shows each theme’s own controls. If you already use a texture, it stays on until you choose
  **Use original controls**. The theme stays on this device, and all artwork ships with the app.

## 0.14.0

- **Switch agents in the same chat.** At a usage limit, pick **Switch agent** and choose who should
  continue. You can also switch from **Chat settings → Answers with**. Review what will be shared and
  choose whether to continue the interrupted request right away. Long chats pass along recent work and
  instructions first. When available, a searchable record lets the next agent look up older details.
- **Hide from other models.** Tap a message to leave it and its replies out of future handoffs. You can
  also hide an individual reply or show it again. Hiding cannot recall messages already received or
  restrict access to files in a shared folder.
- **Auto-accept commands.** In a Codex chat with Full access, turn this on under **Chat settings → May do**
  to approve new shell command requests immediately, including during a running reply. This includes commands
  that delete files. It starts off in every chat and resets when you leave Full access or change accounts or
  providers. Separate requests for network access, terminal input or file changes still use their own rules.
- **Codex helpers on Ultra.** A helper can report its effective reasoning level as `xhigh` while its selected
  effort is Ultra. Crosstalk now checks the helper's configured effort before stopping the reply.

## 0.13.5

- **Claude Code keeps itself up to date.** Claude Code updates itself only while it runs in a terminal, and Crosstalk
  runs it without one, so it stayed on the version it was installed with (on one Mac, a month old and without Opus
  5.6). Crosstalk now runs Claude Code's own updater a few minutes after it starts and every four hours. Chats move to
  a new version when their Claude Code next starts; a reply that's running isn't touched. Claude Code is left alone if
  its updates are turned off in its own settings (`DISABLE_AUTOUPDATER`), if it was installed with Homebrew or npm, or
  while the disk is nearly full. Settings → Accounts says which, and when it last updated.

## 0.13.4

- **Opus 5.6 and Sonnet 5.6.** Anthropic released both on 21 December. Claude Code 2.1.354 and later lists them
  itself, and Crosstalk shows them first, with Opus 5.5 and Sonnet 5.5 under **More models**. On a machine whose
  Claude Code is older, they're at the top of the list anyway, each saying it's newer than that Claude Code, which can
  still use it (update Claude Code in Settings → Accounts when you can). A chat already on Opus 5.5 or Sonnet 5.5 stays
  on it until you pick another model.
- A model Claude Code says your account can't use (greyed out in its own list) isn't offered under More models.

## 0.13.3

- **Every Claude model can be picked from the list.** A chat's model list showed only what Claude Code's own list
  named, which on some plans and older versions is four models: anything else (Mythos 5.2, an earlier Opus) had to
  be typed by its exact name. Now the newest of each family are the ones to pick from, and **More models** has every
  other one: the earlier versions, and the models Claude Code doesn't show in its own list, each saying it may not be
  available on your plan. Typing a name is still there, last, for those who want it.
- A model typed by name is said the way people say it ("Mythos 5.2"), with what was typed beside it.

## 0.13.2

A round of bug fixes, each with a test that failed before it.

**Chats**
- A message still sending (photos uploading) when you left the chat and came back could be sent twice: the box now
  says Sending… until it's gone.
- A reply waiting for a usage limit to reset was cancelled when an unsend was refused; it keeps waiting now.
- A message unsent on another device could come back after this one reconnected.
- Renaming a chat and quickly back left the wrong name.
- An edited message can't be longer than a new one is allowed to be.
- With little room above the keyboard (a folded phone's outer screen, a phone held sideways, a big text size), the
  message box could end up under the keyboard. The bar steps aside then, and the box stays in sight.
- A group chat's "+2" chip under the message box is a finger's size.

**Settings**
- A spending limit typed with a decimal comma ("12,50") was saved 100 times too big.
- Pasting a pairing link into the code box filled in a wrong code.
- Search found nothing for several switches ("Sign out devices that go quiet", "Reduce see-through effects" and more).
- In a group chat, a rename made on another device could be undone from Name and role.
- Storage said caches clear by themselves when switching that on had failed.
- Countdowns read "1 h 60 min"; a nearly full disk read "0 GB free".
- "Use these for new chats too" showed a model by its raw name, and offered itself when nothing differed.
- A stray panel was drawn round "Set up with an AI agent" under see-through themes and textures.

**Machines, terminal, bookmarks, screen**
- After the machine restarted, the terminal kept showing shells that were gone (typing into them did nothing); it now
  lists the shells the machine has, from other devices too.
- A bookmark of a deleted chat or an unsent message stayed on an open Bookmarks screen.
- The Screen page could show a slow machine's late answer under the machine picked after it.
- The chats drawer holds the focus while it's open, for a keyboard or a screen reader, and gives it back when it closes.

**The machine itself**
- A malformed address could show the machine's own code and folders to whoever asked; it gets a plain error now.
- Requests with the wrong kind of data gave errors instead of a plain "can't read that".
- A chat's history could be asked for whole, all at once.
- `crosstalk-hub pair` failed with "database is locked" while a reply was being written.
- A cleanup timer kept running after shutdown, and memory grew with every reply handed between agents.
- Crosstalk always ends when it's told to stop, even if shutting down hangs, so it's started again.

## 0.13.1

- **Interrupt takes the tap.** On a small touch screen (a folded phone's outer screen), a tap on Interrupt sometimes
  ended in something else: a press held a moment selected the button's word and brought up the phone's Copy / Select
  all bar instead, or the tap focused the button, which opened the message's own row of actions and moved the chat
  under the finger. The small buttons under and in a message can't be selected as words now, and a tap inside a
  message no longer opens its row (a keyboard's Tab still does).
- **The chats list's storage line reads on every theme.** "This machine's storage is low" was orange words on an
  orange wash, under 4.5:1 on the colourful themes and see-through textures. Its words are the theme's own colour now,
  with the warning in its icon and frame.

## 0.13.0

- **A chat's name is changed where it's shown.** Tap (or click) the name in the chat's bar: it becomes a box with
  the name selected. Enter or a tap elsewhere saves it, Escape puts it back. In Chat settings, the This chat row
  now says "Rename, pin, duplicate, export or delete", so the name box inside it can be found.
- **The weekly Fable limit is said as what it is.** Claude Code has a weekly allowance for Fable of its own. When it
  ran out, a reply said "Claude Code is out of messages", though every other model still had usage. It now says
  "Claude Code's weekly Fable limit is used up", when it comes back, and that other models still work, with
  **Change model** under it to pick one. The same goes for any other limit on one family of models (Opus, Sonnet).
- **A warning before a limit runs out.** When an agent's weekly limit passes 80%, and again at 95% (a shorter one at
  90%), every open device says so, with when it resets, and a notification goes to your phone. For a limit on one
  family of models (the weekly Fable limit) it says that chats on it will stop and to switch them to another model to
  keep going. Once per limit and period: it doesn't repeat, or come again after a restart.

**Textures are the whole look now**
- **A texture draws everything, not just the bars.** Skeuomorphic, Liquid glass and Aero used to repaint the top bar,
  the buttons and a few fields, and leave the rest flat. Each now draws the whole app in its material: cards and rows,
  the glyphs and the tiles they sit on in Settings, every kind of button and field, switches, meters and counts, a
  chat's bubbles, code, steps, requests and status line, the chats list, menus and sheets. The app works exactly as
  it does under Flat: nothing changes size or place, and words read as well as they did.
  - **Skeuomorphic:** plates and wells of brushed metal, engraved glyphs on glossy tiles, screens let into the page
    for code and steps, a band of warning tape on a request.
  - **Liquid glass:** everything rounded all the way, with rims, inner glows and beads of glass; glyphs with a body
    and a small shadow.
  - **Aero:** small window corners, panes with a lip of gloss, two-tone buttons that glow under a pointer, glossy
    tiles and meters.
- **Aqua**, a fifth texture, after the first Mac OS X: pinstripes on every panel, lozenge buttons of clear gel, round
  jewels for tiles, counts and knobs, candy-striped switches and meters, and your own messages as gel.
- **Themes made for a texture.** Each texture has three of its own, on a white, a dark grey and a true black page:
  Metal (brushed aluminium and graphite), Aqua (pinstripes and ripples of blue), Pools (soft pools of colour to see
  through glass) and Beams (bands of light for Aero). Pick a texture and Settings recommends its three, under the
  textures and first among the themes; every other theme still works with every texture.

## 0.12.1

- **Navigation at the bottom sits lower on a phone with a home indicator.** The bar stood on an empty band about as
  tall as itself (the phone's whole inset plus the bar's own padding). It now keeps just clear of the indicator.

## 0.12.0

- **Navigation at the bottom** (Settings → This device → Navigation, off by default): each screen's bar, with the
  chats button, the title and the screen's own buttons, goes to the bottom of the screen, where a thumb reaches it
  with the phone in one hand, like Safari's address bar on an iPhone. In the chats list, Search, New chat and Close
  go down with it, and New chat's menu opens upward. The bar steps aside while the keyboard is up, so the message box
  sits on the keyboard. It's each device's own choice.
- **Top**, in a long message's row of actions, beside Copy: back up to the message's first line. A long reply's
  actions are under its last line, screens below where it starts. Short messages don't have it; your own long
  messages do. It works while a newer reply is still being written.
- **A reply's steps stay folded.** The commands and tool calls under a reply are one line that opens when you tap
  it, while the agent works too: the line says the step it's on. A working reply used to open its list by itself and
  keep it open however long it grew, which filled the chat with commands. A list you open stays open while you're
  in the chat, and every list is folded again when you come back from another chat. The Working panel's "View steps"
  shows its steps opened: that's what it was opened for.

## 0.11.0

**Quiet devices are signed out**
- **A device that sends no message for 30 days is signed out**, and pairs again with a new code. On by default;
  the switch is in Settings → This device → Paired devices ("Sign out devices that go quiet"). A device's line says
  when that's a week away, and a signed-out device is told why. Devices paired before this version start their 30
  days now. Linked machines are never signed out this way.

**Security**
- **Strangers on the network.** What Crosstalk accepts without a sign-in is small and bounded (64 KB, ten seconds),
  and a code or key is checked before anything else is read: an open connection can't be used to fill the machine's
  memory. Wrong codes are counted per caller, as they arrive: someone guessing can no longer lock everyone out of
  pairing, or slip more guesses in by sending them slowly.
- **Pages elsewhere.** Crosstalk answers only under a name it knows for the machine, tells only the app's own pages
  they may read an answer, and takes a live connection only from them. The app's pages come with a content policy
  (scripts from the machine itself only, no frames). A reply's links go to the web or to mail, nothing else.
- **Sign-ins stay out of addresses.** A live connection carries its sign-in beside its name, not in its address,
  where logs would keep it. The first pairing code lasts an hour, not a day.
- **Other machines' agents can't drive a chat that acts without asking**, unless you allow it (Settings → Agents
  together). A chat they start here asks before it acts.
- **Crosstalk's private files.** Its database, keys and saved sign-ins are readable by your user only, and Claude
  Code's file tools are kept out of them. A linked machine with a limited sign-in can't point this one at its own
  ports. Setup helpers make no pairing code once a device is paired.
- **Signed updates.** A release's list of checksums is signed, and the Update button takes only a signed release.
  Releases are built and published by separate jobs, with every build tool pinned to an exact version.
- **Less said to strangers.** The version is told only to signed-in devices and the machine itself; an error nobody
  planned for says "Something went wrong" with a number to find it in the log, not the error's own text.
- **Phones.** The Android app's sign-ins stay out of cloud backups and phone-to-phone transfers. Pairing over plain
  http to an address on the internet is refused. A notification opens only the app.
- [docs/SECURITY.md](docs/SECURITY.md) says how all of it fits together, and what to set behind your own proxy
  (`CROSSTALK_ALLOWED_HOSTS`).

## 0.10.1

- **Aero**, a fourth texture, after Windows 7: frames of frosted glass that take a wash of the theme's accent, with a
  gloss and streaks of reflection across their upper half; two-tone buttons with a bright inner line that glow in the
  accent under a pointer; glossy meters; and a soft glow behind a frame's title. On any theme, like the others.
- **Agent pictures belong to the theme.** An agent's picture is now its mark in its own colour, brighter on a dark
  page and deeper on a light one, on a tile of the theme's colour with a line of the agent's colour round it. They
  were a white mark on a patch of muted colour, which looked out of place on a theme and alike from one agent to the
  next.

## 0.10.0

**Updates from the app**
- **A new version is one tap away.** Crosstalk looks for a newer release a little after it starts and every few hours.
  When there is one, Home says "Crosstalk X is available" with one button, Update, on every device. It downloads the
  version for that machine, checks it, and starts it once your chats are quiet (or at Restart now).
- **Settings → Machines → Updates** shows each machine's version, whether it's up to date, Check now, and what's new.
- A download that fails changes nothing and says why. A machine that's offline just doesn't offer anything.
- Nothing about you or your machine is sent: it's the same request any download makes.
- Earlier versions kept beside the program no longer pile up: an update keeps the newest one.
- Crosstalk run from its source code, or started by hand, is updated the way it was installed.

**Textures**
- **A texture beside the theme** (Settings → This device): how bars, buttons and panels are drawn, on any theme and
  without changing its colours. **Flat** is the look so far. **Skeuomorphic** is brushed metal bars, raised and glossy
  buttons that sink when pressed, wells for what you type in, and metal knobs on switches, after the classic Mac.
  **Liquid glass** gives clear, shiny panels and buttons, with what's behind sheets and menus blurred through them.
- **Liquid glass is a texture now, not a theme.** The theme that had its name is **Nebula** (the same pools of
  colour); a device that used it gets Nebula with the Liquid glass texture, and looks as it did.
- **Terminal** is neon green on true black.

**Animations**
- **A closing sheet drops off the screen whole.** On a computer, a closed sheet (Chat settings, opened from the chat's
  options or its permissions) dropped only by its own height and hung there half on screen for a moment. It now falls
  all the way, from wherever it sat, and sheets rise in on a computer as they do on a phone.
- **Chat settings moves.** A section's arrow turns, what's in it drops in, and the sections under it glide out of its
  way (the sheet itself too); its rows, cards and steps answer a press like every other button, and a tick pops in on
  what you pick. The same for the theme tiles, group chat set-up, a question's options and the app's text links,
  which had no press at all. With Reduce Motion on, none of it moves.

**Chat settings**
- **The ring opens Memory and usage**: how full the model's memory is, your plan's limits and what the chat has cost,
  in one place, then what you can do about the memory. The closed row names the limit nearest full.

**Phones and computers**
- **The screen fills the window with the chat list hidden.** It was a column 860 px wide in the middle, which left a
  bar each side of an unfolded phone held sideways. The top bar reaches the screen's edges past a cutout at the side.
- **The message box stays above an iPhone's keyboard.** The keyboard sometimes came up without the phone saying so
  (a tap on a box that already had the focus, coming back to the app), and the message box was left under it.
  Crosstalk now looks for itself around every touch, focus and letter typed, and while a box has the focus.

## 0.9.1

- Fixed: when the image editor's server died in the instant after a restarted Crosstalk found it, Crosstalk said so
  but kept its note of that server.
- The release builds again when a version is tagged (a typo in the build recipe had stopped 0.9.0's first try).

## 0.9.0

**Getting started**
- **The installer is four plain lines and a QR code.** A first install ends with the pairing code and its QR code for
  your phone, and opens Crosstalk in the computer's own browser when you're sitting at it. An update just says what it
  went from and to. Without Tailscale it still installs and says the one thing left to do.
- **Set up an agent in one tap.** The welcome card installs Claude Code or Codex right there if the computer doesn't
  have it, and its sign-in opens the moment it's in.
- **Gemini CLI can be set up from the phone on a new machine.** A Gemini CLI that had never run asked two questions
  nobody could answer; Crosstalk answers them and goes straight to Google's sign-in.
- **No Node.js needed.** Gemini CLI and OpenCode install on a machine without it (Crosstalk gets one for its own use).
- **Pair a phone from the computer.** The welcome card offers it when Crosstalk is open on the machine itself, and
  the pairing dialog says what's missing when a phone couldn't reach the machine yet.
- On an Apple silicon Mac the installer also adds **Crosstalk Hub**, a small menu-bar app: Crosstalk's status, Pair a
  phone and its log, without a terminal.

**Chat settings**
- **One sheet for everything about a chat.** The sliders button in a chat opens Chat settings, with five plain
  sections: Answers with (account, model, effort and the model's extras), May do (permissions, each said in one
  sentence), Helpers, Memory (how much the model remembers, Summarize now, Start fresh) and This chat (name, folder,
  pin, duplicate, export, delete). A group chat has the group's own section first, then one block per agent.
- **The row under the message box is two chips and a ring**, saying what's in force in words ("Opus 5.5 · High",
  "Asks first"). Tap a chip, tap a choice: switching model or permissions is still two taps.
- **The same choices look the same everywhere**: New chat's More options and Settings → New chats use the sheet's
  own building blocks, and the sheet offers "Use these for new chats too".
- Each choice says when it takes effect (at the next reply, after helpers finish, or with a fresh start).
- A chat's header names the model as the chips do ("Opus 5.5", not its id).
- Fixed: while a chat waited for your approval, the small status dot on its picture swelled into an orange blob.
- Fixed: in Safari, pressing Tab in an open sheet or dialog could move the focus to the page behind it.

**Agents working together**
- **Helpers on another account.** A chat's agent can hand helper work to an account you choose instead of spending the
  chat's own: the same agent on an API key (Claude Code's helpers on a Claude API key rather than your plan), another
  agent (Codex helping Claude Code), another service, or one of your own models. "Helpers run on" is in Chat
  settings → Helpers, in New chat's More options, and in Settings → Agents together as the default for new chats. Each helper
  shows in the chat while it works, asks through the chat for anything above the chat's permissions, stops with Stop,
  and its cost goes on its own account (and respects that account's spending limit). For Claude Code and Codex chats.
- **Quick questions** (was Teamwork): agents can ask another agent one read-only question, and you choose who they
  can ask. Their cost is recorded and counts towards spending limits now.
- **Group chats are easier to start.** "Add an agent" lists every account that can answer in one tap, and there is
  one choice for how they work together: one leads and the others help when asked, everyone answers in turn, or one
  builds and another reviews. The finer points are under More.

**Themes**
- **Settings → This device → Theme.** Thirteen looks to pick from: OLED black (as before, still the default), Charcoal,
  Midnight, Ember and Terminal; three light ones (Light, Paper, and Sunlight for outdoors); and colourful ones with
  see-through panels: Aurora, Sunset, Ocean, Dawn and **Liquid glass**.
- **Your own:** a background colour, a gradient (its colours, angle, shape) or a picture of yours with blur and dimming;
  an accent colour; how see-through and how rounded panels are. Words stay readable whatever you choose, and a theme is
  this device's own.

**Foldables, phones and computers**
- **Unfolding a foldable no longer cuts the screen in half.** The two-part layout for a half-folded phone is now that
  device's own choice (Settings → This device, shown on phones that fold) and off until you turn it on.
- **Phones:** a long reply's actions stay within reach; a group chat keeps its full message box while agents work, with
  each agent's Stop on its own line; back from the background, a chat says it's catching up instead of showing stale
  work; small fixes at 320 px.
- **Computers:** drag the chat list's edge to resize it; Ctrl/Cmd+K jumps to a chat and Alt+N starts one; drop files
  anywhere on a chat; Esc closes what's open; a chat is ready to type in when it opens; sheets are centred dialogs.

**Removed**
- **Model pool** (one model split across several machines). Models on a single machine (Settings → Your own models)
  work as before. A machine that had a pool keeps its accounts and data.

**Linux and Windows**
- Every change is now checked on Linux: the tests, the built program, a real install as a background service (start,
  stop, update, remove) and each agent's own installer.
- Fixed on Linux: the restart-when-quiet scripts say when `sqlite3` is missing instead of failing silently, setting up
  another Linux machine needs no python, cleaning up storage knows where Linux keeps pip's and Homebrew's downloads
  and the Trash, the terminal opens the person's own shell, and setup no longer speaks of a Mac's folders there.
- The Linux installer needs no python, waits for Crosstalk to answer before saying it runs, and tells an Ubuntu
  inside Windows how to turn systemd on. The Windows installer follows what it prints now.
- Hints for a missing tool name the package manager the machine has (apt, dnf, pacman, zypper or apk).

## 0.8.1

- **Screen shows the Mac's real desktop.** It signs in to Screen Sharing as the Mac's own account, with the account
  filled in: you type the password you log in to the Mac with. (macOS gives a sign-in by the separate screen sharing
  password a login screen of its own, not the desktop.) If that's what you're looking at, Screen says so and takes the
  account's password right there. A full name typed as the account works too.
- **Screen behaves like a remote desktop with a mouse**: it opens in Control, the keyboard is the machine's at once and
  stays so after you use a button of the page, the whole screen fits the window and follows its size, and there's a
  full screen button. Watching, a click or a key says how to take control.

## 0.8.0

Fewer things to learn, and the same word for the same thing everywhere.

- **One rule for a message sent while the agent works.** It goes into the running reply by itself, and the agent reads
  it at its next step. One button, **Interrupt**, stops the reply and answers your message now. Send now, Answer now
  and Read it now are gone.
- **The chat list is ordered by what needs you**: Pinned, Needs you, Working, Recent. Each row says its state in words
  ("Needs your OK", "Working · 12m", "2 helpers working", "Back at 5:00 AM") instead of a coloured dot, and shows whose
  chat it is by the agent's logo. Screen, Bookmarks, Terminal and Settings are one row under the list.
- **Settings is one list of pages** with a search field: Accounts, New chats, Agents together, Usage & costs, This
  device, Machines, Your own models. What needs you is at the top, each with a button that does it there. The plan
  meters are on Usage & costs itself, and a dozen switches nobody needed are gone.
- **One Accounts list.** Every account once (a plan you sign in to, an API key, another service, a model of your own),
  each with its state and its own actions, and one "Add an account".
- **New chat asks one thing: the folder.** The name, a template, the account, model, effort and permissions are under
  More options, whose closed row says what the chat starts with. It stays open on a device where you open it.
- **Stop helpers.** Helpers still working after their agent's reply has ended can be stopped from the chat, in two taps.
- **Codex installs without Node.js**, from OpenAI's own build.
- **Pair by scanning.** The installer and `crosstalk-hub pair` show a QR code under the pairing code: point the
  phone's camera at it and Crosstalk opens with the code filled in. On an iPhone the pairing screen says to add
  Crosstalk to the Home Screen first, since the icon is what gets notifications.
- **One word per thing**: machine, device, chat, account, helper, reply, folder, across the app, its messages and
  these docs.
- Back from a page of Settings is the list of pages, then the screen you came from.
- On a phone, the + and the mic and the row of chat settings under the message box take a tap 44 px tall.
- The app loads about four times lighter over a phone's connection (its files go out compressed).
- The log says the day and the local time, and why a reply failed.

## 0.7.1

- **Updates apply themselves.** A new version starts once the chats have been quiet for two minutes; Home says
  "Update ready" meanwhile, with Restart now. It never restarts over running work by itself.
- **The memory guard steps in.** When the machine runs low on memory it now says what is using it and in which chat,
  ends idle agents, asks the agent to close its browser pages, and if it keeps getting worse stops that reply and
  closes the agents' browser pages before the machine freezes. After a freeze it doesn't re-run the reply that caused
  it. Settings → Memory → "Free memory by itself" (on).
- **Back works like an app's.** The phone's Back goes to the screen you came from, and closes the chat list or a
  dialog first, instead of leaving Crosstalk.
- **A first chat always starts on an account that can answer**, and offers Sign in where it can't.

## 0.7.0

- **Screen**: see the machine's screen live in the app, with buttons that take the view to each window (an agent's
  first), and take control to click and type on it from your phone. Agents can use the screen too, once you let them:
  for apps with no command line and for dialogs waiting on the screen. It works through the machine's own screen
  sharing, turned on once ([docs/SCREEN.md](docs/SCREEN.md)).
- A working chat has a button that goes straight to the screen.

## 0.6.11

- Claude models always show their version ("Opus 5.5", not "Opus"), even when Claude Code names one by its family only.

## 0.6.10

- Unsend that Claude Code can't do (it has summarized the conversation since that message) says why, and its notice offers **Start fresh and unsend** in one tap. After starting fresh, unsending works.

## 0.6.9

- Each agent shows its own logo (Claude Code, Codex, Muse Code, Antigravity, Gemini CLI, OpenCode) instead of two letters.

## 0.6.8

First public release.

- **One-line install** for Mac, Linux and Windows (WSL2), from GitHub Releases, checked against SHA256SUMS.
- **Easier first run**: the welcome card signs Claude Code or Codex in with one tap, from your phone.
- **Folder list**: New chat, group chats and templates list the computer's folders to tap, with a path field under them.
- **Bookmarks**: bookmark any message; Bookmarks in the sidebar lists them from every chat and machine.
- Messages keep flowing to the agent while its helpers work in the background (Settings → Agents → Teamwork).
- An agent whose sign-in stopped working says so on every device, with a Sign in button that works from the phone.
