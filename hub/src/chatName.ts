// What a chat is called to agents: its name, unless that gives away a message the person hid from other models. A new
// chat is named after its first message, and one opened from an agent's own app by that app, from how it starts.

import type { Member, Message, Room } from "@crosstalk/shared";
import type { Store } from "./db";
import { cutText } from "./util/text";

const NAMELESS = "a chat";

/** What a new chat is called: how its first message starts (without the hub's note about its files). */
export const nameFrom = (text: string) => cutText(oneSpaced(text.split("\n\nAttachments (open these")[0]), 60);

/** `name`, or "a chat" when it quotes one of the hidden messages. */
export function shownName(name: string, hidden: string[]): string {
  return hidden.some((t) => quotes(name, t)) ? NAMELESS : name;
}

/** Whether a chat's name is how this message starts. */
function quotes(name: string, text: string): boolean {
  const plain = oneSpaced(original(name)).replace(/…$/, "").trim();
  return !!plain && oneSpaced(text).startsWith(plain);
}

/** A copy's name without what makes it one. */
const original = (name: string) => name.replace(/( \(copy\))+$/, "");

/** A chat's name, as an agent may know it. */
export function chatNameFor(store: Store, room: Pick<Room, "id" | "name">): string {
  const hidden = store.hiddenMessages(room.id).filter((m) => m.authorKind === "human");
  if (!hidden.length) return room.name;
  if (opened(store, room) && store.firstPromptHidden(room.id)) return NAMELESS;
  return shownName(room.name, hidden.map((m) => m.text));
}

/**
 * Whether the chat got its name from this message, so that the name changes with it: once the message says something else
 * or is taken back, nothing would tell any more that its old words in the name are the ones the person hid. A name the
 * person cut shorter is theirs, unless it quotes a hidden message.
 */
export function namedAfter(store: Store, room: Pick<Room, "id" | "name">, m: Message): boolean {
  const said = store.messagesAfter(room.id, 0, Number.MAX_SAFE_INTEGER).filter((x) => x.authorKind === "human");
  const first = said.find((x) => (x.hiddenAt ? quotes(room.name, x.text) : nameFrom(x.text) === original(room.name))) ?? (opened(store, room) && said[0]?.hiddenAt ? said[0] : null);
  return first?.id === m.id;
}

/** The chat began in an agent's own app, which named it. */
const opened = (store: Store, room: Pick<Room, "id">) => (store.getChat(room.id)?.origin ?? "web") !== "web" || store.listMembers(room.id).some((m) => openedBefore(store, m));

/** The chat began in the own app of an agent that has since left it. */
const openedBefore = (store: Store, m: Member) => store.parkedSessions(m.id).some((p) => (p.settings.origin ?? "web") !== "web");

const oneSpaced = (s: string) => s.replace(/\s+/g, " ").trim();
