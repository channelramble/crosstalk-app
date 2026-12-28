// Something a person says in a chat, from any of their devices: the app (POST /api/rooms/:id/messages) or an Apple Watch.
import { MESSAGE_MAX, messageTooLongWords, type Device, type Message } from "@crosstalk/shared";
import type { App } from "./app";
import { nameFrom } from "./chatName";
import { NEW_CHAT } from "./chats";
import { HttpError } from "./engine/engine";
import { attachmentText } from "./uploads";

export function sayInChat(app: App, roomId: string, device: Device, b: { id?: unknown; text?: unknown; attachments?: unknown }): Message {
  const room = app.store.getRoom(roomId);
  if (!room) throw new HttpError(404, "That chat isn't here any more.");
  // Sent again because the first answer got lost on its way: the message is here already.
  const sendId = typeof b.id === "string" && /^[\w-]{8,64}$/.test(b.id) ? b.id : undefined;
  const here = sendId ? app.store.messageSentAs(room.id, sendId) : null;
  if (here) return here;
  const own = String(b.text ?? "");
  const text = (own.trim() + attachmentText(room, b.attachments)).trim();
  if (!text) throw new HttpError(400, "empty message");
  if (text.length > MESSAGE_MAX) throw new HttpError(413, messageTooLongWords(text.length));
  // A new chat takes its name from its first message.
  if (room.chat && room.name === NEW_CHAT && own.trim()) app.updateRoom(room.id, { name: nameFrom(own) });
  app.auth.spoke(device.id);
  return app.engine.postHumanMessage(room.id, text, device.name, own, { sendId });
}
