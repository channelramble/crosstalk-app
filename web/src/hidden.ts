// "Hide from other models" (views/HideMessage.tsx): what's said once a message was hidden, or shown again.

import type { HideResult, Message } from "@crosstalk/shared";

/** "a", "a and b", "a, b and c". */
const listed = (items: readonly string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** Whether a message brings files or folders: they're links in its text, to the chat's own uploads. */
const hasFiles = (text: string) => /\/api\/rooms\/[\w-]+\/(uploads|folders)\//.test(text);

/** A chat's messages after some were hidden from its other models, or (`at` null) shown to them again. */
export function withHidden(messages: readonly Message[], ids: Iterable<string>, at: number | null): Message[] {
  const these = new Set(ids);
  return messages.map((m) => {
    if (!these.has(m.id) || (m.hiddenAt ?? null) === at) return m;
    const { hiddenAt: _was, hiddenFor: _whom, ...rest } = m;
    return at === null ? rest : { ...m, hiddenAt: at };
  });
}

/**
 * What hiding a message did: that its answers went with it, and who has it. What a model has read, it can't unread; and
 * a file stays where it is, for anyone in that folder to open.
 */
export function hiddenWords(m: Pick<Message, "id" | "authorKind" | "text">, done: HideResult, hidden: boolean): { level: "info" | "warn"; text: string } {
  const human = m.authorKind === "human";
  const answers = human ? done.messages.filter((x) => x.authorKind === "agent").length : 0;
  const withIt = !answers ? "" : answers === 1 ? ", with the answer to it" : `, with the ${answers} answers to it`;
  if (!hidden) return { level: "info", text: `Other models here can read it again${withIt}.` };
  // How many models here have it: none in a copy of a group chat, whose messages were for the original's.
  const kept = done.messages.find((x) => x.id === m.id)?.hiddenFor?.length ?? 1;
  const keeps = !kept ? "" : !human ? " Only the model that wrote it keeps it." : kept === 1 ? " Only the model it was sent to keeps it." : " Only the models it was sent to keep it.";
  const knows = done.knows.length ? ` ${listed(done.knows)} ${done.knows.length === 1 ? "has" : "have"} read it already, and can't unread it.` : "";
  const files = hasFiles(m.text) || done.messages.some((x) => hasFiles(x.text)) ? " The files stay in the chat's folder, where any agent here can open them." : "";
  return { level: knows || files ? "warn" : "info", text: `Hidden from other models${withIt}.${knows || keeps}${files}` };
}

/**
 * A hide or show request can return after the socket has already delivered that change and another one.
 * Apply its visibility only to rows untouched since the tap. Object identity catches hide → show as well.
 */
export function withHideResult(before: readonly Message[], messages: Message[], saved: readonly Message[]): Message[] {
  const initial = new Set(before);
  const updates = new Map(saved.map((m) => [m.id, m]));
  let changed = false;
  const next = messages.map((m) => {
    const update = updates.get(m.id);
    if (!update || !initial.has(m) || (m.hiddenAt ?? null) === (update.hiddenAt ?? null)) return m;
    changed = true;
    const { hiddenAt: _at, hiddenFor: _for, ...rest } = m;
    return update.hiddenAt ? { ...rest, hiddenAt: update.hiddenAt, ...(update.hiddenFor ? { hiddenFor: update.hiddenFor } : {}) } : rest;
  });
  return changed ? next : messages;
}
