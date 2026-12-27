// Ask others: the requests the sheet, the cards and the message box make, and how their answers reach the app's state.

import { create } from "zustand";
import type { Ask, AskChoice, AskMemo, AskTarget } from "@crosstalk/shared";
import { api } from "./api";
import { askProblem, keepSilentMachines, readTargets, upsertAsks } from "./asks";
import { draftId } from "./drafts";
import { hubStore, pairedHub, useStore } from "./store";

/** Capture the originating store before the request. Another machine may have a copy of this room with the same ID. */
function askRoom(key: string, roomId: string) {
  const machine = pairedHub(key);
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

// ---- who can be asked --------------------------------------------------------------------------------------------

/** The list of who can be asked is read again when an @ is typed and it's older than this (after a failure, after RETRY_MS). */
const FRESH_MS = 30_000;
const RETRY_MS = 10_000;
/** Send waits this long for the list of who can be asked before it says it couldn't check. */
const CHECK_MS = 8_000;

/** Who can be asked from a chat, as its machine last said. */
export interface AskList {
  /** Null until it has come once. */
  choices: AskChoice[] | null;
  /** Why the last look had no list, in plain words. */
  failure: string | null;
  /** A look is under way. */
  busy: boolean;
  /** When it was last looked up (0: look again). */
  at: number;
}

const NOT_ASKED: AskList = { choices: null, failure: null, busy: false, at: 0 };

/** Every chat's (by draftId), kept while its message box is off the screen: a box opened again, and a message being sent, know it at once. */
const useAskLists = create<Record<string, AskList>>(() => ({}));
const patchList = (id: string, patch: Partial<AskList>) => useAskLists.setState((s) => ({ [id]: { ...(s[id] ?? NOT_ASKED), ...patch } }));
const looks = new Map<string, Promise<AskChoice[] | null>>();

export const useAskList = (id: string): AskList => useAskLists((s) => s[id] ?? NOT_ASKED);

/** One request at a time, shared by whoever asks meanwhile: the list, or null when it can't be had (`failure` says why). */
export function fetchAskList(id: string): Promise<AskChoice[] | null> {
  let look = looks.get(id);
  if (!look) {
    const [machine, roomId] = JSON.parse(id) as [string, string];
    patchList(id, { busy: true });
    // machines=1: the rows of the person's other machines too (a hub from before 0.5 sends its own, as a plain list).
    look = api<unknown>("GET", `/api/asks/targets?room=${encodeURIComponent(roomId)}&machines=1`, undefined, hubStore(machine)?.getState().conn)
      .then((data) => {
        const found = readTargets(data);
        // A machine that doesn't answer this time keeps its rows from before, greyed: a draft that names one stays blocked,
        // and isn't sent to the chat's own agent as if the name were text.
        const choices = keepSilentMachines(useAskLists.getState()[id]?.choices ?? null, found.choices, found.machines);
        patchList(id, { choices, failure: null, busy: false, at: Date.now() });
        return choices;
      })
      .catch((e) => {
        // An older hub has no list: not asked again on every key, only after a while.
        patchList(id, { failure: askProblem(e).text, busy: false, at: Date.now() - FRESH_MS + RETRY_MS });
        return null;
      })
      .finally(() => looks.delete(id));
    looks.set(id, look);
  }
  return look;
}

/** The same, unless it was looked up a moment ago. */
export function loadAskList(id: string) {
  if (Date.now() - (useAskLists.getState()[id]?.at ?? 0) >= FRESH_MS) void fetchAskList(id);
}

/** The sheet asked with the models picked in it: the hub keeps those picks, so the chat's list isn't fresh any more. */
export const askPicksChanged = (roomId: string) => patchList(draftId(useStore.getState().active, roomId), { at: 0 });

/** Waits for the list (the one on its way, or a new look), at most CHECK_MS; null with a reason (`failure`), which an answer that comes later still takes away. */
export async function checkAskList(id: string): Promise<AskChoice[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), CHECK_MS);
  });
  const list = await Promise.race([fetchAskList(id), slow]);
  clearTimeout(timer);
  if (!list && !useAskLists.getState()[id]?.failure) patchList(id, { failure: "The machine is taking too long to answer." });
  return list;
}
