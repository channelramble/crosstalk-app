import { fromApp, type ToPage } from "@crosstalk/shared/native";

/**
 * What was shared into the app, or a reply to a notification that couldn't be sent, waiting for its chat's message box
 * (the chat isn't open yet, a sheet is, a message is on its way). It's saved on this device until then: the app lets go
 * of its own copy once it's told so, and the page may be loaded again meanwhile.
 */
export type Draft = Extract<ToPage, { t: "compose" }>;
export interface Waiting {
  key: string;
  at: number;
  machine: string;
  value: Draft;
}

const KEY = "crosstalk.native.waiting.v1";
/** The keys of those that got into their chat, and when: the app may offer one again (below). */
const TAKEN = "crosstalk.native.taken.v1";
/** A share nobody came back for by the next day isn't put into a chat any more. */
const KEPT_MS = 24 * 3600_000;

/**
 * The same share has the same key, however often the app offers it: it does so again when the page was loaded again before
 * it could say that the draft is safe. Something else under the same id is another share.
 */
export function shareKey(machine: string, { id, room, text, attachments }: Draft): string {
  if (id === undefined) return crypto.randomUUID?.() ?? `${Date.now()}.${Math.random()}`;
  let a = 0x811c9dc5, b = 0x41c6ce57;
  for (const c of JSON.stringify([machine, room ?? null, text, attachments])) {
    const n = c.codePointAt(0)!;
    a = Math.imul(a ^ n, 0x01000193);
    b = Math.imul(b ^ n, 0x5f356495);
  }
  return `${id}.${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

export function savedDrafts(): Waiting[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((w) => typeof w?.key === "string" && typeof w.machine === "string" && w.at > Date.now() - KEPT_MS && fromApp(w.value)) : [];
  } catch {
    return [];
  }
}

function save(list: Waiting[]): boolean {
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list));
    else localStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}

/** Whether it's safe now: storage can be full, or off. */
export const keepDraft = (draft: Waiting): boolean => save([...savedDrafts().filter((w) => w.key !== draft.key), draft]);

/** Not for any chat any more (its machine is gone): false when it isn't there. */
export function dropDraft(key: string): boolean {
  const list = savedDrafts();
  const rest = list.filter((w) => w.key !== key);
  if (rest.length === list.length) return false;
  save(rest);
  return true;
}

/** Takes it out, for its chat's box: false when another of the app's windows did. */
export function takeDraft(key: string): boolean {
  if (!dropDraft(key)) return false;
  draftTaken(key);
  return true;
}

function taken(): [key: string, at: number][] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(TAKEN) ?? "[]");
    return Array.isArray(list) ? list.filter((t) => Array.isArray(t) && typeof t[0] === "string" && t[1] > Date.now() - KEPT_MS) : [];
  } catch {
    return [];
  }
}

export function draftTaken(key: string) {
  try { localStorage.setItem(TAKEN, JSON.stringify([...taken().filter((t) => t[0] !== key), [key, Date.now()]].slice(-50))); } catch { /* it could be offered again */ }
}

/** Whether it's in its chat already. */
export const wasTaken = (key: string): boolean => taken().some((t) => t[0] === key);
