// The Live Activity of an iPhone app: one small line on the Lock Screen and in the Dynamic Island, about the chats that
// were opened there while they worked. An app that's closed can't change it, so the hub does, through Apple. Apple reads
// what's sent, so it's only which chat (its id), whether it works or waits, and since when: the phone has its name.
import type { Member } from "@crosstalk/shared";
import type { ApplePush } from "./applePush";
import type { Store } from "./db";
import { logger } from "./util/log";

const log = logger("push");

/**
 * What the app draws (native/apple/Extensions/Common/ChatViews.swift, WorkActivity.ContentState). `since`: seconds since
 * 1970, 0 when nobody knows (a chat in the queue). `more`: the other chats that work or wait.
 */
export interface WorkState { room: string; agent: string; waiting: boolean; since: number; more: number }
type Following = { device_id: string; token: string; rooms: string; sent: string | null; sent_at: number };

const AT_WORK = ["thinking", "working", "queued"];
/** Said again before the phone takes what it shows for old news. */
const AGAIN_MS = 45 * 60_000;
const STALE_S = 90 * 60;
/** More chats than anyone opens on one phone while they all work. */
const MOST = 40;

export class WorkActivities {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private again: ReturnType<typeof setInterval> | undefined;
  /** A reply's end, its next turn and its queue come moments apart: they make one change. */
  settleMs = 2500;

  constructor(private store: Store, private apple: () => ApplePush | null) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS push_activities (
      device_id TEXT PRIMARY KEY,
      token TEXT NOT NULL,
      rooms TEXT NOT NULL,
      sent TEXT,
      sent_at INTEGER NOT NULL
    )`);
  }

  /** The app started its activity, opened another chat at work, or got a new token for it. */
  follow(deviceId: string, token: unknown, rooms: unknown): boolean {
    if (!this.apple() || !this.store.getDevice(deviceId)) return false;
    if (typeof token !== "string" || !/^(?:[a-fA-F0-9]{2}){16,256}$/.test(token) || !Array.isArray(rooms)) return false;
    const known = [...new Set(rooms.filter((r): r is string => typeof r === "string" && !!this.store.getRoom(r)))].slice(-MOST);
    if (!known.length) return false;
    this.store.db.query(`INSERT INTO push_activities (device_id, token, rooms, sent, sent_at) VALUES (?,?,?,NULL,?)
      ON CONFLICT (device_id) DO UPDATE SET token = excluded.token, rooms = excluded.rooms, sent = NULL, sent_at = excluded.sent_at`)
      .run(deviceId, token.toLowerCase(), JSON.stringify(known), Date.now());
    this.changed();
    return true;
  }

  unfollow(deviceId: string) {
    this.store.db.query("DELETE FROM push_activities WHERE device_id = ?").run(deviceId);
  }

  /** Something may have started, stopped or asked: what the phones show is looked at once it has settled. */
  changed() {
    if (this.timer || !this.any()) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tell();
    }, this.settleMs);
    this.timer.unref?.();
    if (this.again) return;
    this.again = setInterval(() => void this.tell(), 5 * 60_000);
    this.again.unref?.();
  }

  stop() {
    clearTimeout(this.timer);
    clearInterval(this.again);
    this.timer = this.again = undefined;
  }

  private any() {
    return !!this.store.db.query("SELECT 1 FROM push_activities LIMIT 1").get();
  }

  /** What these chats are doing: the one that waits for you first (the latest to ask), else the one longest at work. */
  state(rooms: readonly string[]): WorkState | null {
    const asked = this.store.listPendingApprovals();
    const running = new Map(this.store.unfinishedTurns().filter((t) => t.status === "running").map((t) => [t.memberId, t.startedAt ?? t.createdAt]));
    const found: { room: string; agent: string; waiting: boolean; at: number }[] = [];
    for (const room of rooms) {
      const members: Member[] = this.store.listMembers(room);
      if (!members.length) continue;
      const agent = members.length > 1 ? "group" : members[0].provider;
      const requests = asked.filter((a) => a.roomId === room);
      if (requests.length || members.some((m) => m.status === "approval")) {
        found.push({ room, agent, waiting: true, at: Math.max(0, ...requests.map((a) => a.createdAt)) });
      } else if (members.some((m) => AT_WORK.includes(m.status))) {
        const starts = members.flatMap((m) => running.get(m.id) ?? []);
        found.push({ room, agent, waiting: false, at: starts.length ? Math.min(...starts) : 0 });
      }
    }
    const from = (at: number) => at || Infinity;
    found.sort((a, b) => Number(b.waiting) - Number(a.waiting) || (a.waiting ? b.at - a.at : from(a.at) - from(b.at)) || 0);
    const [first] = found;
    return first ? { room: first.room, agent: first.agent, waiting: first.waiting, since: Math.floor(first.at / 1000), more: found.length - 1 } : null;
  }

  private async tell() {
    const apple = this.apple();
    if (!apple) return;
    const rows = this.store.db.query("SELECT p.* FROM push_activities p JOIN devices d ON d.id = p.device_id WHERE d.revoked = 0").all() as Following[];
    await Promise.all(rows.map(async (row) => {
      const state = this.state(JSON.parse(row.rooms) as string[]);
      const news = state && JSON.stringify(state);
      if (state && news === row.sent && Date.now() - row.sent_at < AGAIN_MS) return;
      try {
        const urgent = !state || state.waiting || (row.sent !== null && (JSON.parse(row.sent) as WorkState).waiting);
        const res = await apple.activity(row.token, state, STALE_S, urgent);
        // Over, or swiped away: the app starts another one when there's something to show.
        if (!state || res.status === 410 || res.status === 400) {
          this.store.db.query("DELETE FROM push_activities WHERE device_id = ? AND token = ?").run(row.device_id, row.token);
          if (res.status === 400) log.warn("A Live Activity was refused by Apple: it's no longer kept up to date.");
        } else if (res.ok) {
          this.store.db.query("UPDATE push_activities SET sent = ?, sent_at = ? WHERE device_id = ? AND token = ?").run(news, Date.now(), row.device_id, row.token);
        } else log.warn(`Live Activity push failed: ${res.status} ${(await res.text().catch(() => "")).replace(/[^\w ":{}]/g, "").slice(0, 80)}`);
      } catch (e) {
        log.warn(`Live Activity push didn't reach Apple: ${e instanceof Error ? e.message.slice(0, 80) : "network error"}`);
      }
    }));
    if (!this.any()) this.stop();
  }
}
