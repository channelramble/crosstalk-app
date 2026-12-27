// What an agent is told with its next prompt of what the person hides from other models, or shows them again (hide.ts).
// One that has such a message is told to keep it to itself, by how it starts: it could pass it on in a question to
// another agent, a helper's task, a message to another chat, or a group chat's next reply. Once it's shown again, it's
// told that too. And one that was told of the chat without a message, because it was hidden, is given it when it's shown.
// What it was told is in its conversation's session: it's for that one alone, never for the agent that takes its place,
// and what a rewind takes back is said again.

import type { Member, Message, Room } from "@crosstalk/shared";
import type { Store } from "../db";
import { middleOut, oneLine } from "../takeoverNote";
import { knows, takeoversOf, toldOf, withTakeovers } from "./takeovers";

type Seen = Message & { seq: number };

/** What a conversation has been told of it, each with the chat's newest message by then (Message.seq). */
interface Told {
  /** That a message is private, and that it isn't any more, by the message's id. */
  private: Record<string, number>;
  open: Record<string, number>;
  /** The messages it was given once they were shown, by their seq. */
  shown: Record<string, number>;
}

interface Session extends Record<string, unknown> {
  hidden?: Told;
  /** In a copy (duplicate.ts): its conversation is a fork that has all that was copied. */
  hasCopied?: true;
  /** Or it read a note of that: the messages it went in with, and those the note left out, by their seq. */
  handoffWith?: string[];
  handoffWithout?: number[];
}

/** What goes in front of a prompt, and the messages it's about: private now, not private any more, and new to the agent. */
export interface HiddenNews {
  text: string;
  private: string[];
  open: string[];
  shown: number[];
}

/** The most of it for one prompt (the next one brings the rest): messages named, and characters of those it's given, in all and of each. */
const NAMED = 20;
const GIVEN = 30_000;
const GIVEN_EACH = 10_000;

/** Null: nothing changed since the member's last prompt. `kept`: what it isn't told of (Engine.keptFrom). */
export function hiddenNews(store: Store, room: Room, member: Member, kept: (m: Seen) => boolean): HiddenNews | null {
  const session = store.getMemberSession<Session>(member.id);
  const told = session.hidden;
  const list = takeoversOf(session);
  const fresh = store.freshFrom(member.id);
  const copied = store.copiedThrough(room.id);
  const group = !!room.chat?.group;
  // Its words are quoted here, so only to a conversation that has them for sure.
  const has = (m: Seen) => {
    if (m.seq <= fresh || (group && !(m.authorKind === "human" ? m.hiddenFor?.includes(member.id) : m.memberId === member.id))) return false;
    // Of what was copied, a note may have left out the oldest: it says how many, not which.
    if (m.seq <= copied && m.seq <= (list[0]?.since ?? copied)) return !!session.hasCopied || m.seq in (told?.shown ?? {});
    return !kept(m) || (list.length > 0 && knows(list, store.getLastSeen(member.id).seq, m));
  };

  // The first message of what was hidden with one tap stands for all of it.
  const taps = new Map<number, Seen>();
  for (const m of store.hiddenMessages(room.id)) if (m.authorKind !== "system" && m.text.trim() && !taps.has(m.hiddenAt!) && has(m)) taps.set(m.hiddenAt!, m);
  const known = new Set(Object.keys(told?.private ?? {}).filter((id) => told!.private[id] > (told!.open[id] ?? 0)));
  const now = [...taps.values()].filter((m) => !known.has(m.id)).slice(-NAMED);
  const open = [...known]
    .map((id) => store.getMessage(id))
    .filter((m): m is Message => !!m && !m.hiddenAt)
    .slice(0, NAMED);

  const given: number[] = [];
  const blocks: string[] = [];
  let chars = 0;
  const without = [...list.flatMap((t) => t.omitted ?? []), ...((session.handoffWith && session.handoffWithout) || [])];
  for (const m of store.messagesBySeq(room.id, [...new Set(without)])) {
    if (m.hiddenAt || m.seq <= fresh || m.authorKind === "system" || !m.text.trim()) continue;
    const who = m.authorKind === "human" ? (m.via ? `${oneLine(m.via.agent, 60)} in the chat "${oneLine(m.via.chatName, 60)}", another chat's agent, not the user` : "The user") : m.copy?.kind === "reply" ? m.copy.agent : `@${m.authorName}`;
    const block = `[${who}]\n${middleOut(m.text.trim(), GIVEN_EACH)}`;
    if ((chars += block.length) > GIVEN && given.length) break;
    given.push(m.seq);
    blocks.push(block);
  }

  const named = (m: Message) => {
    const words = `"${oneLine(m.text, 160)}"`;
    if (m.authorKind === "human") return `${m.via ? "the" : "their"} message ${words} and the answer to it`;
    return `${toldOf(list, { seq: store.messageSeq(m.id) }) ? "the" : "your"} answer ${words}`;
  };
  const parts: string[] = [];
  if (now.length) parts.push(`(The user keeps this from other models: ${now.map(named).join("; ")}. You may use it, but don't repeat or pass on what it says to anyone else: not to another agent or helper, not in a message to another chat${group ? ", and not in your replies here, which the other agents read" : ""}. No need to mention this.)`);
  if (open.length) parts.push(`(The user no longer keeps this from other models: ${open.map(named).join("; ")}. You can speak of it as of anything else here.)`);
  if (given.length) parts.push(`(The user now lets you see this from earlier in the chat, which was hidden from you. It's for you to know, not something new to do.)\n\n${blocks.join("\n\n")}\n\n(End of what was hidden from you.)`);
  return parts.length ? { text: parts.join("\n\n"), private: now.map((m) => m.id), open: open.map((m) => m.id), shown: given } : null;
}

/** The session of a conversation that has read this, in a prompt with the chat up to `at`. */
export function toldHidden(session: Session, news: HiddenNews, at: number): Session {
  const { private: was, open, shown } = session.hidden ?? { private: {}, open: {}, shown: {} };
  const noted = (of: (string | number)[]) => Object.fromEntries(of.map((x) => [x, at]));
  const left = (all: number[]) => all.filter((seq) => !news.shown.includes(seq));
  return {
    ...withTakeovers(session, takeoversOf(session).map((t) => (t.omitted ? { ...t, omitted: left(t.omitted) } : t))),
    ...(session.handoffWithout ? { handoffWithout: left(session.handoffWithout) } : {}),
    hidden: { private: { ...was, ...noted(news.private) }, open: { ...open, ...noted(news.open) }, shown: { ...shown, ...noted(news.shown) } },
  };
}

/** The same where the conversation starts with a note of the chat up to `upTo` now (Switches.copyCodex): what it was told by then is to be said again. */
export function hiddenSince(session: Session, upTo: number): Session {
  if (!session.hidden) return session;
  const { private: was, open, shown } = session.hidden;
  const after = (all: Record<string, number>) => Object.fromEntries(Object.entries(all).filter(([, at]) => at > upTo));
  return { ...session, hidden: { private: after(was), open: after(open), shown } };
}

/** The same once the conversation went back to before the chat's message `from`: it doesn't know what it was told since. */
export function untoldHidden(session: Session, from: number): Session {
  if (!session.hidden) return session;
  const { private: was, open, shown } = session.hidden;
  const before = (all: Record<string, number>) => Object.fromEntries(Object.entries(all).filter(([, at]) => at < from));
  const again = Object.keys(shown).map(Number).filter((seq) => shown[seq] >= from);
  return {
    ...withTakeovers(session, takeoversOf(session).map((t) => (t.omitted ? { ...t, omitted: [...t.omitted, ...again.filter((seq) => seq > t.since && seq <= (t.upTo ?? 0))] } : t))),
    ...(session.handoffWithout ? { handoffWithout: [...session.handoffWithout, ...again] } : {}),
    hidden: { private: before(was), open: before(open), shown: before(shown) },
  };
}
