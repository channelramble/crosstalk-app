# Crosstalk bridge 1

The paired hub supplies a live conversation, composer, settings and sheet content. Its web app describes the surrounding controls. A client displays only the surfaces it advertised. A browser never needs a bridge. The [TypeScript types and validators](../shared/src/native.ts) and the JSON files linked below define the wire format. These are examples with fictional content. The app version in [VERSION](VERSION) is independent of the hub.

## Starting a document

The shell accepts a code or a pairing link, verifies the hub address, and posts the eight-character code, platform and suggested device name to `/api/pair`. Never follow a redirect with a code or sign-in. Require a valid HTTPS certificate. Apply the local address exceptions in `plainHttpElsewhere` for HTTP. Keep tokens in the platform credential store. A link alone does not authorize pairing.

At document start, in the main frame at the paired origin's root only, define a frozen `window.crosstalkNative`. The value below uses an illustrative platform binding.

```js
Object.freeze({
  protocol: 1, platform: "ios",
  app: { version: "1.0.0", build: 1, settings: [] },
  device: { name: "Phone", os: "iOS" },
  draws: ["list", "bar", "tabs", "menus", "alerts"],
  can: ["haptics", "resizes"],
  look: { scheme: "light", contrast: false, reduceTransparency: false, reduceMotion: false, textScale: 1 },
  post(json) { transport.send(json) }
})
```

`app.settings` holds the app's own rows for Settings → This device. A row with `on` is a switch, any other a button. One with `"about":"notifications"` is shown under Notifications, the rest under This app. Send [settings](protocol/fixtures/settings.json) to replace them all, for example after a permission changed. `previews` may list the extensions your preview shows (`["pdf","png"]`). The page then offers Preview for those files only.

An optional one-use, configurable `window.crosstalkNativeSession` carries the [saved machines](protocol/fixtures/session.json) before the first render. The paired page consumes and removes it. No token lookup operation exists. Never inject this object in subframes, other origins, downloads or a navigated document. Verify the frame and the scheme, host and effective port again on every message. Reject unsafe navigation and open allowed external links outside the web view.

Both directions carry **one JSON string per call**. The page installs `window.crosstalkNativeReceive(json)` before posting [ready](protocol/fixtures/ready.json). The shell waits for ready. Start fresh on each document. Missing capabilities mean the page supplies the interaction. A later protocol can add fields, capabilities and message types. Ignore unknown values, malformed frames and expired replies. The [future screen](protocol/fixtures/future-chrome.json) should still render. The [unknown message](protocol/fixtures/future.json) should do nothing. Use an [icon mapping](protocol/icons.json), an optional 24-unit outline or a labelled fallback. Never interpret an icon path as markup.

## Page to shell

Each link below is a complete, machine-readable example.

| Message | Meaning |
| --- | --- |
| [ready](protocol/fixtures/ready.json) | Web app version. Always first. |
| [chrome](protocol/fixtures/chrome.json) | Replace the bar, back action, overflow, segments, search, tabs and grouped commands. While `screen.modal` is true, one of the page's sheets stands over this screen, with its own title and buttons. The screen is still described as it is, with everything `off`. `back` then closes the sheet. |
| [list](protocol/fixtures/list.json) | Replace chat sections, search, new chat choices, machines and destinations. Preserve order, state words, selection, folds, swipe actions and menus. A blank fold action means a fixed section. `agents`, when there are any, stand above the chats: what each is doing and how much of its plan is used. |
| [look](protocol/fixtures/look.json) | Use the supplied colors in theme mode, system materials and colors in platform mode and only the page in web mode. Web mode restores the entire content area. An app starts in theme mode, with the web app's own look. Platform mode is the person's choice (Follow system appearance). |
| [session](protocol/fixtures/session.json) and [sign-out](protocol/fixtures/signed-out.json) | Replace the saved machine list. Validate the home origin. Empty means erase saved sessions, clear the private web profile and stop listening. Removing the home machine ends the local app session. Never silently promote a different origin or log these frames.<br>Empty [with `ended`](protocol/fixtures/signed-out-by-home.json): the home machine ended this sign-in, not the person. **Erase nothing.** Keep the other machines’ sign-ins, the drafts and the settings, and go on listening to the others. Show pairing with these words and the old address filled in, and offer the other saved machines. The next pairing replaces the home sign-in only. |
| [menu](protocol/fixtures/menu.json) | Present the items at the supplied rectangle in page coordinates. Reply with a listed action or null. |
| [alert](protocol/fixtures/alert.json) | Show buttons and an optional text field. Reply with an object such as `{"button":"save","text":"Garden"}` or null on dismissal. |
| [setting](protocol/fixtures/setting.json) | Invoke an item the app advertised in app.settings, optionally with a new switch value. |
| [share](protocol/fixtures/share.json), [save](protocol/fixtures/save.json), [preview](protocol/fixtures/preview.json) | Platform share, file picker or preview. Validate the resource against the session. Send a token only to its own origin. Clean file names and never launch downloads automatically. |
| [composed](protocol/fixtures/composed.json) | A `compose` with an `id` is safe with the page (`ok: true`): in its chat's message box, or saved on this device until that chat's box can take it. Let go of your copy then, and only then. |
| [open](protocol/fixtures/open.json), [window](protocol/fixtures/window.json) | Open an external HTTP, HTTPS, mail or phone link in the system handler, or an internal route in a new app window. |
| [haptic](protocol/fixtures/haptic.json), [badge](protocol/fixtures/badge.json), [seen](protocol/fixtures/seen.json) | Give tactile feedback, set the count or remove a notification by tag. |

### One look

A Crosstalk app is recognizably the web app, whatever it runs on. Its bars, buttons, menus, gestures and materials are the system's own. The rest is the same everywhere:

- **The agents' pictures.** A tile with corners of 30 % of its side and an edge line of a 22nd of it (at least 1), the outline at 56 % of the side, filled even-odd. `mark.tile` has the three colors, worked out for the look that's on. A group shows its first two agents (`marks`), the first in front at the lower start corner.
- **States.** `waiting` is a dot and words in `warn`, `error` in `danger`. `working` is a turning ring in `accent` with words in `ink2`, `queued` a still ring in `ink3`. An idle chat has only its words, in `ink3`. Beside an open chat's title, idle is a dot in `good`.
- **Names.** Bold with a dot in `accent` when there's something unread. A long name ends in "…" and never runs under a button. A chat's title stands beside its agent's picture, with the line about it below.
- **Sections.** The name, then the `count` in `ink3`. Needs you is in `warn`, count included.

These fields are optional: an older web app doesn't send them. Then use `mark.color` for the tile, the rows for the count and nothing for the rest.

The page coalesces list and chrome updates per animation frame. Keep only newer revisions for each surface. Every item has a human label and opaque action. A key like `mod+n` means Command on Apple platforms and Control elsewhere. A disabled item (`off`) cannot run. An `on` value gives its selection. Items may have submenus, counts, help text, or a main or danger role. Send the action back verbatim. The app never infers behavior from labels or constructs a command from a chat ID.

A row can include `room` (the id) and `machine` (the exact session key). The row's own id and action are opaque. Search hits can omit both destination fields. Forward their actions to the page. Their snippets must never enter widgets, shortcuts or the offline cache. Only cache chat names from an unfiltered list. A [connection](protocol/fixtures/connection.json) message reports `machine`, `name`, `active` and `state` (connecting, open or closed). The active machine's message also names the chat on screen (`room`), in every theme. A host can send the `connection.retry` action to ask the page to reconnect its active machine, and `chats.refresh` to load every machine's chats again. `chat.new` opens New chat, also in a theme where the page draws the chats itself, and `focus.search` its search there. Retain the page across disconnects.

The shell checks the full origin, including scheme and port, before authenticated file requests. Only allow GET on `/api/rooms/<room>/uploads/<file>`, `/api/rooms/<room>/files?path=…`, `/api/rooms/<room>/folders/<folder>/<name>?file=…` and `/api/chats/<room>/export.md`. Reject redirects. Strip path components and sanitize suggested names before saving or sharing. Never authorize a link shared as text. Save requires a destination chosen by the user. Preview only recognized safe types.

## Shell to page

| Message | Meaning |
| --- | --- |
| [act](protocol/fixtures/act.json) | Run a currently displayed action. Pass search text as value. Obsolete actions and actions behind a modal are ignored. |
| [go](protocol/fixtures/go.json) | Open an internal route such as `#/room/garden`. No arbitrary navigation. A notification's address ends in `/home` (`#/room/garden/home`): the chat on the machine that sent it. Pass it on with that machine's key. |
| [settings](protocol/fixtures/settings.json) | Replace the app's own rows in Settings. |
| [compose](protocol/fixtures/compose.json) | Append a draft to the specified chat or the next selected chat. Attachment URLs must be uploads in that same chat. Never send automatically. |
| [look](protocol/fixtures/system-look.json) | Apply system scheme, optional accent and palette, contrast, reduced motion, reduced transparency and text scale. |
| [state](protocol/fixtures/state.json) | Report activity, width and safe insets in CSS pixels. With resizes, the shell owns keyboard avoidance and the page leaves the visual viewport alone. |
| [reply](protocol/fixtures/reply.json), [error](protocol/fixtures/error.json) | Either direction. Match a single outstanding id. Include either value or error. Cancel when dismissed or the page is destroyed. A visible request never times out. |

With the optional `listOutlines` capability, `list.outlines` maps a mark name to its path and box for this revision only. A row without its own path uses its named outline. Each list stands alone.

The optional `mark.path` is a filled even-odd SVG outline inside `mark.box` (four viewBox numbers). The optional `icon.path` is a stroked 24-unit outline. Both contain only SVG path commands and finite numbers. Use a local symbol if an outline is missing or malformed. The reserved `focus.search` command focuses the native search field. Shortcut `mod` means Command on Apple platforms and Control elsewhere.

An optional `machine` on `compose`, `go` and `seen` addresses one paired session. The home key is the empty string. Do not derive a destination from the row title. For custom links use `crosstalk://room/garden?machine=https%3A%2F%2Fstudio.invalid` (home when omitted) or `crosstalk://pair?url=https%3A%2F%2Fstudio.invalid#pair=ABCD-EFGH`. A pairing request must display the host and wait for confirmation.

## Notifications

Use the personal device's bearer header or the WebSocket subprotocol pair `crosstalk` and `bearer.<token>` on `/api/notes/stream`. Query strings are rejected. The server sends `{"t":"ready"}`, then envelopes such as `{"t":"note","note":{"title":"Garden","body":"Run tests?","tag":"a1","url":"./#/room/garden","room":"garden","request":true,"approval":{"id":"a1","kind":"command","canAlways":false}}}` and `{"t":"withdraw","tag":"a1"}`. A ping receives pong. This channel has no chat or terminal access. On connect the stream replays approvals awaiting a decision. Accept each notification under its stable tag, then reply with `{"t":"got","tag":"a1"}` on that machine's authenticated socket. After ten seconds with no receipt the hub also tries push. A keyed push carries the note itself or a withdrawal with the same tag. Remove the corresponding alert and badge entry on withdrawal, even on another device.

A pending decision carries `request: true`. An older hub may only supply `approval`. Treat either as a request. Without an `approval` object the card can only open its chat, even if it also contains `reply: true`. A truncated instruction must never become an inline reply.

To reconcile after an outage, send `{"t":"ping"}` on receiving `ready`. The hub queues pending requests before answering with `{"t":"pong"}`. Keep each still-pending card and acknowledge a repeated tag without another sound. Retire previously shown requests absent from this replay only for the same pairing and socket. A relay's replay says nothing about another computer's pending requests. Discard stale actions when a card changes, is withdrawn or belongs to a signed-out session.

A notification can open its room. Only an actionable approval offers decisions through the existing approval endpoint. A question with `question: true` always opens its chat. Offer inline reply only for a completed answer with `reply: true` and a room, never for a question or an approval. Require device authentication for decisions. Use the existing message endpoint for a reply the user explicitly submits. Never construct an approval from notification text.

A subscription with p256dh and auth keys receives one encrypted Web Push record following [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291) and [RFC 8188](https://www.rfc-editor.org/rfc/rfc8188). Subscriptions without keys retain their wake-up and fetch behavior. An encrypted subscription cannot fetch message text using its endpoint.

### iPhone delivery

An owner can install a private `apple-push.json` next to the hub's notification configuration. The hub reads it when an app next asks, without a restart. Use an owner-only regular file with permissions 0600 on Unix, and a private user directory on Windows. The fields are `keyId`, `teamId`, `topic` (the app bundle identifier), `environment` (sandbox or production) and `privateKey` (the PEM contents of the owner's provider key). No credentials are supplied by the app or returned by the API. Without this file the hub does not contact Apple.

A paired device can GET `/api/push/apple` for `configured` and `subscribed`, PUT its hex `deviceToken` and Web Push `keys` object, or DELETE its subscription. Every alert carries a generic visible fallback and a base64url `encrypted` Web Push record. Its content is the same as keyed Web Push. A background withdrawal uses the same collapse id. The app must reconcile pending alerts when it returns to the foreground. Background delivery is best effort.

## Optional client updates and folder transfers

An app can advertise one of `update.macos`, `update.ios-unsigned`, `update.windows-x64`, `update.windows-arm64`, `update.android`, `update.deb` or `update.flatpak` in `can`. A build that gets its updates from TestFlight advertises `update.testflight` instead, and the page says so. The home hub’s authenticated `GET /api/native` supplies the verified release manifest and its tag. A user who chooses Update sends `{"t":"setting","act":"native.update","value":"v0.15.4"}`. This value is the hub release tag. The installed app version is independent. Never accept a download URL, path or command in this message, and verify the package independently before it goes anywhere. Other switches retain boolean values.

### Apps that update themselves

An app that installs its own updates also advertises `update.self`. Mac, Windows, Linux and Android do; an iPhone's come through TestFlight. No website, no file to open, no installer to click through.

| Page to app (`t: "setting"`) | Meaning |
| --- | --- |
| `native.update.found`, value = release tag | The page noticed a release with a newer app. It looks every half hour. The app gets it by itself if its switch is on, and stays silent about it otherwise. |
| `native.update`, value = release tag | The person tapped Update or Try again: get it and put it in as soon as it's here. |
| `native.update.now` | The person tapped Restart now (Install now on a phone): put in the one that's ready. |
| `native.update.auto`, value = boolean | The switch "Update by itself". It's on until someone turns it off. |

The app says how it stands with `{"t":"update","step":"ready","version":"1.2.0","auto":true}`: after `ready`, and at every change. A phone adds `asks: true` while `ready` when its system will ask the person first: then it waits for their tap. `step` is `none`, `getting` (with `percent` when the size is known), `ready`, `installing` or `failed` (with `why`, one or two sentences for the person, with what helps).

Rules for the app:

- **Trust.** Fetch from the fixed release address and check the signed file list, the manifest and the file against the key in the app, every time. A tag says where to look and nothing else. Take only a newer version than the one that runs.
- **When.** By itself only while nobody would notice: the app hasn't been in front for some minutes (on a phone: it was left), nothing is being sent or fetched, no dialog is open, and `window.crosstalkNativeBusy()` is false on every page. It's true while words or files there would be lost. Quitting is also a good moment.
- **How.** Swap the files in one step, open the app again with the same chat, in the background if it was there. If the new version doesn't start, put the old one back, say so with `failed`, and don't try that release again by itself.
- **After.** Sign-in, drafts, settings and the system's permissions stay. The page says once that the app updated itself.

The signed app manifest names an exact length and SHA-256 digest for each file. Android accepts up to 128 MiB per APK. The remaining clients accept up to 512 MiB per file. The release job omits any individual installer over its limit before signing the file list.

A host advertising `folder.zip` handles the directory picker with MIME request `application/vnd.crosstalk.folder` and returns a ZIP. The existing folder importer unpacks it on the hub. In a `compose` attachment, `"folder":true` marks a ZIP containing a directory tree. The uploaded URL must match the destination machine and room. Without that flag, a ZIP is an ordinary attachment. Sharing only fills a draft.

## Client behaviour across platforms

Keep the last loaded page interactive during an outage. After two seconds show a slim reconnect message for the active computer only. The page leaves that to the app and shows none of its own. Before the first usable page show progress with a computer name, then recovery after about eight seconds. Retain recovery while retrying with increasing pauses up to one minute. Retry promptly on activation or network change. A terminated renderer needs a new page. Distinguish certificate, permission and process errors. Keep system controls, app menus and settings accessible. Provide retry, another paired computer if available, pairing and confirmed removal. Before clearing the profile, ask “Sign this device out? This clears all sign-ins, drafts and settings in this app. Chats stay on their machines. Pair again to come back.”

Wait for ready before routing links and shared drafts through the bridge. A page can own the whole screen without sending a list. Respect browser history in this mode and keep desktop decorations available. Never replace focused search text. Request listOutlines, reconcile by stable row id, and keep focus, scroll and open menus. Apply system text scale once. Report 1 when the embedded browser already scales. The page grows as a whole on a Mac. On an iPhone all of its words grow up to 135%, and past that what is read and answered goes on growing. While a sheet is open, dim the bar and the panes beside the page as the page dims itself (black, 30%), hide a phone’s tabs and take no input there. A tap on what is dimmed, and the system’s Back, run `back`, which closes the sheet. Leave the title of the screen as it is. The page keeps its sheets below the top inset. Each window owns its current commands. Retire them at document changes or modal presentation, leave system shortcuts and terminal input alone, and keep decisions off globally exported actions.

A notification may offer a decision only if its entire instruction fits, at most 150 characters and three lines. Use a smaller limit where necessary. A relayed note has a from object with url and name. Suppress it if a direct listener for that origin is connected. Otherwise open the source chat without offering decisions. When it no longer applies, the relaying hub withdraws it under the tag it arrived with. Never send a token to a forwarded address. Keep listening independently of the page, confirm already displayed approvals with got without repeating the alert, and stop retrying refused credentials. Preserve a failed reply for its original machine and room. An optional compose id identifies an insertion. A page that supports receipts sends { "t": "composed", "id": "…", "ok": true } only after the draft is stored. Without that receipt, offer the same message with the same id again: the page adds it once, and confirms it each time. A successful script evaluation alone does not confirm insertion. Report delivery failure and require unlock for decisions.

Use the device’s name for pairing. Keep the address on a rejected code and allow the person to see the code. Clean filenames for saving and sharing. Restrict unsafe types at the point of opening. Keep platform download provenance, remove partial writes on failure, offer progress and cancellation after a second and limit stalled transfers rather than elapsed time. Demo data, capture modes and appearance overrides belong in test builds only.
