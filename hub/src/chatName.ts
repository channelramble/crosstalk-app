// What a chat is called to agents: its name, unless that gives away a message the person hid from other models. A new
// chat is named after its first message, and one opened from an agent's own app by that app, from how it starts.

import type { Member, Room } from "@crosstalk/shared";
import type { Store } from "./db";

const NAMELESS = "a chat";

/** `name`, or "a chat" when it quotes one of the hidden messages. */
export function shownName(name: string, hidden: string[]): string {
  const plain = oneSpaced(name.replace(/( \(copy\))+$/, "")).replace(/…$/, "").trim();
  return plain && hidden.some((t) => oneSpaced(t).startsWith(plain)) ? NAMELESS : name;
}

/** A chat's name, as an agent may know it. */
export function chatNameFor(store: Store, room: Pick<Room, "id" | "name">): string {
  const hidden = store.hiddenMessages(room.id).filter((m) => m.authorKind === "human");
  if (!hidden.length) return room.name;
  const opened = (store.getChat(room.id)?.origin ?? "web") !== "web" || store.listMembers(room.id).some((m) => openedBefore(store, m));
  if (opened && store.firstPromptHidden(room.id)) return NAMELESS;
  return shownName(room.name, hidden.map((m) => m.text));
}

/** The chat began in the own app of an agent that has since left it. */
const openedBefore = (store: Store, m: Member) => store.parkedSessions(m.id).some((p) => (p.settings.origin ?? "web") !== "web");

const oneSpaced = (s: string) => s.replace(/\s+/g, " ").trim();
