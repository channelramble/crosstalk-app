// "Hide from other models" (POST /api/messages/:id/hide): the person keeps a message, or an answer, from every model but
// the one it was said to (or that wrote it). It stays in the chat, for them. A model that hasn't read it never gets it:
// not when the chat is switched to it (switchAgent.ts), not in a group chat, a copy of the chat or Ask others, nor
// through another chat's agent. What a model has read it can't unread, so hiding says who has it already, and the agent it
// was said to is told to keep it to itself (engine/hidden.ts).
//
// One of the person's messages goes with what was answered to it: an answer gives away what was asked. An answer goes
// alone, but for what quotes it. All that was hidden with one tap shares its time (Message.hiddenAt), so showing the
// message again shows the same.

import { lstatSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { memberAccount, type HideResult, type Message, type Room } from "@crosstalk/shared";
import type { App } from "./app";
import { HttpError } from "./engine/engine";
import { knows, takeoversOf, toldOf } from "./engine/takeovers";
import { agentName } from "./switchAgent";
import { refreshHandoffs } from "./duplicate";
import { logger } from "./util/log";

const log = logger("hide");

type Seen = Message & { seq: number };

/** In a group, use who actually answered at the time. The lead may have changed or left the chat. */
function originalTargets(app: App, m: Pick<Message, "roomId" | "mentions" | "id" | "turnId">) {
  if (app.store.getRoom(m.roomId)?.chat?.group) {
    if (m.mentions.length) return m.mentions;
    // An answer to what an agent asked on a card.
    const asked = m.turnId ? app.store.getTurn(m.turnId) : null;
    if (asked) return [asked.memberId];
    const ids = app.store.turnsFor(m.id).filter((t) => !t.origin || t.origin === "human").map((t) => t.memberId);
    if (ids.length) return [...new Set(ids)];
  }
  return app.engine.saidTo(m);
}

/**
 * What was answered to one of the person's messages: for each agent it was said to, its replies after it, up to the
 * person's next message for that agent (messages sent one after another are answered together), with the later parts of
 * those same replies; and in a group chat what other agents wrote in the same round (a review, a hand-off). And what came
 * of those: replies that take their work up again (Turn.continues), the person's answers to what they asked on a card,
 * and Crosstalk's lines about them.
 */
function answersTo(app: App, m: Seen, copiedEnd: number) {
  const { store } = app;
  const after = store.afterForHide(m.roomId, m.seq);
  type Row = (typeof after)[number];
  const out = new Map<string, Row>();
  const solo = !store.getRoom(m.roomId)?.chat?.group;
  // A group copy brings neither turns nor addressees. Its answers can be from a non-lead, a whole review
  // round or an agent that left. Follow the copied replies up to the next question, never into a live turn.
  if (m.seq <= copiedEnd) {
    for (const x of after) {
      if (x.turnId || (x.authorKind === "human" && out.size)) break;
      if (x.authorKind === "agent") out.set(x.id, x);
    }
    return [...out.values()];
  }
  const turns = new Set<string>();
  const rounds = new Set<string>();
  const take = (x: Row) => {
    out.set(x.id, x);
    if (x.authorKind !== "agent") return;
    if (x.turnId) turns.add(x.turnId);
    if (x.chainId) rounds.add(x.chainId);
  };
  const answers = (seq: number, to: string[]) => {
    // An answer copied from another agent has no member id. It still answers the prompt in the copy.
    for (const id of to) {
      let answered = false;
      for (const x of after) {
        if (x.seq <= seq) continue;
        if (x.authorKind === "human") {
          if (answered && (solo || originalTargets(app, x).includes(id))) break;
        } else if (x.authorKind === "agent" && (solo || x.memberId === id)) {
          // Once it's answered, a reply that takes up other work again isn't part of the answer.
          if (answered && x.continues.length && !x.continues.some((t) => turns.has(t))) continue;
          answered = true;
          take(x);
        }
      }
    }
  };
  answers(m.seq, m.hiddenFor?.length ? m.hiddenFor : originalTargets(app, m));
  // What goes on from a reply comes after it, so one look in order follows it all.
  for (const x of after) {
    if (!x.turnId || out.has(x.id)) continue;
    if (!turns.has(x.turnId) && !x.continues.some((t) => turns.has(t)) && !(x.authorKind === "agent" && rounds.has(x.chainId ?? ""))) continue;
    take(x);
    if (x.authorKind === "human") answers(x.seq, originalTargets(app, x));
  }
  return [...out.values()];
}

/** Whether something quotes a reply: a line of Crosstalk's about its work, or the person's answer to what it asked on a card. */
const quotes = (x: Pick<Message, "turnId" | "authorKind">, reply: Message) => !!reply.turnId && x.turnId === reply.turnId && x.authorKind !== "agent";

/** Who has a message already though it wasn't said to them (nor by them), by the names the person knows them by. */
function whoKnows(app: App, room: Room, m: Seen): string[] {
  const { store, engine } = app;
  const names = new Set<string>();
  const members = store.listMembers(room.id);
  const its = m.hiddenFor ?? (m.authorKind === "human" ? originalTargets(app, m) : m.memberId ? [m.memberId] : []);
  for (const x of members) {
    const name = agentName(app, x.provider, memberAccount(x));
    const list = takeoversOf(store.getMemberSession(x.id));
    const seen = store.getLastSeen(x.id);
    const read = m.seq <= seen.seq && !seen.pending.includes(m.seq);
    // Told as the chat was switched to it; or, in a group chat, read there though it was another agent's.
    const arriving = m.seq <= (list.at(-1)?.at ?? 0) && engine.inFlightNote(x.id, m.seq);
    if (arriving || toldOf(list, m) || (room.chat?.group && !its.includes(x.id) && read && (!list.length || knows(list, seen.seq, m)))) names.add(room.chat?.group ? `@${x.handle} (${name})` : name);
    for (const p of store.parkedSessions(x.id)) if (toldOf(takeoversOf(p.session), m)) names.add(agentName(app, p.provider, p.account));
  }
  return [...names];
}

/** The file a long message was put in for an agent to read whole (Engine.fullTextFile): every agent in that folder could. */
function dropTextFile(room: Room, id: string) {
  try {
    let dir = realpathSync(room.cwd);
    for (const part of [".crosstalk", "messages"]) {
      dir = join(dir, part);
      const info = lstatSync(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) return;
    }
    rmSync(join(dir, `${id}.md`), { force: true });
  } catch {
    // there's none
  }
}

/** Hides a message or an answer from the chat's other models, or shows it to them again. */
export function hideMessage(app: App, messageId: string, body: unknown): HideResult {
  const { store } = app;
  const found = store.getMessage(messageId);
  const room = found ? store.getRoom(found.roomId) : null;
  if (!found || !room) throw new HttpError(404, "That message isn't in this chat any more.");
  const hidden = (body as { hidden?: unknown } | null)?.hidden;
  if (typeof hidden !== "boolean") throw new HttpError(400, "Say whether to hide it");
  if (!room.chat || found.authorKind === "system") throw new HttpError(400, "Only a message or an answer in a chat can be hidden");
  const m: Seen = { ...found, seq: store.messageSeq(found.id) };
  // The messages of a group chat's copy have no addressees here. (In a copy with one agent they're that agent's.)
  const copiedEnd = room.chat.group ? store.copiedThrough(room.id) : 0;
  const its = m.authorKind === "human" ? answersTo(app, m, copiedEnd) : store.afterForHide(room.id, 0).filter((x) => quotes(x, m));
  // What goes with another message that stays hidden too (two prompts can share one reply) stays linked to that one.
  const shared = new Map<number, string[]>();
  let ids: string[];
  let at: number | null = null;
  if (hidden) {
    // What was hidden by itself before stays so when this is shown again.
    ids = [m, ...its].filter((x) => !x.hiddenAt).map((x) => x.id);
    // One tap has one time, even if two actions occur within a millisecond.
    at = store.hiddenMessages(room.id).reduce((max, x) => Math.max(max, (x.hiddenAt ?? 0) + 1), Date.now());
  } else {
    ids = m.hiddenAt ? [m.id] : [];
    // Only what this tap hid is ours to show: all of it from its first message, else that message's own answers. (A copy
    // has no turns to follow.) A reply hidden separately stays hidden.
    const kept = store.hiddenMessages(room.id);
    const tap = kept.filter((x) => x.hiddenAt === m.hiddenAt);
    const same = tap[0]?.id === m.id ? tap.slice(1) : its.filter((x) => m.hiddenAt && x.hiddenAt === m.hiddenAt);
    const own = new Set(same.map((x) => x.id));
    const going = new Set(own);
    if (own.size) {
      for (const other of kept) {
        if (other.authorKind === "system" || other.id === m.id || going.has(other.id) || !other.hiddenAt) continue;
        const keep = (other.authorKind === "human" ? answersTo(app, other, copiedEnd) : same.filter((x) => quotes(x, other))).filter((x) => own.delete(x.id));
        if (keep.length) shared.set(other.hiddenAt, [...(shared.get(other.hiddenAt) ?? []), ...keep.map((x) => x.id)]);
        if (!own.size) break;
      }
      ids.push(...own);
    }
  }
  if (ids.length) {
    // A copied group's new members are not the original addressees. As for messages already hidden when
    // duplicated, none should get this on catching up, even if the lead or the member's handle matches.
    const copied = m.seq <= copiedEnd;
    const asked = new Map([m, ...its].filter((x) => x.authorKind === "human").map((x) => [x.id, x]));
    store.db.transaction(() => {
      store.hideMessages(ids, at, (id) => (copied ? [] : asked.has(id) ? originalTargets(app, asked.get(id)!) : null));
      // Only change the link. Keep the original audience, including the empty audience of a copy.
      for (const [time, replies] of shared) {
        for (const id of replies) store.db.query("UPDATE messages SET hidden_at = ?, updated_at = ? WHERE id = ?").run(time, Date.now(), id);
      }
    })();
    for (const [time, replies] of shared) app.bus.emit({ t: "messages.hidden", roomId: room.id, ids: replies, hiddenAt: time });
    refreshHandoffs(app, room);
    app.bus.emit({ t: "messages.hidden", roomId: room.id, ids, hiddenAt: at });
    log.info(`${hidden ? "hid" : "showed"} ${ids.length} message${ids.length === 1 ? "" : "s"} in a chat ${hidden ? "from" : "to"} other models`);
    for (const x of store.listMembers(room.id)) {
      if (hidden) void app.switches.records.refresh(x.id);
      else if (app.switches.records.path(x.id)) void app.switches.records.write(x.id);
    }
    if (hidden) for (const id of ids) dropTextFile(room, id);
  }
  const messages = (ids.length ? ids : [m.id]).map((id) => store.getMessage(id)).filter((x): x is Message => !!x);
  return { messages, knows: whoKnows(app, room, m.seq <= copiedEnd ? { ...m, hiddenFor: [] } : m) };
}
