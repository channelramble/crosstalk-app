import { ApplePush } from "./applePush";
import { WorkActivities } from "./workActivity";
import { pushPayload, type SubscriptionKeys } from "./pushPayload";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./db";
import { HOME } from "./config";
import { logger } from "./util/log";

const log = logger("push");

/**
 * Legacy subscriptions use an empty VAPID wake-up. The service worker
 * fetches the notification text from the hub using its subscription endpoint as a capability.
 * Works for installed web apps on iOS 16.4+, Android and desktop browsers.
 *
 * Each notification waits for its device's service worker until taken (take), so two sent close together are both
 * shown, each with its own text and tag; older service workers ask for the latest one only (latest).
 */
export interface PushNote {
  title: string;
  body: string;
  url: string;
  tag: string;
  room?: string;
  /** The answer that's ready can be replied to from the notification. */
  reply?: true;
  /** An agent waits for an answer or an OK. */
  question?: true;
  request?: true;
  /** That request can be answered right in the notification: its words say all of it (requestNote.ts). */
  approval?: { id: string; kind: string; canAlways: boolean };
  /** Another machine's note, passed on by its hub: the address it's linked at, and its name. Nothing in it can be answered from here. */
  from?: { url: string; name: string };
}

export type NoteEvent = { t: "note"; note: PushNote } | { t: "withdraw"; tag: string };
export type PushPayload = PushNote | Extract<NoteEvent, { t: "withdraw" }>;
/** How a device of Apple's is kept among the subscriptions: its token, after what it is. */
const APPLE = "apns:";
const APPLE_WATCH = "apns.watch:";
const APPLE_ROW = `(endpoint LIKE '${APPLE}%' OR endpoint LIKE '${APPLE_WATCH}%')`;
type Tally = { sent: number; failed: number };
type Subscription = { endpoint: string; device_id: string };
type Finish = (outcome: "got" | "push" | "cancel") => void;
type Listener = (event: NoteEvent) => boolean;

/** Its chat is this machine's, also in an app that has another machine with the same chat (a restored copy): web store.ts routeFromHash. */
const ownChat = (note: PushNote): PushNote => ({ ...note, url: note.url.replace(/^\.\/#\/room\/[\w-]+$/, "$&/home") });

interface Keys {
  publicKey: string; // base64url raw (65 bytes)
  privateJwk: Record<string, unknown>;
}

const b64url = (buf: ArrayBuffer | Uint8Array) => Buffer.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf)).toString("base64url");

export class Push {
  private keys: Keys | null = null;
  private signingKey: CryptoKey | null = null;
  private streams = new Map<string, Set<Listener>>();
  private waiting = new Map<string, Map<string, Finish>>(); // device -> tag -> finish
  confirmationMs = 10_000;

  /** A separate channel with no chat, terminal or account events. Only one delivery per device. */
  watch(deviceId: string, listener: Listener, replay: PushNote[] = []) {
    const group = this.streams.get(deviceId) ?? new Set<Listener>();
    group.add(listener);
    this.streams.set(deviceId, group);
    this.heard(deviceId);
    for (const note of replay) void this.sendTo(deviceId, ownChat(note), listener);
    return () => {
      group.delete(listener);
      if (group.size || this.streams.get(deviceId) !== group) return;
      this.streams.delete(deviceId);
      this.heard(deviceId);
    };
  }

  got(deviceId: string, tag: string) {
    const finish = this.waiting.get(deviceId)?.get(tag);
    if (!finish) return;
    this.heard(deviceId, Date.now());
    finish("got");
  }

  /** An app on this device listens for its notifications, or did just now; `took`: when it last confirmed one. */
  private heard(deviceId: string, took: number | null = null) {
    if (!this.store.getDevice(deviceId)) return;
    this.store.db
      .query("INSERT INTO push_listeners (device_id, heard_at, last_ok_at) VALUES (?,?,?) ON CONFLICT (device_id) DO UPDATE SET heard_at = excluded.heard_at, last_ok_at = COALESCE(excluded.last_ok_at, last_ok_at)")
      .run(deviceId, Date.now(), took);
  }

  private deliver(deviceId: string, event: NoteEvent, replay?: Listener): boolean {
    const group = replay ? [replay] : this.streams.get(deviceId);
    if (!group || !this.store.getDevice(deviceId)) return false;
    // A reconnect can arrive while the old socket still looks open.
    for (const listener of [...group].reverse()) {
      try {
        if (listener(event) && event.t === "note") return true;
      } catch { /* A closed socket should not suppress push. */ }
    }
    return false;
  }

  private visible = new Map<string, number>(); // deviceId -> visible socket count

  /**
   * `contact`: the hub's https address, the push services' way to reach whoever sends its notifications (the JWT's
   * `sub`). Apple refuses an address it can't reach (BadJwtToken, so an iPhone never gets one); others accept the
   * mailto placeholder used without one.
   */
  constructor(
    private store: Store,
    private contact: () => string | null = () => null,
  ) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS push_subs (
      endpoint TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_ok_at INTEGER,
      latest TEXT
    )`);
    const columns = store.db.query("PRAGMA table_info(push_subs)").all() as { name: string }[];
    if (!columns.some(c => c.name === "subscription_keys")) store.db.exec("ALTER TABLE push_subs ADD COLUMN subscription_keys TEXT");
    store.db.exec(`CREATE TABLE IF NOT EXISTS push_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      taken_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS push_notes_endpoint ON push_notes(endpoint, id);
    CREATE TABLE IF NOT EXISTS push_listeners (
      device_id TEXT PRIMARY KEY,
      heard_at INTEGER NOT NULL,
      last_ok_at INTEGER
    )`);
    this.work = new WorkActivities(store, () => this.apple);
  }

  private apple: ApplePush | null = null;
  private appleRead = 0;
  /** The iPhone apps' Live Activities. */
  readonly work: WorkActivities;

  /** The owner's key for the iPhone app. One that's put in, replaced or removed later counts without a restart. */
  private loadApple() {
    const file = join(HOME, "apple-push.json");
    const changed = statSync(file, { throwIfNoEntry: false })?.ctimeMs ?? 0;
    if (changed === this.appleRead) return;
    this.appleRead = changed;
    this.apple = null;
    if (!changed) return;
    try { this.apple = ApplePush.load(file); }
    catch { log.warn("Apple push is off. Check the configuration and restrict its permissions to the owner."); }
  }

  appleStatus(deviceId: string) {
    this.loadApple();
    const row = this.store.db.query(`SELECT 1 FROM push_subs WHERE device_id=? AND ${APPLE_ROW}`).get(deviceId);
    return {configured: !!this.apple, subscribed: !!row};
  }

  unregisterApple(deviceId: string) {
    const rows = this.store.db.query(`SELECT endpoint FROM push_subs WHERE device_id=? AND ${APPLE_ROW}`).all(deviceId) as {endpoint:string}[];
    for (const row of rows) this.unsubscribe(row.endpoint);
  }

  /** `watch`: Apple knows the watch's app by a name of its own. */
  registerApple(deviceId: string, token: string, keys: SubscriptionKeys, watch = false) {
    if (!this.apple || !this.store.getDevice(deviceId) || !/^(?:[a-fA-F0-9]{2}){16,256}$/.test(token)) return false;
    const endpoint = (watch ? APPLE_WATCH : APPLE) + token.toLowerCase();
    const old = this.store.db.query("SELECT device_id,subscription_keys FROM push_subs WHERE endpoint=?").get(endpoint) as {device_id:string;subscription_keys:string} | null;
    if (old && old.device_id === deviceId && old.subscription_keys === JSON.stringify(keys)) return true;
    this.unregisterApple(deviceId);
    this.putSubscription(deviceId,endpoint,keys);
    return true;
  }

  async init() {
    this.loadApple();
    const path = join(HOME, "vapid.json");
    if (existsSync(path)) {
      this.keys = JSON.parse(readFileSync(path, "utf8"));
    } else {
      const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
      const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
      this.keys = { publicKey: b64url(raw), privateJwk: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Record<string, unknown> };
      writeFileSync(path, JSON.stringify(this.keys), { mode: 0o600 });
    }
    this.signingKey = await crypto.subtle.importKey("jwk", this.keys!.privateJwk as never, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  }

  publicKey(): string {
    return this.keys?.publicKey ?? "";
  }

  subscribe(deviceId: string, endpoint: string, keys: SubscriptionKeys | null = null) {
    if (!/^https:\/\//.test(endpoint)) throw new Error("bad endpoint");
    if (!this.store.getDevice(deviceId)) throw new Error("This device has been signed out.");
    this.putSubscription(deviceId, endpoint, keys);
  }

  private putSubscription(deviceId: string, endpoint: string, keys: SubscriptionKeys | null) {
    const packed = keys ? JSON.stringify(keys) : null;
    const old = this.store.db.query("SELECT device_id, subscription_keys FROM push_subs WHERE endpoint = ?").get(endpoint) as { device_id: string; subscription_keys: string | null } | null;
    // Never let a replacement subscription read a previous device's waiting messages.
    if (old && (old.device_id !== deviceId || old.subscription_keys !== packed)) this.unsubscribe(endpoint);
    this.store.db.query("INSERT OR IGNORE INTO push_subs (endpoint, device_id, created_at, subscription_keys) VALUES (?,?,?,?)")
      .run(endpoint, deviceId, Date.now(), packed);
  }

  unsubscribe(endpoint: string) {
    this.store.db.query("DELETE FROM push_notes WHERE endpoint = ?").run(endpoint);
    this.store.db.query("DELETE FROM push_subs WHERE endpoint = ?").run(endpoint);
  }

  removeDevice(deviceId: string) {
    this.store.db.query("DELETE FROM push_notes WHERE endpoint IN (SELECT endpoint FROM push_subs WHERE device_id = ?)").run(deviceId);
    this.store.db.query("DELETE FROM push_subs WHERE device_id = ?").run(deviceId);
    this.store.db.query("DELETE FROM push_listeners WHERE device_id = ?").run(deviceId);
    this.work.unfollow(deviceId);
    this.visible.delete(deviceId);
    this.streams.delete(deviceId);
    for (const finish of this.waiting.get(deviceId)?.values() ?? []) finish("cancel");
  }

  hasSubscription(deviceId: string): boolean {
    return !!this.store.getDevice(deviceId) && !!this.store.db.query("SELECT 1 FROM push_subs WHERE device_id = ?").get(deviceId);
  }

  /**
   * For the setup checklist: how many of people's devices (other machines' sign-ins left out, a linking hub's full one
   * too: it's tied to its hub only once the link is two-way) get notifications, through a push service or an app that
   * listens for them; how many through Apple's (they need an https contact); and when one was last delivered. The
   * endpoints never leave here.
   */
  summary(): { devices: number; apple: number; lastOkAt: number | null } {
    const theirs = "JOIN devices d ON d.id = s.device_id WHERE d.revoked = 0 AND d.scope = 'full' AND d.hub_id IS NULL AND d.platform != 'Crosstalk hub'";
    const subs = this.store.db.query(`SELECT s.endpoint, s.device_id, s.last_ok_at FROM push_subs s ${theirs}`).all() as { endpoint: string; device_id: string; last_ok_at: number | null }[];
    // An app that hasn't listened for a month was probably removed.
    const apps = (this.store.db.query(`SELECT s.device_id, s.heard_at, s.last_ok_at FROM push_listeners s ${theirs}`).all() as { device_id: string; heard_at: number; last_ok_at: number | null }[])
      .filter((a) => this.streams.has(a.device_id) || a.heard_at > Date.now() - LISTENED_MS);
    const apple = new Set(subs.filter((r) => /^https:\/\/[^/]*\.push\.apple\.com\//.test(r.endpoint)).map((r) => r.device_id));
    const all = [...subs, ...apps];
    const lastOkAt = all.reduce<number | null>((max, r) => (r.last_ok_at && (!max || r.last_ok_at > max) ? r.last_ok_at : max), null);
    return { devices: new Set(all.map((r) => r.device_id)).size, apple: apple.size, lastOkAt };
  }

  latest(endpoint: string): PushNote | null {
    const r = this.store.db.query("SELECT s.latest FROM push_subs s JOIN devices d ON d.id = s.device_id WHERE s.endpoint = ? AND s.subscription_keys IS NULL AND d.revoked = 0").get(endpoint) as { latest: string | null } | null;
    return r?.latest ? JSON.parse(r.latest) : null;
  }

  /** An older service worker asked for the latest notification only: the waiting ones were shown as that one. */
  takeLatest(endpoint: string): PushNote | null {
    if (!this.latest(endpoint)) return null;
    this.store.db.query("UPDATE push_notes SET taken_at = ? WHERE endpoint = ? AND taken_at IS NULL").run(Date.now(), endpoint);
    return this.latest(endpoint);
  }

  /**
   * A notification that no longer applies (its approval was answered): a phone that comes online later doesn't show it.
   * Where it's a device's latest (what a push shows when nothing waits), its text becomes `text` instead ("Already
   * answered") under the same chat name and tag, so a push still shows something and never the request again.
   */
  drop(tag: string, text = "Already answered") {
    this.onDrop?.(tag, text);
    for (const device of this.waiting.values()) device.get(tag)?.("cancel");
    const withdrawal = { t: "withdraw", tag } as const;
    for (const id of this.streams.keys()) this.deliver(id, withdrawal);
    this.store.db.query("DELETE FROM push_notes WHERE taken_at IS NULL AND json_extract(note, '$.tag') = ?").run(tag);
    // Encrypted notifications are already on the phone or waiting at the push service.
    // Replace them on the same topic, even if the phone has since opened a stream.
    void this.enqueue(withdrawal);
    const rows = this.store.db.query("SELECT endpoint, latest FROM push_subs WHERE latest IS NOT NULL AND json_extract(latest, '$.tag') = ?").all(tag) as { endpoint: string; latest: string }[];
    for (const r of rows) {
      let note: PushNote;
      try {
        note = JSON.parse(r.latest);
      } catch {
        continue;
      }
      delete note.approval;
      delete note.request;
      delete note.question;
      // Saved before notifications led with the chat, the request was its title ("@codex needs approval").
      const old = /^@[\w-]+ (needs approval|has a question)$/.test(note.title);
      this.store.db.query("UPDATE push_subs SET latest = ? WHERE endpoint = ?").run(JSON.stringify((old ? { ...note, title: text } : { ...note, body: text }) satisfies PushNote), r.endpoint);
    }
  }

  /**
   * The notifications waiting for a device's service worker, oldest first, each taken once. A push whose notification
   * an earlier push's service worker already took finds none: it shows `latest` again (same tag, so it only replaces
   * itself), since a push must always show something.
   */
  take(endpoint: string): { notes: PushNote[]; latest: PushNote | null } {
    const latest = this.latest(endpoint);
    if (!latest) return { notes: [], latest: null }; // not a live subscription (or its device was signed out)
    const rows = this.store.db
      .query("SELECT id, note FROM push_notes WHERE endpoint = ? AND taken_at IS NULL AND created_at > ? ORDER BY id LIMIT 8")
      .all(endpoint, Date.now() - NOTE_TTL_MS) as { id: number; note: string }[];
    if (rows.length) this.store.db.query(`UPDATE push_notes SET taken_at = ? WHERE id IN (${rows.map(() => "?").join(",")})`).run(Date.now(), ...rows.map((r) => r.id));
    return { notes: rows.map((r) => JSON.parse(r.note) as PushNote), latest };
  }

  /** Track which devices have the app open and visible, so we don't buzz a phone you're looking at. */
  setVisible(deviceId: string, delta: number) {
    const n = Math.max(0, (this.visible.get(deviceId) ?? 0) + delta);
    if (n) this.visible.set(deviceId, n);
    else this.visible.delete(deviceId);
  }

  anyVisible(): boolean {
    return this.visible.size > 0;
  }

  /** Also hands each notification to hubs that show this one's chats (see machines.ts). */
  onSend: ((note: PushNote) => void) | null = null;
  /** …and says when one no longer applies. */
  onDrop: ((tag: string, text: string) => void) | null = null;

  /**
   * Sends a note to every signed-in device (but those showing the app, with skipVisible): how many took it, and failed.
   * `relayed`: it came from another machine's hub, so it isn't passed on again.
   */
  async send(note: PushNote, opts: { skipVisible?: boolean; relayed?: boolean } = {}): Promise<Tally> {
    if (!opts.relayed) {
      this.onSend?.(note);
      note = ownChat(note);
    }
    const devices = new Set(this.streams.keys());
    const subs = this.store.db.query("SELECT DISTINCT device_id FROM push_subs").all() as { device_id: string }[];
    for (const { device_id } of subs) devices.add(device_id);
    const now = Date.now();
    this.store.db.query("DELETE FROM push_notes WHERE created_at < ? OR taken_at < ?").run(now - NOTE_TTL_MS, now - 3600_000);
    const sends = [];
    for (const id of devices) {
      if (opts.skipVisible && this.visible.has(id)) continue;
      sends.push(this.sendTo(id, note));
    }
    return (await Promise.all(sends)).reduce((a, b) => ({ sent: a.sent + b.sent, failed: a.failed + b.failed }), { sent: 0, failed: 0 });
  }

  /** A successful socket write can sit in the OS buffer long after the phone went to sleep.
   * A reconnect can confirm the original send but mustn't restart its deadline. */
  private async sendTo(id: string, note: PushNote, replay?: Listener): Promise<Tally> {
    const pending = this.waiting.get(id) ?? new Map<string, Finish>();
    const previous = pending.get(note.tag);
    const event = { t: "note", note } as const;
    if (previous && replay) {
      this.deliver(id, event, replay);
      return { sent: 0, failed: 0 };
    }
    previous?.("cancel");
    if (!this.streams.has(id)) return this.enqueue(note, id);
    return new Promise<Tally>(resolve => {
      const timer = setTimeout(() => finish("push"), this.confirmationMs);
      timer.unref?.();
      const finish: Finish = result => {
        if (pending.get(note.tag) !== finish) return;
        clearTimeout(timer);
        pending.delete(note.tag);
        if (!pending.size) this.waiting.delete(id);
        resolve(result === "push" ? this.enqueue(note, id) : { sent: result === "got" ? 1 : 0, failed: 0 });
      };
      pending.set(note.tag, finish);
      this.waiting.set(id, pending);
      if (!this.deliver(id, event, replay)) finish("push");
    });
  }

  /** Look up subscriptions at fallback time: the device may have signed out while we waited.
   * Legacy wake-ups carry no data and can't withdraw a notification that's already displayed. */
  private async enqueue(note: PushPayload, deviceId?: string): Promise<Tally> {
    const tally = { sent: 0, failed: 0 };
    if (!this.signingKey || !this.keys) return tally;
    const query = "SELECT s.endpoint, s.device_id FROM push_subs s JOIN devices d ON d.id = s.device_id WHERE d.revoked = 0 AND ";
    const subs = ("t" in note
      ? this.store.db.query(query + "s.subscription_keys IS NOT NULL").all()
      : this.store.db.query(query + "s.device_id = ?").all(deviceId!)) as Subscription[];
    const text = JSON.stringify(note);
    await Promise.all(subs.map(async s => {
      if (!("t" in note)) this.store.db.query("UPDATE push_subs SET latest = ? WHERE endpoint = ? AND subscription_keys IS NULL").run(text, s.endpoint);
      const row = this.store.db.query("INSERT INTO push_notes (endpoint, note, created_at) VALUES (?,?,?) RETURNING id").get(s.endpoint, text, Date.now()) as { id: number };
      const went = await this.post(s, note, row.id);
      if (went === "sent") tally.sent++;
      else if (went !== "gone") tally.failed++;
      if (went === "again") this.again(s, note, row.id, 0);
    }));
    return tally;
  }

  /** How long after a push that didn't get through each further try comes (ms). */
  static retryMs = [3000, 20_000];
  private retries = new Set<ReturnType<typeof setTimeout>>();

  /**
   * One wake-up to one device's push service: "sent", "gone" (the device unsubscribed, or was signed out meanwhile),
   * "again" (no answer, or the service is busy: worth another try) or "failed" (it said no).
   */
  private async post(s: Subscription, note: PushPayload, noteId: number): Promise<"sent" | "gone" | "again" | "failed"> {
    try {
      const watch = s.endpoint.startsWith(APPLE_WATCH);
      const apple = watch || s.endpoint.startsWith(APPLE);
      if (apple && !this.apple) return "gone";
      const jwt = apple ? null : await this.jwt(new URL(s.endpoint).origin);
      // A sign-out can happen while signing the request.
      if (!this.store.getDevice(s.device_id)) return "gone";
      const row = this.store.db.query(`SELECT s.subscription_keys AS keys FROM push_subs s JOIN push_notes n ON s.endpoint=n.endpoint
        WHERE s.endpoint=? AND s.device_id=? AND n.id=? AND n.taken_at IS NULL`).get(s.endpoint, s.device_id, noteId) as { keys: string | null } | null;
      if (!row) return "gone";
      const keys: SubscriptionKeys | null = row.keys && JSON.parse(row.keys);
      if (apple && !keys) return "gone";
      const body = keys && !apple ? pushPayload(note, keys) : undefined;
      const res = apple ? await this.apple!.send(s.endpoint.slice(s.endpoint.indexOf(":") + 1), keys!, note, pushTopic(note.tag), watch) : await fetch(s.endpoint, {
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        body,
        method: "POST",
        headers: {
          authorization: `vapid t=${jwt}, k=${this.keys!.publicKey}`,
          ttl: "86400",
          urgency: "high",
          // A push service keeps only the newest undelivered push of a topic: one per tag, never two tags sharing one.
          topic: pushTopic(note.tag),
          ...(body ? { "content-encoding": "aes128gcm", "content-type": "application/octet-stream" } : { "content-length": "0" }),
        },
      });
      // An encrypted subscription has no second, unauthenticated fetch by endpoint.
      if (keys && res.ok) this.store.db.query("DELETE FROM push_notes WHERE id = ?").run(noteId);
      if ((!apple && res.status === 404) || res.status === 410) {
        this.unsubscribe(s.endpoint);
        return "gone";
      }
      if (res.ok) {
        this.store.db.query("UPDATE push_subs SET last_ok_at = ? WHERE endpoint = ?").run(Date.now(), s.endpoint);
        return "sent";
      }
      // Don't log the endpoint (even its host is chosen by the subscriber) or raw service replies.
      const reason = await serviceReason(res);
      log.warn(`push failed: ${res.status}${reason ? " " + reason : ""}`);
      return res.status === 429 || res.status >= 500 ? "again" : "failed";
    } catch (e) {
      const error = e as { code?: string; cause?: { code?: string } };
      const reason = diagnostic(error?.code ?? error?.cause?.code ?? (e instanceof Error ? e.message : ""));
      log.warn(`push failed to connect: ${reason || "network error"}`);
      return "again";
    }
  }

  /** Another try a little later, as long as the device hasn't taken the note meanwhile (it opened the app, or a later push woke it). */
  private again(s: Subscription, note: PushPayload, noteId: number, n: number) {
    const wait = Push.retryMs[n];
    if (wait === undefined) return;
    const timer = setTimeout(async () => {
      this.retries.delete(timer);
      const waiting = this.store.db.query("SELECT 1 FROM push_notes WHERE id = ? AND taken_at IS NULL").get(noteId);
      if (!waiting) return;
      const went = await this.post(s, note, noteId).catch(() => "failed" as const);
      if (went === "again") this.again(s, note, noteId, n + 1);
    }, wait);
    timer.unref?.();
    this.retries.add(timer);
  }

  /** No more tries (the hub is stopping, or a test is done). */
  stopRetries() {
    this.work.stop();
    for (const device of this.waiting.values()) for (const finish of device.values()) finish("cancel");
    for (const t of this.retries) clearTimeout(t);
    this.retries.clear();
  }

  private async jwt(aud: string): Promise<string> {
    const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
    const head = enc({ typ: "JWT", alg: "ES256" });
    const url = this.contact()?.trim().replace(/\/+$/, "");
    const sub = url && /^https:\/\/[^/\s]+/.test(url) ? url : "mailto:hub@crosstalk.invalid";
    const body = enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub });
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.signingKey!, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64url(sig)}`;
  }
}

/** Push services sometimes echo a capability URL or an authorization header alongside
 * the error. Keep a short explanation only, never a URL, credential, or additional fields. */
function diagnostic(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.split(/[\r\n<>{}\[\]]|\b(?:authorization|bearer|endpoint|secret|password|(?:access[_ -]?)?token)\s*[:= ]|\b(?:api[_ -]?)?key\s*[:=]|\b(?:vapid\s+)?[tk]\s*=/i, 1)[0]
    .replace(/\S*(?:[\/@?=]|\w\.\w|[\w-]{32})\S*/g, "")
    .replace(/[^\w .,:()'-]+/g, " ").trim().slice(0, 180);
}

async function serviceReason(res: Response): Promise<string> {
  // Read only the first chunk. The endpoint is untrusted and may return an arbitrary body.
  const reader = res.body?.getReader();
  if (!reader) return "";
  try {
    const chunk = (await reader.read()).value;
    if (!chunk) return "";
    const text = new TextDecoder().decode(chunk.subarray(0, 4096)).trim();
    if (!text.startsWith("{")) return diagnostic(text);
    const body = JSON.parse(text);
    return diagnostic(body.reason ?? body.error?.message ?? body.message ?? body.error_description ?? body.error);
  } catch {
    return "";
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** How long after it last listened an app still counts as one that shows notifications. */
const LISTENED_MS = 30 * 24 * 3600_000;

/** How long a notification waits for its device to come online and take it. */
const NOTE_TTL_MS = 24 * 3600_000;

/**
 * A tag as a push topic (at most 32 URL-safe characters): the same tag always gives the same topic, so a push service
 * holding a phone's pushes while it's offline replaces only an older push of that tag (a chat's "finished"), never
 * another notification (an approval) whose tag happened to start the same way.
 */
export function pushTopic(tag: string): string {
  return createHash("sha256").update(tag || "crosstalk").digest("base64url").slice(0, 32);
}
