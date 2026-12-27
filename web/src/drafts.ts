// A restored machine can have the same chat IDs as another. Keep both saved text and upload desks separate.

export const draftId = (machine: string, room: string) => JSON.stringify([machine, room]);
const key = (id: string) => `crosstalk.draft.${id}`;

/** A chat's older draft is this machine's, unless another machine that has answered has the same chat (a restored copy, say). */
export function canClaimDraft(machines: readonly { key: string; rooms: Record<string, unknown> }[], machine: string, room: string) {
  return machines.some((m) => m.key === machine && !!m.rooms[room]) && machines.every((m) => m.key === machine || !m.rooms[room]);
}

/** Whether it could be saved: storage can be full, or off. */
function save(k: string, v: string): boolean {
  try {
    localStorage.setItem(k, v);
    return true;
  } catch {
    return false;
  }
}

/** Older drafts that couldn't be moved (the storage is full, and the new name is longer), by the chat they're for: they go once that chat's draft is written or gone. */
const unmoved = new Map<string, string>();

/** Older drafts only name a chat. Claim one when the chat is unambiguous. */
export function readDraft(id: string, legacyRoom?: string): string {
  try {
    const draft = localStorage.getItem(key(id));
    const from = legacyRoom ?? unmoved.get(id);
    if (draft !== null || !from) return draft ?? "";
    const old = localStorage.getItem(key(from));
    if (!old) return "";
    localStorage.removeItem(key(from));
    if (!save(key(id), old)) {
      unmoved.set(id, from);
      save(key(from), old);
    }
    return old;
  } catch {
    return "";
  }
}

export function writeDraft(id: string, value: string) {
  try {
    if (!value) localStorage.removeItem(key(id));
    else if (!save(key(id), value)) return;
    const old = unmoved.get(id);
    if (old) localStorage.removeItem(key(old));
    unmoved.delete(id);
  } catch {
    // Storage is optional.
  }
}

/**
 * A message on its way (send.ts). Its words left the box at the tap, and are kept here, apart from the draft typed since, until its
 * machine has it: a page closed meanwhile goes on with it, or gives the words back.
 */
export interface Outgoing {
  /** The send's own id (Message.sendId). Words that came back keep theirs, so a machine that has them after all doesn't get them twice. */
  id: string;
  /** As they were typed. */
  text: string;
  /** When Send was tapped. */
  at: number;
  /** The chat's name, for a notice before the machine has answered. */
  chat: string;
  /** Where it is: who it names being looked up, others being asked, the message being sent; "back": it didn't go, and its words are in the box again. */
  step: "check" | "ask" | "send" | "back";
  /** Its attachments, as the machine names them; null while some are still going up (nothing was sent then). */
  attachments: string[] | null;
}

const SENDING = "crosstalk.sending.";
const sends = new Map<string, Outgoing>();

export const outgoing = (id: string): Outgoing | undefined => sends.get(id);

export function keepOutgoing(id: string, out: Outgoing | null) {
  if (out) sends.set(id, out);
  else sends.delete(id);
  try {
    if (out) save(SENDING + id, JSON.stringify(out));
    else localStorage.removeItem(SENDING + id);
  } catch {
    // Storage is optional.
  }
}

/** The chats one is saved for: by this page, an earlier one or another tab. */
export function outgoingChats(): string[] {
  try {
    return Object.keys(localStorage).flatMap((k) => (k.startsWith(SENDING) ? [k.slice(SENDING.length)] : []));
  } catch {
    // Storage is optional.
    return [];
  }
}

/** A chat's, as it's saved now. */
export function savedOutgoing(id: string): Outgoing | undefined {
  try {
    const saved = localStorage.getItem(SENDING + id);
    if (saved) sends.set(id, JSON.parse(saved) as Outgoing);
    else sends.delete(id);
  } catch {
    // Storage is optional.
  }
  return sends.get(id);
}
