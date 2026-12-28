import type { Approval } from "@crosstalk/shared";

/** What can be read in full in a notification, on a locked phone too. */
const MAX_CHARS = 150;
const MAX_LINES = 3;
/** A longer request is cut here: its chat has all of it. */
const CUT_AT = 400;

const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** "Codex needs your OK: npm test", or "Codex finished." when there's nothing more to say. */
export function said(lead: string, text: string): string {
  const t = flat(text);
  return t ? `${lead}: ${t}` : `${lead}.`;
}

/**
 * A request for your OK in a notification's words. `whole`: they say all its card says, so it can be answered right
 * there. Otherwise (a long command, a change to a file, what a tool is given) it's read, and answered, in its chat.
 */
export function requestNote(lead: string, a: Pick<Approval, "kind" | "title" | "detail">, folder?: string): { body: string; whole: boolean } {
  let what = a.title.trim();
  let rest = a.detail.trim();
  if (a.kind === "command") {
    // The card has the command as it was written, its lines too, below the agent's own words about it and the folder.
    const lines = rest.split("\n");
    const at = lines.findIndex((_, i) => flat(lines.slice(i).join("\n")) === flat(what));
    if (at >= 0) {
      what = lines.slice(at).join("\n");
      rest = lines.slice(0, at).filter((l) => !l.startsWith("# ") && l !== `in ${folder}`).join("\n");
    }
  }
  const all = [`${lead}: ${what}`, rest].filter((s) => s.trim()).join("\n").trim();
  const whole = !!what && all.length <= MAX_CHARS && all.split("\n").length <= MAX_LINES && !a.title.trim().endsWith("…") && !UNSEEN.test(all.replace(/[\n\t]/g, ""));
  if (whole) return { body: all, whole };
  const short = said(lead, a.title);
  return { body: short.length > CUT_AT ? `${short.slice(0, CUT_AT - 1).trimEnd()}…` : short, whole };
}

/** Characters that aren't seen, or turn around what's written after them: words with those can't be trusted at a glance. */
export const UNSEEN = /[\p{C}\u2028\u2029]/u;
