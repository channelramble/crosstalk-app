// Ask others: the requests the sheet, the cards and the message box make, and how their answers reach the app's state.

import type { Ask, AskMemo, AskTarget } from "@crosstalk/shared";
import { api } from "./api";
import { upsertAsks } from "./asks";
import { hubStore, useStore } from "./store";

/** Capture the originating store before the request. Another machine may have a copy of this room with the same ID. */
function askRoom(key: string, roomId: string) {
  const machine = hubStore(key);
  if (!machine) throw new Error("This machine is no longer connected. Add it again in Settings.");
  return {
    conn: machine.getState().conn,
    patch(change: (list: Ask[]) => Ask[]) {
      if (hubStore(key) !== machine) return;
      machine.setState((s) => ({ asks: { ...s.asks, [roomId]: change(s.asks[roomId] ?? []) } }));
    },
  };
}

/**
 * POST /api/asks: asks each target about a message. The new cards are in the chat at once (the live events may be late).
 * `remember` (the sheet's): the model picks for the hub to keep for next time, once it took the question.
 */
export async function postAsks(input: { roomId: string; messageId: string; targets: AskTarget[]; note?: string | null; remember?: AskMemo[] }, key = useStore.getState().active): Promise<Ask[]> {
  const room = askRoom(key, input.roomId);
  const asks = await api<Ask[]>("POST", "/api/asks", { ...input, note: input.note || undefined }, room.conn);
  room.patch((list) => upsertAsks(list, asks));
  return asks;
}

/** Stop one card, keeping the answer in the same chat. */
export async function stopAsk(ask: Pick<Ask, "id" | "roomId">, key: string) {
  const room = askRoom(key, ask.roomId);
  const stopped = await api<Ask>("POST", `/api/asks/${encodeURIComponent(ask.id)}/stop`, undefined, room.conn);
  room.patch((list) => upsertAsks(list, [stopped]));
}

/** DELETE /api/asks/:id: the card is gone, here and (by the hub's event) on every device. */
export async function removeAsk(ask: Pick<Ask, "id" | "roomId">, key: string) {
  const room = askRoom(key, ask.roomId);
  await api("DELETE", `/api/asks/${encodeURIComponent(ask.id)}`, undefined, room.conn);
  room.patch((list) => list.filter((a) => a.id !== ask.id));
}
