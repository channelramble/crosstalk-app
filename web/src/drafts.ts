// A restored machine can have the same chat IDs as another. Keep both saved text and upload desks separate.
import { afterAsked } from "./asks";

export const draftId = (machine: string, room: string) => JSON.stringify([machine, room]);
const key = (id: string) => `crosstalk.draft.${id}`;

/** A machine that hasn't sent its chat list yet might also have a restored copy of this chat. */
export function canClaimDraft(machines: readonly { key: string; loadedAt: number | null; rooms: Record<string, unknown> }[], machine: string, room: string) {
  return machines.some((m) => m.key === machine && !!m.rooms[room]) &&
    machines.every((m) => m.key === machine || (m.loadedAt !== null && !m.rooms[room]));
}

/** Older drafts only name a chat. Claim one when the chat is unambiguous. */
export function readDraft(id: string, legacyRoom?: string): string {
  try {
    const draft = localStorage.getItem(key(id));
    if (draft !== null || !legacyRoom) return draft ?? "";
    const old = localStorage.getItem(key(legacyRoom));
    if (!old) return "";
    try {
      localStorage.setItem(key(id), old);
      localStorage.removeItem(key(legacyRoom));
    } catch {
      // Storage full. The original is still there.
    }
    return old;
  } catch {
    return "";
  }
}

export function writeDraft(id: string, value: string) {
  try {
    if (value) localStorage.setItem(key(id), value);
    else localStorage.removeItem(key(id));
  } catch {
    // Storage is optional.
  }
}

/** Only the original box can have an autocorrection in progress. A replacement box's edits are always its own. */
export function remainingDraft(now: string, sent: { text: string; ask?: boolean }, original = false): string {
  if (!sent.ask) return now.trim() === sent.text ? "" : now;
  if (original) return afterAsked(now, sent.text);
  return now.startsWith(sent.text) ? now.slice(sent.text.length).trimStart() : now;
}

/** Delivery can finish after opening, editing and closing a new box. Inspect its latest saved words, not a stale ref. */
export function deliveredDraft(id: string, sent: { text: string; ask?: boolean }, original?: string) {
  const saved = readDraft(id);
  const rest = remainingDraft(saved, sent, saved === original);
  if (rest !== saved) writeDraft(id, rest);
}
