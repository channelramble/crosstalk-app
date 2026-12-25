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
 * What hiding a message did: that its answers went with it, and who knows it anyway. What a model has read, it can't
 * unread; and a file stays where it is, for anyone in that folder to open.
 */
export function hiddenWords(m: Pick<Message, "authorKind" | "text">, done: HideResult, hidden: boolean): { level: "info" | "warn"; text: string } {
  const human = m.authorKind === "human";
  const answers = done.messages.length - 1;
  const what = human ? answers === 1 ? "Message and reply" : answers > 1 ? `Message and ${answers} replies` : "Message" : "Reply";
  if (!hidden) return { level: "info", text: `${what} visible to other models again.` };
  const knows = done.knows.length ? ` ${listed(done.knows)} already received it.` : "";
  const files = hasFiles(m.text) ? " Files in the shared folder are still accessible." : "";
  return { level: knows || files ? "warn" : "info", text: `${what} hidden from future handoffs.${knows}${files}` };
}
