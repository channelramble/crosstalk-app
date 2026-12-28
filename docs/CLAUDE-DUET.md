# Claude Duet in Crosstalk

[Claude Duet](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) works on Anthropic's side, on
a computer of its own. With its connector switched on, it can also be the agent of a Crosstalk chat: it works in the
chat's folder on your computer, asks for your OK in the chat, and its answer is there. The thinking is paid the way Duet
always is: by your Claude plan, or by Duet credit while you have some.

It's in Crosstalk from 0.17.2 on, for hubs on a Mac or Linux (Windows runs the Linux one).

## Set it up

Open **Settings → Accounts → Claude Duet** and switch it on. Three steps follow, one at a time.

1. **Let it in.** Duet needs an address it can reach. Crosstalk adds one small device to your Tailscale network, called
   `door-` and five letters. Tap **Open Tailscale**, sign in with the account you use there, check the device's name and
   tap **Connect**. If Tailscale asks whether the device may use **Funnel**, that's its public address: allow it. A new
   address takes a few minutes until the internet knows it.
2. **Add it to Claude.** Tap **Open connectors** and use the Claude account whose plan or credit Duet uses. Then
   **Add → Add custom connector**, paste the address, **Continue**, choose **API key** as the sign-in method, paste the
   key, **Add**. If there's no "API key" there, Crosstalk shows the same key as a header to add.
3. **Give it something to do.** Among your connectors in Claude, set the tools of **Crosstalk** to **Always allow**.
   What Duet may do on your computer, Crosstalk asks you in the chat. Then start a chat with it.

## Use it

Pick **Claude Duet** in **New chat**, or hand it an open chat with **Switch agent**: it's told what was said and done so far.

Duet doesn't notice a new message by itself. Write your message in Crosstalk, then tell Duet **"Do my Crosstalk jobs"** in
its app or on [claude.ai/duet](https://claude.ai/duet). After each message it listens for the next one for about 20 minutes,
so you can go on chatting in Crosstalk meanwhile. The chat always says when a message waits for it, with a button to copy
those words.

- Messages you write while it works reach it with its next step. **Stop** ends its work at once.
- What it may do is the chat's own setting: **Asks first**, **Can edit**, **Auto** or **Full access**. Reading outside the
  chat's folder asks, too, unless it has full access.
- Its model and effort are picked in Duet's own settings.
- If Duet asks you about every message, give it the rule under **If it asks too often**: it says that these messages are
  yours.
- It can't be in a group chat, and other agents can't ask it.

## What can reach your computer

This is the one part of Crosstalk with an address on the internet, and only while you have it switched on.

- **Its own device, with nothing behind it but the connector.** The rest of Crosstalk, your computer and your Tailscale
  network can't be reached through it. It never changes your computer's own Tailscale.
- **A key.** Without it, a call is turned away before anything looks at it. Crosstalk keeps the key itself only until an
  hour after Claude first used it, then only its fingerprint.
- **Only from Claude.** Calls count only from [the addresses Anthropic uses](https://platform.claude.com/docs/en/api/ip-addresses).
- **Only your messages.** The connector's tools do nothing by themselves: each works for one message you wrote in one of
  your chats, in that chat's folder, with that chat's permissions.
- The connection is encrypted up to your computer. Tailscale's relays pass it on without being able to read it.

What Duet reads and what commands print goes to Anthropic, as with Claude Code.

**New key** makes another one: remove the connector in Claude and add it again. **Remove** takes the device out of your
Tailscale network and forgets the key. Switched off, the address is closed, and everything is still there when you switch
it on again.

## If something's wrong

| What you see | What helps |
| --- | --- |
| "Claude Duet takes this once you tell it to." | Tell Duet "Do my Crosstalk jobs". |
| "Claude Duet is busy with another message." | It takes this one next. To have both done at once, tell it "Do my Crosstalk jobs" again. |
| Claude can't connect while you add it | Wait a few minutes: a new address isn't known everywhere yet. Check that the address ends in `/mcp`. |
| Duet says it has no Crosstalk tools | The connector was added in another Claude account, or its tools are set to **Blocked**. |
| Duet stops and asks in Claude | Set the connector's tools to **Always allow**, and give it the rule under **If it asks too often**. |
| "Something used the connector's key from …" | Someone else has the key, or Anthropic's addresses changed. Make a new key, and update Crosstalk. |
| It doesn't open | Crosstalk says why and tries again by itself. On a network that blocks Tailscale it can't open. |

The program for the public address is a small one of its own ([hub/door](../hub/door)), made with
[Tailscale's library](https://tailscale.com/kb/1244/tsnet). Crosstalk downloads it from its own signed release the first
time you switch this on.
