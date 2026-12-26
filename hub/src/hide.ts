// "Hide from other models" (POST /api/messages/:id/hide): the person keeps a message, or an answer, from every model but
// the one it was said to (or that wrote it). It stays in the chat, for them. A model that hasn't read it never gets it:
// not when the chat is switched to it (switchAgent.ts), not in a group chat, a copy of the chat or Ask others, nor
// through another chat's agent. What a model has read it can't unread, so hiding says who has it already.
//
// One of the person's messages goes with what was answered to it: an answer gives away what was asked. An answer goes
// alone. All that was hidden with one tap shares its time (Message.hiddenAt), so showing the message again shows the same.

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

/**
 * A group copy starts with a "from" banner and ends its copied history at the last finished reply. Copied replies
 * have no turn. Use the sequence, as copying and posting a live message can happen in the same millisecond.
 */
function copiedThrough(app: App, room: Room): number {
  if (!room.chat?.group) return 0;
  const row = app.store.db.query(`SELECT MAX(seq) AS last FROM messages
    WHERE room_id = $room AND author_kind = 'agent' AND turn_id IS NULL
      AND (SELECT json_extract(copy, '$.kind') FROM messages WHERE room_id = $room ORDER BY seq LIMIT 1) = 'from'
      AND seq < COALESCE((SELECT MIN(seq) FROM messages WHERE room_id = $room AND turn_id IS NOT NULL), $end)`)
    .get({ room: room.id, end: app.store.maxSeq(room.id) + 1 }) as { last: number | null };
  return row.last ?? 0;
}

/** In a group, use who actually answered at the time. The lead may have changed or left the chat. */
function originalTargets(app: App, m: Pick<Message, "roomId" | "mentions" | "id">) {
  if (app.store.getRoom(m.roomId)?.chat?.group) {
    if (m.mentions.length) return m.mentions;
    const ids = app.store.turnsFor(m.id).filter((t) => !t.origin || t.origin === "human").map((t) => t.memberId);
    if (ids.length) return [...new Set(ids)];
  }
  return app.engine.saidTo(m);
}

/**
 * What was answered to one of the person's messages: for each agent it was said to, its replies after it, up to the
 * person's next message for that agent (messages sent one after another are answered together), with the later parts of
 * those same replies; and in a group chat what other agents wrote in the same round (a review, a hand-off).
 */
function answersTo(app: App, m: Seen, copiedEnd: number) {
  const { store } = app;
  const after = store.afterForHide(m.roomId, m.seq);
  const out = new Map<string, (typeof after)[number]>();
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
  // An answer copied from another agent has no member id. It still answers the prompt in the copy.
  for (const id of m.hiddenFor?.length ? m.hiddenFor : originalTargets(app, m)) {
    let answered = false;
    for (const x of after) {
      if (x.authorKind === "human") {
        if (answered && (solo || originalTargets(app, x).includes(id))) break;
      } else if (solo || x.memberId === id) {
        answered = true;
        out.set(x.id, x);
      }
    }
  }
  const turns = new Set([...out.values()].map((x) => x.turnId).filter((t): t is string => !!t));
  const rounds = new Set([...out.values()].map((x) => x.chainId).filter((c): c is string => !!c));
  for (const x of after) {
    if (x.authorKind !== "agent" || !x.turnId || out.has(x.id)) continue;
    if (turns.has(x.turnId) || rounds.has(x.chainId ?? "")) out.set(x.id, x);
  }
  return [...out.values()];
}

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
  const copiedEnd = copiedThrough(app, room);
  const its = m.authorKind === "human" ? answersTo(app, m, copiedEnd) : [];
  // When several prompts share one reply, keep it linked to a still-hidden prompt.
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
    // Only replies hidden by this tap are ours to show. A reply hidden separately stays hidden.
    const own = new Set(its.filter((x) => m.hiddenAt && x.hiddenAt === m.hiddenAt).map((x) => x.id));
    if (own.size) {
      for (const other of store.hiddenMessages(room.id)) {
        if (other.authorKind !== "human" || other.id === m.id || !other.hiddenAt) continue;
        const keep = answersTo(app, other, copiedEnd).filter((x) => own.delete(x.id));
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
    store.db.transaction(() => {
      store.hideMessages(ids, at, (id) => (copied ? [] : id === m.id && m.authorKind === "human" ? originalTargets(app, m) : null));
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
    if (hidden) {
      for (const id of ids) dropTextFile(room, id);
      if (!copied) tellThose(app, room, m);
    }
  }
  const messages = (ids.length ? ids : [m.id]).map((id) => store.getMessage(id)).filter((x): x is Message => !!x);
  return { messages, knows: whoKnows(app, room, m.seq <= copiedEnd ? { ...m, hiddenFor: [] } : m) };
}

/**
 * The agent that has it is told to keep it to itself: it could pass it on in a question to another agent, a helper's task, a
 * message to another chat, or a group chat's next reply. Said with its next turn.
 */
function tellThose(app: App, room: Room, m: Seen) {
  const { store, engine } = app;
  const its = m.authorKind === "human" ? originalTargets(app, m) : m.memberId ? [m.memberId] : [];
  for (const x of store.listMembers(room.id)) {
    if (!its.includes(x.id) || m.seq > store.getLastSeen(x.id).seq) continue;
    // It was said to the agent that was here before.
    const list = takeoversOf(store.getMemberSession(x.id));
    if (list.length && !knows(list, store.getLastSeen(x.id).seq, m)) continue;
    // A carried reminder can itself be handed to another agent on a switch. It must never quote the hidden text.
    const what = m.authorKind === "human" ? "their message" : "your answer";
    engine.carry(x.id, `(The user keeps ${what} #${m.seq}${m.authorKind === "human" ? ", and what you answered to it," : ""} from other models. You may use it, but don't repeat or pass on what it says to anyone else: not to another agent or helper, not in a message to another chat${room.chat?.group ? ", and not in your replies here, which the other agents read" : ""}. No need to mention this.)`);
  }
}
