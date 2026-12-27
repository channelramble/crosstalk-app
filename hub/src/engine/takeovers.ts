// What a member's conversation knows of the parts of its chat that others answered. When a chat is switched to another
// agent or account (switchAgent.ts), the one that goes on has a conversation of its own: empty, or from when it answered
// here before. A note (takeoverNote.ts) tells it the rest, once, with its next turn, and is noted here, in its session
// (`takeovers`), so taking a message back later still works: from that part, it goes back to before the note.

import type { Provider, Unfinished } from "@crosstalk/shared";

/** Something an agent is to be told with its next turn, or the one that takes its place: a helper's report, say. */
export interface News {
  text: string;
  /** A helper's report: what it's called where the person sees it, folded under the reply that was told it. */
  title?: string;
  /**
   * The replies it came from (Turn.id): hidden from the agent that would be told, or taken back, they take it along. None:
   * it says nothing of what was talked about. Absent: that isn't known.
   */
  of?: string[];
  /** The reply that was told it (Turn.id): it's in that agent's conversation, and no reply has gone on from it yet. */
  read?: string;
}

/** As one that nobody has been told: for another conversation, or this one gone back to before it. */
export const unread = ({ read: _by, ...n }: News): News => n;

/** News as it was saved: older versions kept all of it as one text. */
export function newsOf(saved: unknown): News[] {
  if (typeof saved === "string") return saved ? [{ text: saved }] : [];
  return Array.isArray(saved) ? saved.filter((n): n is News => typeof n?.text === "string") : [];
}

/** One part of the chat a conversation didn't hold and was told of (or is still to be: no `with`). */
export interface Takeover {
  /** Who answered here until the switch, as people know it ("Claude Code", "Claude Code (Work)"), and on which account. */
  from: string;
  was?: { provider: Provider; account: string };
  /** The conversation itself holds the chat's messages up to this one (Message.seq); 0: none, it starts with the note. */
  since: number;
  /** The person had started the chat afresh after this message: the note goes back no further (the record does). */
  after?: number;
  /** About how many tokens the conversation held already as it was put away, when it's taken up again. */
  held?: number;
  /** The chat's newest message as it was switched: what's hidden (Message.hiddenAt) up to it was said to another agent. */
  at: number;
  /** The newest message there was as it was told. */
  upTo?: number;
  /** Messages left out when the prompt was built. A later hide can't take back a prompt already sent. */
  omitted?: number[];
  /** The person's messages that went in with the note: a rewind to one of them takes the note back too. */
  with?: string[];
  /** How the last agent left things as the chat was switched, and with which turn; absent: its last reply was finished. */
  cut?: Unfinished;
  turn?: string;
  /** The person asked to carry on with that at once: the turn that brings the note is that work. */
  goOn?: boolean;
  /** What was waiting for the last agent's next reply (a helper's report, say) and nobody had gone on from, until a reply here does. */
  left?: News[];
  /** What its process still had going, which ended with it, in words: "the command "npm test"". */
  lost?: News[];
  /** The model couldn't take the note in one go: how many times it has been halved since. */
  halved?: number;
}

/**
 * A conversation that goes on with another of the same agent's sign-ins (Claude Code's or Codex's), while its file is still
 * in the folder of the one that had it: in the member's session, as `moved`, until it's copied (Switches.bring), as the
 * next reply starts.
 */
export interface Moved {
  /** The folder it's in: Claude Code's projects, or Codex's own. */
  folder: string;
  /** Who answered in it, and the chat's newest message as it moved: for the note, if it can't be brought after all. */
  from: string;
  was: { provider: Provider; account: string };
  at: number;
}

export function movedFrom(session: Record<string, unknown>): Moved | null {
  const m = session.moved as Moved | undefined;
  return m && typeof m === "object" && typeof m.folder === "string" && typeof m.at === "number" ? m : null;
}

/**
 * The newest message of the chat a conversation has, where that isn't what counts as read: a limit stopped the reply that
 * took it in (Engine.startWait), or it was put away while it lacked an older one (Standing.newest).
 */
export const hadOf = (session: Record<string, unknown>): number => (typeof session.had === "number" ? session.had : 0);

/** The conversation's takeovers, oldest first. */
export function takeoversOf(session: Record<string, unknown>): Takeover[] {
  const list = session.takeovers;
  if (!Array.isArray(list)) return [];
  return list
    .filter((t): t is Takeover => !!t && typeof t === "object" && typeof (t as Takeover).since === "number" && typeof (t as Takeover).at === "number")
    .map((t) => ({ ...t, ...(t.left ? { left: newsOf(t.left) } : {}), ...(t.lost ? { lost: newsOf(t.lost) } : {}) }));
}

/** The part it's still to be told of, with its next turn, or null. */
export function pendingTakeover(session: Record<string, unknown>): Takeover | null {
  const last = takeoversOf(session).at(-1);
  return last && !last.with ? last : null;
}

/** `session` with these takeovers (none: without the key). */
export function withTakeovers(session: Record<string, unknown>, list: Takeover[]): Record<string, unknown> {
  const { takeovers: _was, ...rest } = session;
  return list.length ? { ...rest, takeovers: list } : rest;
}

/** The part that waited has been told, to the reply `turn`: the note went in with these messages, and covered the chat up to `upTo`. */
export function told(session: Record<string, unknown>, ids: string[], upTo: number, omitted: number[], turn: string): Record<string, unknown> {
  const list = takeoversOf(session);
  const last = list.at(-1);
  if (!last || last.with) return session;
  return withTakeovers(session, [...list.slice(0, -1), { ...last, with: ids, upTo, omitted, ...(last.left ? { left: last.left.map((n) => ({ ...n, read: turn })) } : {}) }]);
}

/** The news a note told this conversation and no reply has gone on from yet (News.read), and the session without them. */
export function readIn(session: Record<string, unknown>): { news: News[]; rest: Record<string, unknown> } {
  const list = takeoversOf(session);
  const last = list.at(-1);
  const news = last?.left?.filter((n) => n.read) ?? [];
  if (!news.length) return { news, rest: session };
  const { left: _told, ...t } = last!;
  return { news, rest: withTakeovers(session, [...list.slice(0, -1), t]) };
}

/**
 * Whether a conversation with these takeovers has a message of the chat: it was said there, or a note told of it before the
 * person hid it (a note leaves out what's hidden when it's written). `upTo`: how far the conversation goes itself.
 */
export function knows(list: Takeover[], upTo: number, m: { seq: number; hiddenAt?: number | null }): boolean {
  for (const t of list) {
    if (m.seq <= t.since) return true;
    if (!t.with) return false;
    if (m.seq <= (t.upTo ?? 0)) return !t.omitted?.includes(m.seq);
  }
  return m.seq <= upTo;
}

/** Whether it was a note that told a conversation of this message, which was said to another agent. */
export function toldOf(list: Takeover[], m: { seq: number; hiddenAt?: number | null }): boolean {
  return list.some((t) => !!t.with && m.seq > Math.max(t.since, t.after ?? 0) && m.seq <= Math.min(t.at, t.upTo ?? 0) && !t.omitted?.includes(m.seq));
}

/** To be told again, after a rewind took the note back. The turn that brought it is gone, so nothing carries on with it. */
const untold = ({ with: _ids, upTo: _seq, omitted: _omitted, goOn: _on, ...t }: Takeover): Takeover => (t.left ? { ...t, left: t.left.map(unread) } : t);

/** How a conversation goes back to just before one of the chat's messages. */
export type WayBack =
  /** It takes that message back itself: the driver rewinds to it. */
  | { how: "own" }
  /** It never had it (it's still to be told of that part): nothing to forget. */
  | { how: "none"; keep: Takeover[] }
  /** It was told of it: back to before the note, by a rewind to the message that went in with it. */
  | { how: "note"; to: string; keep: Takeover[] }
  /** It was told of it and has nothing from before the note (or no way back there): it starts again and is told again. */
  | { how: "restart"; keep: Takeover[] };

/**
 * How a conversation with these takeovers goes back to before the message `id` at `seq`. `keep` is what it has been told
 * of (or is to be) afterwards: a note that's taken back is told again, with what is left of the chat by then.
 */
export function wayBack(list: Takeover[], id: string, seq: number): WayBack {
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (seq <= t.since) return { how: "own" };
    if (!t.with) return { how: "none", keep: list.slice(0, i + 1) };
    // The message the note came with opens a conversation that starts with it: before that there's nothing to go back to.
    const opens = t.since === 0 && t.with.includes(id);
    if (!opens && (seq > (t.upTo ?? 0) || t.with.includes(id))) continue;
    if (!opens && t.since > 0 && t.with.length) return { how: "note", to: t.with[0], keep: [...list.slice(0, i), untold(t)] };
    return { how: "restart", keep: retold(list.slice(0, i + 1)) };
  }
  return { how: "own" };
}

/** What a conversation that starts again from nothing is to be told: everything, its own part too. */
export function retold(list: Takeover[]): Takeover[] {
  const last = list.at(-1);
  return last ? [{ ...(last.with ? untold(last) : last), since: 0 }] : [];
}

/** What stays when a member's conversation starts again by itself: what the person always allows there, and the model it was kept on. */
const KEPT = ["model", "modelRequested", "effort", "allowRules", "allowCommands", "allowFiles", "opencodeAllowed", "builtinAllowed"];
export const freshSession = (session: Record<string, unknown>, list: Takeover[]): Record<string, unknown> => withTakeovers(Object.fromEntries(Object.entries(session).filter(([k]) => KEPT.includes(k))), list);

/**
 * What a conversation has been told of after it took messages back itself (WayBack "own"): notes for later parts are gone
 * with those parts, and a note that went in with one of `gone` is to be told again.
 */
export function afterOwnRewind(list: Takeover[], gone: string[], seq: number): Takeover[] {
  const out: Takeover[] = [];
  for (const t of list) {
    if (t.since >= seq) break;
    if (t.with?.some((id) => gone.includes(id))) {
      out.push(untold(t));
      break;
    }
    out.push(t);
  }
  return out;
}
