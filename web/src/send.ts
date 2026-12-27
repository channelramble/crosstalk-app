// A message, from the tap on Send until its machine has it, whatever is on screen meanwhile: another chat, another machine, or this
// page closed and opened again. Its words leave the box at the tap and are kept on this device (drafts.ts Outgoing). If it can't go they
// come back above what was typed since, with its attachments, and a notice says so and names the chat.

import type { Message } from "@crosstalk/shared";
import { ApiError, noAnswer } from "./api";
import { checkAskList, postAsks } from "./askApi";
import { askProblem, insertQuote, isOwnAgent, mayName, mentionedChoices, ownAgent, planFor, type SendPlan } from "./asks";
import { keepOutgoing, outgoing, outgoingChats, readDraft, savedOutgoing, writeDraft, type Outgoing } from "./drafts";
import { uuid } from "./folders";
import { deskFor, dropEmptyDesk, keepWaitingCount } from "./jobs";
import { SEND_FRESH_MS, sentHere } from "./sent";
import { hubStore, pairedHub, useMachines, useStore, type Machine } from "./store";

const CLOSING_MS = 500;

/** Why a message didn't go, when it wasn't its machine that said so. */
class NotSent extends Error {
  /** `blocked`: sendPlan won't send it, and the box says why itself. `unsure`: its machine may have it all the same. */
  constructor(why: string, readonly kind?: "blocked" | "unsure") {
    super(why);
  }
}

/** Where a message is now: in words for its chat's box, and what's kept of it for a page opened again. */
type Note = (status: string, now: Partial<Outgoing>) => void;

const placeOf = (id: string) => JSON.parse(id) as [machine: string, roomId: string];
const roomOf = (id: string) => {
  const [key, roomId] = placeOf(id);
  return hubStore(key)?.getState().rooms[roomId];
};

/** Sends what a chat's message box (`id`: its draftId) held, as `plan` says. Whether it went. */
export function deliver(id: string, text: string, plan: SendPlan): Promise<boolean> {
  const attachments = deskFor(id).names;
  // Words that came back and are sent again as they were keep their id: the machine may have had them after all.
  const was = outgoing(id);
  const again = was?.step === "back" && was.text.trim() === text.trim() && `${was.attachments}` === `${attachments}`;
  const out: Outgoing = { id: again ? was.id : uuid(), text, at: Date.now(), chat: roomOf(id)?.name ?? "", step: "send", attachments };
  const went = carry(id, out, (note) => go(id, out, plan, note));
  void alone(id, () => went);
  return went;
}

/** When the page starts: what an earlier page was still sending goes on, or its words come back. */
export function resumeSends() {
  for (const id of outgoingChats())
    void alone(id, async () => {
      const out = savedOutgoing(id);
      if (out && out.step !== "back") await carry(id, out, (note) => goOn(id, out, note));
    });
}

/** Only one tab at a time is at a chat's message: one opened meanwhile waits until it's sent, or the other is closed. (Browsers have this lock only on https and on the machine itself.) */
const alone = (id: string, work: () => Promise<unknown>) => (navigator.locks ? navigator.locks.request(`crosstalk.sending.${id}`, work) : work());

async function goOn(id: string, out: Outgoing, note: Note) {
  const [key, roomId] = placeOf(id);
  const machine = await answered(key);
  // It was on its way to the machine already, or to those it asks.
  const unsure = out.step === "ask" || (out.step === "send" && !!out.attachments);
  if (machine && unsure && sentHere((await loadedChat(key, roomId))?.messages, out.id)) return;
  if (machine && out.attachments && Date.now() - out.at < SEND_FRESH_MS) {
    if (out.step === "check") return go(id, out, { kind: "wait" }, note);
    if (out.step === "send" && machine.hub?.sendIds) return go(id, out, { kind: "chat" }, note);
  }
  throw unsure ? new NotSent("Crosstalk was closed before the machine answered. Look in the chat before you send it again", "unsure") : new NotSent("Crosstalk was closed before it could go");
}

/** A machine, once it has answered this page; null when it's out of reach or not paired any more. */
function answered(key: string): Promise<Machine | null> {
  return new Promise((done) => {
    const look = () => {
      const machine = useMachines.getState().list.find((m) => m.key === key);
      if (machine && machine.loadedAt === null && machine.downSince === null) return;
      stop();
      done(machine?.loadedAt ? machine : null);
    };
    const stop = useMachines.subscribe(look);
    look();
  });
}

/** What's loaded of a chat, once its messages are (or can't be had). */
async function loadedChat(key: string, roomId: string) {
  const hub = pairedHub(key);
  const chat = () => hub.getState().roomData[roomId];
  if (!chat()?.loaded) await hub.getState().loadHistory(roomId);
  // Its screen may have been loading them already.
  while (chat()?.loading) await new Promise<void>((changed) => {
    const stop = hub.subscribe(() => (stop(), changed()));
  });
  return chat();
}

/** From the tap to the machine. */
async function go(id: string, out: Outgoing, plan: SendPlan, note: Note) {
  const [key, roomId] = placeOf(id);
  if (plan.kind === "wait") {
    note("Checking who you can ask…", { step: "check" });
    plan = await decide(id, out);
  }
  if (plan.kind === "blocked") throw new NotSent(plan.reason, "blocked");
  if (plan.kind === "ask") {
    note("Asking…", { step: "ask" });
    await postAsks({ roomId, messageId: plan.messageId, targets: plan.targets, note: plan.note }, key);
    return;
  }
  let { attachments } = out;
  if (!attachments) {
    note("Finishing uploads…", { step: "send" });
    attachments = await deskFor(id).uploaded();
  }
  note("Sending…", { step: "send", attachments });
  await pairedHub(key).getState().postMessage(roomId, { id: out.id, text: out.text.trim(), ...(attachments.length ? { attachments } : {}) });
}

/** What to do with words that may name someone, once the machine has said who can be asked. */
async function decide(id: string, { text, attachments }: Outgoing): Promise<SendPlan> {
  const [key, roomId] = placeOf(id);
  const list = await checkAskList(id);
  const chat = await loadedChat(key, roomId);
  const { rooms, members, accounts } = pairedHub(key).getState();
  if (!rooms[roomId]) return { kind: "chat" };
  const own = Object.values(members).find((m) => m.roomId === roomId);
  const chips = mentionedChoices(text, (list ?? []).filter((c) => !isOwnAgent(c.target, own && ownAgent(own))));
  const { files, folders } = deskFor(id);
  return planFor({ text, chips, typed: mayName(text, accounts), choices: list ? "ready" : "failed", attachments: attachments?.length ?? files.length + folders.length }, rooms[roomId], chat);
}

/** One message at a time per chat: its box says where it is, and gets its words back if it can't go. Whether it went; never throws. */
async function carry(id: string, out: Outgoing, work: (note: Note) => Promise<void>): Promise<boolean> {
  const desk = deskFor(id);
  if (desk.sending) return false;
  const note: Note = (status, now) => {
    out = { ...out, ...now };
    keepOutgoing(id, out);
    desk.sending = status;
    keepWaitingCount();
    desk.box?.draw(true);
  };
  note("Sending…", {});
  try {
    await work(note);
    keepOutgoing(id, null);
    desk.sent(out.attachments ?? []);
    return true;
  } catch (e) {
    // Unless its machine said so, it may be this page closing, which fails all it was asking for and is gone a moment later: then
    // what's kept of the message is for the page opened next.
    if (!(e instanceof ApiError) || noAnswer(e)) await new Promise((still) => setTimeout(still, CLOSING_MS));
    giveBack(id, out, e);
    return false;
  } finally {
    desk.sending = null;
    desk.box?.draw(true);
    if (!desk.box) dropEmptyDesk(id);
    useStore.setState({ pendingAttachments: keepWaitingCount() });
  }
}

/** It didn't go: its words are the chat's draft again, above what was typed since, and a notice says why. */
function giveBack(id: string, out: Outgoing, e: unknown) {
  keepOutgoing(id, { ...out, step: "back" });
  const { box, files, folders } = deskFor(id);
  const now = box ? box.text() : readDraft(id);
  const newer = !!now.trim() && now.trim() !== out.text.trim();
  const text = newer ? insertQuote(out.text, now) : out.text;
  writeDraft(id, text);
  box?.write(text);
  const kind = e instanceof NotSent ? e.kind : undefined;
  if (box && kind === "blocked") return;
  if (box && out.step === "ask" && !kind) return box.refused(askProblem(e));
  const why = (out.step === "ask" ? askProblem(e).text : e instanceof Error ? e.message : String(e)).replace(/[.\s]+$/, "");
  const here = files.length + folders.length > 0;
  const back = [out.text.trim() && "words", here && "attachments"].filter(Boolean).join(" and ");
  const where = box ? `are back in the message box${newer ? ", above what you typed since" : ""}` : "are waiting in that chat's message box";
  // A page opened again hasn't got the files any more.
  const lost = !here && (!out.attachments || out.attachments.length > 0);
  const [key, roomId] = placeOf(id);
  const room = roomOf(id);
  useStore.getState().toast(
    "error",
    `Your message in “${room?.name ?? out.chat}” ${kind === "unsure" ? "may not have been" : "wasn't"} sent. ${why}.${back && ` Its ${back} ${where}.`}${lost ? " Its attachments have to be added again." : ""}`,
    !box && room ? { action: { label: "Open", run: () => useStore.getState().openRoom(roomId, key) } } : {},
  );
}

/** Words that came back because no answer did leave the box again once the chat shows that its machine took them. */
export function sentAfterAll(id: string, messages: readonly Message[] | undefined) {
  const out = outgoing(id);
  if (out?.step !== "back" || !sentHere(messages, out.id)) return;
  keepOutgoing(id, null);
  const desk = deskFor(id);
  desk.sent(out.attachments ?? []);
  const now = desk.box?.text() ?? readDraft(id);
  const above = insertQuote(out.text, "");
  const rest = now.trim() === out.text.trim() ? "" : above && now.startsWith(above) ? now.slice(above.length) : now;
  if (rest !== now) {
    writeDraft(id, rest);
    desk.box?.write(rest);
  }
  desk.box?.draw(true);
}
