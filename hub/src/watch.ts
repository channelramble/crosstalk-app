// The person's Apple Watch. It has no page of Crosstalk's, so it asks this hub for a few small things: which chats there
// are and what they're doing, the last words of one, what waits for an answer; and it says something, answers, stops or
// starts a chat. Nothing else can be asked, and no answer has a setting or a sign-in in it.
//
// Every request and answer is sealed between the watch and this hub (watchSeal.ts), so it doesn't matter who carries
// them: the iPhone that added the watch, near it (POST /api/watch), or, away from it, this hub's small public entrance
// (watchDoor.ts), which takes these sealed requests and nothing else.

import { createECDH, createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CHAT_PROVIDERS, MESSAGE_MAX, PROVIDER_INFO, helperAtWork, messageTooLongWords, parseCodexQuestionReply,
  type Approval, type Device, type Member, type Message, type Room, type ServerEvent,
} from "@crosstalk/shared";
import { folderName, folderRepeatsName, isUnread, requestsByRoom, rowStates } from "@crosstalk/shared/rows";
import type { App } from "./app";
import { HOME } from "./config";
import { HttpError } from "./engine/engine";
import { subscriptionKeys } from "./pushPayload";
import { UNSEEN } from "./requestNote";
import { route, type Route } from "./routes";
import { sayInChat } from "./say";
import { shownText } from "./search";
import { isPersonDevice } from "./signin";
import { newId } from "./util/ids";
import { logger } from "./util/log";
import { answerTo, askedBy, envelope, publicKey, seal, sealKeys, unseal, type Answer, type Envelope, type SealKeys } from "./watchSeal";

const log = logger("watch");

/** What a watch signs in as (Device.platform). It has no token: only what it seals counts, so no other route knows it. */
export const WATCH_PLATFORM = "Apple Watch";
/** A watch's clock is the phone's, so a request much older or newer than now was kept by someone. */
const SKEW_MS = 5 * 60_000;
/** The most watches one phone adds. */
const PER_PHONE = 6;
/** The longest a request waits for something to change. */
const WAIT_MS = 25_000;
/** How soon after something changed its watch hears of it: what an agent is writing comes in larger pieces. */
const SOON_MS = 350;
const WRITING_MS = 1800;
const CHATS = 60;
const MESSAGES = 12;
/** What one message, and all of an answer's together, say on a watch. A phone passes on at most 64 KB at once. */
const WORDS = 6000;
const WORDS_ALL = 40_000;

interface WatchRow { device_id: string; phone_id: string; public_key: string; door_at: number | null }
type Ask = Record<string, unknown>;

/** One chat as the watch lists it. Times are the hub's (ms): the watch words them itself, so they stay true on it. */
export interface WatchChat {
  id: string;
  title: string;
  /** The picture: its agent, or a group's first two. */
  agents: string[];
  /** A group's agents ("@claude and @codex"). */
  who?: string;
  /** Its folder, when that isn't just its name again. */
  where?: string;
  state?: "needs" | "busy" | "waiting" | "error" | "helpers";
  asks?: number;
  questions?: number;
  helpers?: number;
  asked?: number;
  since?: number;
  back?: number;
  at: number;
  unread?: true;
  pin?: number;
}

export class Watches {
  private own: Buffer | null = null;
  private keys = new Map<string, { of: string; keys: SealKeys }>();
  /** The requests taken in the last minutes, so that none is taken twice. */
  private taken = new Map<string, number>();
  /** The chats a watch started lately, by the name it gave the request: asked again, it's the same chat. */
  private started = new Map<string, string>();
  /** What each watch waits for: a newer wait for the same thing ends the older one. */
  private waits = new Map<string, () => void>();
  /** The public entrance's address, while it's open (watchDoor.ts). */
  door: () => string | null = () => null;

  constructor(private app: App) {
    app.store.db.exec(`CREATE TABLE IF NOT EXISTS watches (
      device_id TEXT PRIMARY KEY,
      phone_id TEXT NOT NULL,
      public_key TEXT NOT NULL,
      door_at INTEGER,
      signed_out INTEGER NOT NULL DEFAULT 0
    )`);
    // A watch goes with the phone that added it, and comes back with it. One that was signed out itself (in Settings, on
    // the watch, or after a month of silence) comes back only when the person says so on it.
    const along = new Set<string>();
    app.auth.onRevoked((id) => {
      this.keys.delete(id);
      if (!along.has(id)) app.store.db.query("UPDATE watches SET signed_out = 1 WHERE device_id = ?").run(id);
      for (const w of this.rows()) {
        if (w.phone_id !== id) continue;
        along.add(w.device_id);
        app.auth.revoke(w.device_id);
        along.delete(w.device_id);
      }
    });
  }

  private rows(): WatchRow[] {
    return this.app.store.db.query("SELECT w.* FROM watches w JOIN devices d ON d.id = w.device_id WHERE d.revoked = 0 ORDER BY d.created_at").all() as WatchRow[];
  }
  private row(id: string): WatchRow | null {
    return this.app.store.db.query("SELECT w.* FROM watches w JOIN devices d ON d.id = w.device_id WHERE d.revoked = 0 AND w.device_id = ?").get(id) as WatchRow | null;
  }

  /** The watches of this hub, for Settings: which phone each came with, and when it last came in on its own. */
  list() {
    return this.rows().flatMap((w) => {
      const d = this.app.store.getDevice(w.device_id);
      return d ? [{ id: d.id, name: d.name, phone: this.app.store.getDevice(w.phone_id)?.name ?? null, lastSeenAt: d.lastSeenAt, doorAt: w.door_at }] : [];
    });
  }

  /** This hub's private key for watches, made when the first one is added. */
  private privateKey(): Buffer {
    if (this.own) return this.own;
    const file = join(HOME, "watch-key.json");
    if (existsSync(file)) this.own = Buffer.from((JSON.parse(readFileSync(file, "utf8")) as { privateKey: string }).privateKey, "base64url");
    else {
      const pair = createECDH("prime256v1");
      pair.generateKeys();
      // The leading zeros a small number is written without belong to the key.
      this.own = Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()]).subarray(-32);
      writeFileSync(file, JSON.stringify({ privateKey: this.own.toString("base64url") }), { mode: 0o600 });
    }
    return this.own;
  }

  private publicHalf(): string {
    const pair = createECDH("prime256v1");
    pair.setPrivateKey(this.privateKey());
    return pair.getPublicKey().toString("base64url");
  }

  private keysOf(w: WatchRow): SealKeys {
    const known = this.keys.get(w.device_id);
    if (known?.of === w.public_key) return known.keys;
    const keys = sealKeys(this.privateKey(), w.public_key);
    this.keys.set(w.device_id, { of: w.public_key, keys });
    return keys;
  }

  /**
   * The iPhone adds the watch it's paired with: the watch's public key, for this hub's. The same watch again is the same
   * device. `again`: the person asked for it on the watch, so one that was signed out is signed in again.
   */
  add(phone: Device, name: unknown, key: unknown, again = false) {
    const pub = publicKey(key);
    if (!pub) throw new HttpError(400, "That watch's key isn't readable. Open Crosstalk on the watch again.");
    const label = (typeof name === "string" ? name.trim().slice(0, 60) : "") || WATCH_PLATFORM;
    const store = this.app.store;
    const known = this.rows().find((w) => w.public_key === pub);
    let id = known?.device_id;
    if (known) store.db.query("UPDATE watches SET phone_id = ? WHERE device_id = ?").run(phone.id, known.device_id);
    else {
      const last = store.db.query("SELECT signed_out FROM watches WHERE public_key = ? ORDER BY rowid DESC LIMIT 1").get(pub) as { signed_out: number } | null;
      if (last?.signed_out && !again) throw new HttpError(409, `This watch was signed out on ${this.app.machineName()}.`, "signed_out");
      const mine = this.rows().filter((w) => w.phone_id === phone.id);
      // One that was reset has a new key, and its old one just stays: the one that's been quiet longest makes room.
      if (mine.length >= PER_PHONE) {
        const seen = (w: WatchRow) => store.getDevice(w.device_id)?.lastSeenAt ?? 0;
        this.app.auth.revoke(mine.sort((a, b) => seen(a) - seen(b))[0].device_id);
      }
      const now = Date.now();
      id = newId("d");
      store.db.transaction(() => {
        // No token opens it: a token's hash never starts like this.
        store.insertDevice({ id: id!, name: label, platform: WATCH_PLATFORM, createdAt: now, lastSeenAt: now, lastMessageAt: now, scope: "full", hubId: null }, `watch:${id}`);
        store.db.query("INSERT INTO watches (device_id, phone_id, public_key) VALUES (?,?,?)").run(id!, phone.id, pub);
      })();
      log.info(`added the watch "${label}" of "${phone.name}"`);
    }
    return { id: id!, key: this.publicHalf(), name: this.app.machineName(), door: this.door() };
  }

  /**
   * Answers a sealed request. Null: there's nothing to say, to anyone who can't show they're one of the watches: no such
   * watch, not sealed by it, or a request that was taken already.
   */
  async answer(raw: unknown, way: "phone" | "door", signal?: AbortSignal): Promise<Answer | null> {
    const e = envelope(raw);
    const w = e && this.row(e.id);
    if (!e || !w) return null;
    const keys = this.keysOf(w);
    const ask = unseal(keys.ask, e, askedBy(e)) as Ask | null;
    if (!ask || typeof ask !== "object" || Array.isArray(ask)) return null;
    const now = Date.now();
    const reply = (value: object) => seal(keys.answer, value, answerTo(e));
    if (Math.abs(now - e.at) > SKEW_MS) return reply({ error: "This watch's clock is off. Check the time on your iPhone.", code: "clock", now });
    if (!this.first(e, now)) return null;
    this.app.store.touchDevice(w.device_id);
    if (way === "door") this.app.store.db.query("UPDATE watches SET door_at = ? WHERE device_id = ?").run(now, w.device_id);
    try {
      const out = await this.run(this.app.store.getDevice(w.device_id)!, ask, signal);
      return reply({ ...out, door: this.door() });
    } catch (err) {
      if (err instanceof HttpError) return reply({ error: err.message, ...(err.code ? { code: err.code } : {}) });
      const own = err instanceof Error && err.constructor === Error && !("code" in err);
      log.error(`${String(ask.do)}: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
      return reply({ error: own ? (err as Error).message : "Something went wrong on the computer. Its log has the details." });
    }
  }

  private first(e: Envelope, now: number): boolean {
    for (const [k, at] of this.taken) if (now - at > 2 * SKEW_MS) this.taken.delete(k);
    const k = `${e.id} ${e.iv}`;
    if (this.taken.has(k)) return false;
    this.taken.set(k, now);
    return true;
  }

  private async run(device: Device, ask: Ask, signal?: AbortSignal): Promise<object> {
    const { app } = this;
    const text = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
    const room = () => {
      const r = app.store.getRoom(text(ask.id));
      if (!r?.chat) throw new HttpError(404, "That chat isn't there any more.", "gone");
      return r;
    };
    switch (ask.do) {
      case "chats":
        return this.held(device, "chats", ask, () => this.chats(device), () => true, signal);
      case "chat": {
        const { id } = room();
        const before = Number.isSafeInteger(ask.before) && (ask.before as number) > 0 ? (ask.before as number) : undefined;
        return this.held(device, "chat", before ? {} : ask, () => this.chat(room(), before), (e) => about(e) === id, signal);
      }
      case "say": {
        const m = sayInChat(app, room().id, device, { id: ask.as, text: this.words(ask.text) });
        return { said: m.id };
      }
      case "new": {
        const provider = CHAT_PROVIDERS.find((p) => p === ask.agent);
        if (!provider) throw new HttpError(400, "Pick an agent for the new chat.");
        const words = this.words(ask.text);
        const as = text(ask.as, 64);
        const known = as && this.started.get(`${device.id} ${as}`);
        if (known && app.store.getRoom(known)) return { id: known };
        const account = app.providers.startsOn(provider, null);
        const made = app.chats.create({ provider, account });
        if (as) {
          this.started.set(`${device.id} ${as}`, made.id);
          if (this.started.size > 200) this.started.delete(this.started.keys().next().value!);
        }
        sayInChat(app, made.id, device, { id: as || undefined, text: words });
        return { id: made.id };
      }
      case "decide": {
        const decision = (["approve", "approve_always", "deny"] as const).find((d) => d === ask.decision);
        const a = app.store.getApproval(text(ask.id));
        if (!decision) throw new HttpError(400, "bad decision");
        if (!a) throw new HttpError(404, "That request isn't there any more.", "gone");
        if (a.status !== "pending") return { status: a.status, before: true };
        if (decision !== "deny" && !readable(a)) throw new HttpError(409, "This can't be shown in full on a watch. Answer it on your iPhone or computer.", "elsewhere");
        const answers = ask.answers && typeof ask.answers === "object" ? (ask.answers as Record<string, string[]>) : undefined;
        const done = app.engine.decideApproval(a.id, decision, device.name, answers);
        app.auth.spoke(device.id);
        return { status: done?.status ?? "expired" };
      }
      case "stop":
        await app.engine.stop(room().id);
        return {};
      case "seen": {
        const { id } = room();
        const at = Math.min(Number.isSafeInteger(ask.at) && (ask.at as number) > 0 ? (ask.at as number) : Date.now(), Date.now());
        const read = app.store.markRead(id, at);
        if (read) app.bus.emit({ t: "room", room: read });
        // A question the agent can go on without: its time to answer starts once it's been shown.
        for (const a of app.store.listPendingApprovals()) if (a.roomId === id) app.engine.seenApproval(a.id);
        return {};
      }
      case "notify": {
        // Without an address there: none any more.
        if (!ask.token) {
          app.push.unregisterApple(device.id);
          return { on: false };
        }
        const keys = subscriptionKeys(ask.keys);
        if (!keys) throw new HttpError(400, "Invalid notification keys");
        return { on: app.push.registerApple(device.id, text(ask.token, 1000), keys, true) };
      }
      case "bye":
        // After its answer: revoking takes the keys the answer is sealed with.
        setTimeout(() => app.auth.revoke(device.id), 0);
        return {};
      default:
        throw new HttpError(400, "This computer's Crosstalk doesn't know that yet. Update it in Settings.", "unknown");
    }
  }

  private words(value: unknown): string {
    const words = typeof value === "string" ? value.trim() : "";
    if (!words) throw new HttpError(400, "There's nothing to send.");
    if (words.length > MESSAGE_MAX) throw new HttpError(413, messageTooLongWords(words.length));
    return words;
  }

  /**
   * An answer with a name for what it says (`rev`). Asked again with that name and a `wait`, it's given once it says
   * something else: a watch with the app open sees changes come in without asking every second.
   */
  private async held(device: Device, what: string, ask: Ask, make: () => object, hears: (e: ServerEvent) => boolean, signal?: AbortSignal): Promise<object> {
    const now = () => {
      const value = make();
      return { ...value, rev: createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 16) };
    };
    const first = now();
    const wait = typeof ask.wait === "number" && ask.wait > 0 ? Math.min(ask.wait * 1000, WAIT_MS) : 0;
    if (!wait || ask.rev !== first.rev) return first;
    const key = `${device.id} ${what}`;
    this.waits.get(key)?.();
    this.app.push.setVisible(device.id, 1);
    try {
      return await new Promise<object>((resolve, reject) => {
        let look: ReturnType<typeof setTimeout> | undefined;
        let due = Infinity;
        const end = (value: object | null, error?: unknown) => {
          off();
          clearTimeout(timer);
          clearTimeout(look);
          signal?.removeEventListener("abort", gone);
          if (this.waits.get(key) === gone) this.waits.delete(key);
          if (error) reject(error);
          else resolve(value ?? { same: true, rev: first.rev });
        };
        const gone = () => end(null);
        const timer = setTimeout(gone, wait);
        const off = this.app.bus.on((e) => {
          if (!hears(e)) return;
          const at = Date.now() + (e.t === "message.delta" || e.t === "activity" || e.t === "activity.delta" ? WRITING_MS : SOON_MS);
          if (at >= due) return;
          due = at;
          clearTimeout(look);
          look = setTimeout(() => {
            due = Infinity;
            try {
              const next = now();
              if (next.rev !== first.rev) end(next);
            } catch (error) {
              end(null, error);
            }
          }, at - Date.now());
        });
        this.waits.set(key, gone);
        signal?.addEventListener("abort", gone);
      });
    } finally {
      this.app.push.setVisible(device.id, -1);
    }
  }

  /** The chats, newest first, with the facts a row is worded from; the agents that can start one; and the plans' limits. */
  private chats(device: Device) {
    const { app } = this;
    const now = Date.now();
    const members = app.store.listMembers();
    const byId = Object.fromEntries(members.map((m) => [m.id, m]));
    const pending = Object.fromEntries(app.store.listPendingApprovals().map((a) => [a.id, a]));
    const tasks = Object.fromEntries(app.engine.busyWork().filter((x) => x.why === "background").map((x) => [x.memberId, app.engine.tasksIn(x.roomId)[x.memberId] ?? []]));
    const states = rowStates(byId, pending, tasks);
    const asked = requestsByRoom(byId, pending);
    const starts = new Map(app.store.unfinishedTurns().filter((t) => t.status === "running").map((t) => [t.memberId, t.startedAt ?? t.createdAt]));
    const rooms = app.store.listRooms().filter((r) => r.chat && !r.archived).sort((a, b) => b.updatedAt - a.updatedAt);
    const chats = rooms
      .filter((r, i) => i < CHATS || states.has(r.id) || r.pinnedAt)
      .map((r): WatchChat => {
        const who = members.filter((m) => m.roomId === r.id).sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
        const state = states.get(r.id);
        const asks = asked.get(r.id);
        const since = who.flatMap((m) => starts.get(m.id) ?? []);
        const back = who.flatMap((m) => m.wait?.resetsAt ?? []);
        const helpers = who.reduce((n, m) => n + (tasks[m.id]?.filter(helperAtWork).length ?? 0), 0);
        return {
          id: r.id,
          title: r.name,
          agents: r.chat!.group ? who.slice(0, 2).map((m) => m.provider) : [r.chat!.provider],
          ...(r.chat!.group ? { who: who.map((m) => `@${m.handle}`).join(", ") } : folderRepeatsName(r.name, r.cwd) ? {} : { where: folderName(r.cwd) }),
          ...(state && { state }),
          ...(state === "needs" && { asks: asks?.count ?? 1, questions: asks?.questions || undefined, asked: asks?.newest ?? undefined }),
          ...(state === "busy" && since.length && { since: Math.min(...since) }),
          ...(state === "waiting" && back.length && { back: Math.min(...back) }),
          ...(state === "helpers" && { helpers }),
          at: r.updatedAt,
          ...(isUnread(r) && { unread: true as const }),
          ...(r.pinnedAt ? { pin: r.pinOrder ?? 0 } : {}),
        };
      });
    const accounts = app.providers.accounts();
    const plan = (a: { kind?: string }) => (a.kind ?? "signin") === "signin";
    const status = Object.fromEntries(app.providers.list().map((s) => [s.provider, s]));
    const start = CHAT_PROVIDERS.filter((p) => status[p]?.installed && (status[p]?.signedIn || accounts.some((a) => a.provider === p && a.signedIn)));
    const usage = app.store.listUsage().flatMap((u) => {
      const account = accounts.find((a) => a.provider === u.provider && a.id === (u.accountId ?? "default"));
      const limits = u.windows.filter((x) => x.usedPercent !== null && (!x.resetsAt || x.resetsAt > now)).map((x) => ({ label: x.label, percent: Math.max(0, Math.min(100, Math.round(x.usedPercent!))), ...(x.resetsAt ? { back: x.resetsAt } : {}) }));
      if (!account?.signedIn || !plan(account) || !limits.length) return [];
      const several = accounts.filter((a) => a.provider === u.provider && plan(a)).length > 1;
      return [{ agent: u.provider, ...(several ? { plan: account.label } : {}), limits }];
    });
    return { name: app.machineName(), chats, start, usage, notes: app.push.appleStatus(device.id) };
  }

  /** The end of a chat: its last messages, what its agent does now, and what it waits for. */
  private chat(room: Room, before?: number) {
    const { app } = this;
    const members = app.store.listMembers(room.id);
    const all = app.store.listMessages(room.id, { beforeSeq: before, limit: MESSAGES + 1 });
    let left = WORDS_ALL;
    const messages = [];
    for (const m of all.slice(-MESSAGES).reverse()) {
      const words = wordsOf(m);
      if (!words && m.status !== "streaming") continue;
      if (messages.length && left <= 0) break;
      const most = Math.min(WORDS, Math.max(left, 200));
      left -= Math.min(words.length, most);
      messages.unshift(this.message(m, words, most, members, room));
    }
    const running = new Set(app.engine.runningTurns(room.id).map((t) => t.id));
    const step = running.size ? app.store.listActivities(room.id, [...running]).filter((a) => a.status === "running").at(-1) : undefined;
    const requests = app.store.listPendingApprovals().filter((a) => a.roomId === room.id).sort((a, b) => a.createdAt - b.createdAt);
    return {
      chat: this.header(room, members),
      messages,
      ...(all.length > MESSAGES && messages.length ? { before: messages[0].seq } : {}),
      ...(step && { doing: oneLine(step.title).slice(0, 160) }),
      requests: requests.slice(0, 8).map((a) => this.request(a, members, room)),
    };
  }

  private header(room: Room, members: Member[]) {
    const status = members.find((m) => m.status === "approval") ?? members.find((m) => ["thinking", "working"].includes(m.status)) ?? members.find((m) => m.status !== "idle");
    const starts = this.app.store.unfinishedTurns().filter((t) => t.status === "running" && t.roomId === room.id).map((t) => t.startedAt ?? t.createdAt);
    return {
      id: room.id,
      title: room.name,
      agents: room.chat!.group ? members.slice(0, 2).map((m) => m.provider) : [room.chat!.provider],
      status: status?.status ?? "idle",
      ...(starts.length && { since: Math.min(...starts) }),
      ...(status?.wait?.resetsAt && { back: status.wait.resetsAt }),
      at: room.updatedAt,
      reply: room.lastReplyAt ?? undefined,
      ...(isUnread(room) && { unread: true }),
    };
  }

  private message(m: Message & { seq: number }, words: string, most: number, members: Member[], room: Room) {
    const by = members.find((x) => x.id === m.memberId);
    const cut = words.length > most;
    return {
      id: m.id,
      seq: m.seq,
      at: m.createdAt,
      from: m.authorKind === "human" ? "you" : m.authorKind === "agent" ? "agent" : "note",
      ...(m.authorKind === "agent" && { agent: m.copy?.provider ?? by?.provider ?? room.chat!.provider, name: room.chat!.group ? `@${m.authorName}` : m.copy?.agent ?? PROVIDER_INFO[by?.provider ?? room.chat!.provider].name }),
      // One that's being written is read at its end, any other from its start.
      text: !cut ? words : m.status === "streaming" ? words.slice(-most).replace(/^\S*\s/, "") : words.slice(0, most).replace(/\s\S*$/, ""),
      ...(cut && { cut: true }),
      ...(m.status !== "done" && { status: m.status }),
    };
  }

  private request(a: Approval, members: Member[], room: Room) {
    const by = members.find((x) => x.id === a.memberId);
    const whole = readable(a);
    return {
      id: a.id,
      kind: a.kind,
      who: room.chat!.group ? `@${by?.handle ?? "agent"}` : PROVIDER_INFO[by?.provider ?? room.chat!.provider].name,
      title: a.title,
      // The folder's own name, never where it is.
      detail: a.detail.split("\n").map((l) => (l === `in ${room.cwd}` ? `in ${folderName(room.cwd)}` : l)).join("\n").slice(0, WORDS),
      at: a.createdAt,
      // Not all of it can be read here: it's answered where it can.
      ...(!whole && { elsewhere: true }),
      ...(a.always && { always: a.always }),
      ...(a.questions?.length && { questions: a.questions.map((q) => ({ id: q.id, header: q.header, question: q.question, options: q.options.map((o) => ({ label: o.label, about: o.description })), several: q.multiSelect, other: q.allowOther, first: q.preselected })) }),
    };
  }
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** All of a request can be read on the watch: not too long, nothing written so that it isn't seen, nothing secret to type. */
function readable(a: Approval): boolean {
  if (a.questions?.length) return !a.questions.some((q) => q.secret);
  return a.title.length + a.detail.length <= WORDS && !UNSEEN.test(`${a.title}${a.detail}`.replace(/[\n\t]/g, ""));
}

/** A message in plain words: files by their names, an answer to an agent's questions as the answer itself. */
function wordsOf(m: Message): string {
  const replies = m.authorKind === "human" ? parseCodexQuestionReply(m.text) : null;
  return replies ? replies.map((r) => r.answer).join("\n") : shownText(m.text).trim();
}

/** The chat an event is about, if it's about one. */
function about(e: ServerEvent): string | null {
  if (e.t === "room") return e.room.id;
  if (e.t === "message") return e.message.roomId;
  if (e.t === "member") return e.member.roomId;
  if (e.t === "approval") return e.approval.roomId;
  if (e.t === "turn") return e.turn.roomId;
  if (e.t === "activity") return e.activity.roomId;
  return "roomId" in e && typeof e.roomId === "string" ? e.roomId : null;
}

export function watchRoutes(app: App): Route[] {
  const person = (device: Device) => {
    if (!isPersonDevice(device)) throw new HttpError(403, "Only your own iPhone can add a watch. This came from a linked machine.", "person_only");
  };
  return [
    route("GET", "/api/watches", () => ({ watches: app.watches.list(), door: app.watchDoor.status() })),
    route("POST", "/api/watches", async ({ body, device }) => {
      person(device);
      const b = await body();
      return app.watches.add(device, b.name, b.key, b.again === true);
    }),
    // What a watch asked, sealed, passed on by the phone beside it.
    route("POST", "/api/watch", async ({ body, device, req }) => {
      person(device);
      const answer = await app.watches.answer(await body(), "phone", req.signal);
      // The phone may know what a stranger isn't told: this hub doesn't have the watch (any more), so it's added again.
      if (!answer) throw new HttpError(404, "This computer doesn't know that watch.", "unknown_watch");
      return answer;
    }),
    route("PUT", "/api/watches/door", async ({ body, device }) => {
      person(device);
      return app.watchDoor.turn((await body()).on === true);
    }),
  ];
}
