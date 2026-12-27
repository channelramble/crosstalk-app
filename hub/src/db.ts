import { Database } from "bun:sqlite";
import { resolve as resolvePath } from "node:path";
import { PROVIDER_INFO, memberAccount } from "@crosstalk/shared";
import type {
  Activity,
  ActivityKind,
  Approval,
  ChatOrigin,
  Device,
  Member,
  Message,
  MessageCopy,
  Room,
  Turn,
  UsageSnapshot,
  Provider,
  RoomActivity,
} from "@crosstalk/shared";
import { newsOf, type News } from "./engine/takeovers";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cwd TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'relay',
  lead_member_id TEXT,
  max_hops INTEGER NOT NULL DEFAULT 6,
  rounds INTEGER NOT NULL DEFAULT 1,
  parallel INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  group_chat INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  handle TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  role TEXT NOT NULL DEFAULT '',
  permission_mode TEXT NOT NULL DEFAULT 'ask',
  status TEXT NOT NULL DEFAULT 'idle',
  status_detail TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  session TEXT NOT NULL DEFAULT '{}',
  last_seen_seq INTEGER NOT NULL DEFAULT 0,
  roster_version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  UNIQUE(room_id, handle)
);

CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  author_kind TEXT NOT NULL,
  member_id TEXT,
  author_name TEXT NOT NULL,
  text TEXT NOT NULL,
  mentions TEXT NOT NULL DEFAULT '[]',
  turn_id TEXT,
  status TEXT NOT NULL DEFAULT 'done',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_room ON messages(room_id, seq);

CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  trigger_message_id TEXT,
  reply_message_id TEXT,
  hop INTEGER NOT NULL DEFAULT 0,
  chain_id TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  usage TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS turns_room ON turns(room_id, created_at);

CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activities_turn ON activities(turn_id, created_at);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  turn_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  decision TEXT,
  decided_by TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);

CREATE TABLE IF NOT EXISTS usage (
  provider TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_history (
  provider TEXT NOT NULL,
  ts INTEGER NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_history_p ON usage_history(provider, ts);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS pairing_codes (
  code_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One-agent chats (the app's conversations). local_id: the Claude Code session or Codex thread it continues;
-- sync: how much of that conversation's own history has already been brought into the chat.
CREATE TABLE IF NOT EXISTS chats (
  room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'web',
  local_id TEXT,
  sync TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

-- Messages kept in Bookmarks (bookmarks.ts). One goes with its message: unsent, rewound away, or with its chat.
CREATE TABLE IF NOT EXISTS bookmarks (
  message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
`;

/**
 * Room rows come with their chat (if any), so every room read carries it. A group chat (rooms.group_chat: kept on the
 * room, not in chats, so an older hub still sees a room there) is shown as its lead's kind of agent to older apps.
 */
const ROOM_SELECT = `SELECT r.*, c.provider AS chat_provider, c.origin AS chat_origin,
  CASE WHEN c.room_id IS NULL AND r.group_chat = 1 THEN COALESCE(
    (SELECT m.provider FROM members m WHERE m.id = r.lead_member_id),
    (SELECT m.provider FROM members m WHERE m.room_id = r.id ORDER BY m.position, m.created_at LIMIT 1),
    'claude') END AS group_provider
  FROM rooms r LEFT JOIN chats c ON c.room_id = r.id`;

const j = <T>(s: string | null, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

/* eslint-disable @typescript-eslint/no-explicit-any */
const toRoom = (r: any): Room => ({
  id: r.id,
  name: r.name,
  cwd: resolvePath(r.cwd),
  mode: r.mode,
  leadMemberId: r.lead_member_id,
  maxHops: r.max_hops,
  rounds: r.rounds,
  parallel: !!r.parallel,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  archived: !!r.archived,
  chat: r.chat_provider ? { provider: r.chat_provider, origin: r.chat_origin } : r.group_provider ? { provider: r.group_provider, origin: "web", group: true } : null,
  privateFromAgents: !!r.private_agents,
  ...(r.last_reply_at ? { lastReplyAt: r.last_reply_at } : {}),
  ...(r.read_at ? { readAt: r.read_at } : {}),
  ...(r.pinned_at ? { pinnedAt: r.pinned_at, pinOrder: r.pin_order ?? 0 } : {}),
});

const toMember = (r: any): Member => ({
  ...(typeof j<Record<string, unknown>>(r.session, {}).model === "string" ? { resolvedModel: j<Record<string, unknown>>(r.session, {}).model as string } : {}),
  id: r.id,
  roomId: r.room_id,
  handle: r.handle,
  provider: r.provider,
  model: r.model,
  role: r.role,
  permissionMode: r.permission_mode,
  ...(r.auto_accept_commands && r.provider === "codex" && r.permission_mode === "full" ? { autoAcceptCommands: true } : {}),
  status: r.status,
  statusDetail: r.status_detail,
  config: j(r.config, {}),
  createdAt: r.created_at,
  position: r.position,
  readSeq: r.last_seen_seq ?? 0,
  ...(r.wait ? { wait: j<Member["wait"]>(r.wait, null) } : {}),
  ...(r.held ? { held: j<Member["held"]>(r.held, null) } : {}),
});

const toMessage = (r: any): Message => ({
  id: r.id,
  roomId: r.room_id,
  authorKind: r.author_kind,
  memberId: r.member_id,
  authorName: r.author_name,
  text: r.text,
  mentions: j(r.mentions, []),
  turnId: r.turn_id,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  via: r.via ? j(r.via, null) : null,
  ...(r.copy ? { copy: j(r.copy, null) } : {}),
  ...(r.hidden_at ? { hiddenAt: r.hidden_at, ...(r.hidden_for ? { hiddenFor: j<string[]>(r.hidden_for, []) } : {}) } : {}),
  ...(r.send_id ? { sendId: r.send_id } : {}),
  ...(typeof r.seq === "number" ? { seq: r.seq } : {}),
});

const toTurn = (r: any): Turn => ({
  id: r.id,
  roomId: r.room_id,
  memberId: r.member_id,
  triggerMessageId: r.trigger_message_id,
  replyMessageId: r.reply_message_id,
  hop: r.hop,
  chainId: r.chain_id,
  origin: r.origin ?? null,
  status: r.status,
  error: r.error,
  usage: j(r.usage, null),
  createdAt: r.created_at,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  ...(r.wait ? { wait: j(r.wait, null) as Turn["wait"] } : {}),
  ...(r.continues ? { continues: j<string[]>(r.continues, []) } : {}),
});

const toActivity = (r: any): Activity => ({
  id: r.id,
  roomId: r.room_id,
  turnId: r.turn_id,
  memberId: r.member_id,
  kind: r.kind,
  title: r.title,
  detail: r.detail,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toApproval = (r: any): Approval => ({
  id: r.id,
  roomId: r.room_id,
  memberId: r.member_id,
  turnId: r.turn_id,
  kind: r.kind,
  title: r.title,
  detail: r.detail,
  status: r.status,
  decision: r.decision,
  decidedBy: r.decided_by,
  createdAt: r.created_at,
  decidedAt: r.decided_at,
  questions: r.questions ? JSON.parse(r.questions) : null,
  answers: r.answers ? JSON.parse(r.answers) : null,
  // Approvals saved before "Always allow" said what it allows have no wording: the app shows its plain button.
  ...(r.always !== null && r.always !== undefined ? { always: r.always === "" ? null : r.always } : {}),
  ...(r.delivery === "async" ? { delivery: "async" as const } : {}),
  ...(typeof r.auto_resolve_ms === "number" ? { autoResolveMs: r.auto_resolve_ms } : {}),
  ...(typeof r.auto_resolve_at === "number" ? { autoResolveAt: r.auto_resolve_at } : {}),
});

const toDevice = (r: any): Device => ({
  id: r.id,
  name: r.name,
  platform: r.platform,
  createdAt: r.created_at,
  lastSeenAt: r.last_seen_at,
  lastMessageAt: r.last_message_at ?? r.created_at,
  scope: r.scope === "peer" ? "peer" : "full",
  hubId: r.hub_id ?? null,
});

/** An agent's own conversation, put away while another agent (or account) answers in its chat (switchAgent.ts). */
export interface ParkedSession {
  id: number;
  memberId: string;
  provider: Provider;
  account: string;
  /** The member's session as it was (members.session): what its driver resumes. */
  session: Record<string, unknown>;
  /** The chat's messages up to this one (Message.seq) are in that conversation. */
  seenSeq: number;
  /**
   * What it last ran with: its model (`ran`: the one that answered, by name) and settings, about how much its conversation
   * held (`context`, tokens), and which of the agent's own apps it came from (ChatInfo.origin).
   */
  settings: { model?: string | null; ran?: string | null; config?: Record<string, unknown>; context?: number | null; origin?: ChatOrigin };
  parkedAt: number;
}

/** A step as another agent is told of it: its title, and its detail's start and end. */
export interface StepExcerpt {
  id: string;
  kind: ActivityKind;
  title: string;
  status: Activity["status"];
  at: number;
  /** The whole detail's length. */
  length: number;
  head: string;
  tail: string;
}

export class Store {
  readonly db: Database;

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true });
    // Another program may be writing to this file at the same moment (`crosstalk-hub pair` beside the running hub):
    // a write waits up to a few seconds for the other one's to end, instead of failing at once with "database is locked".
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec(SCHEMA);
    this.migrate();
  }

  /** Small additive migrations for databases created by older hubs. */
  private migrate() {
    const cols = (this.db.query("PRAGMA table_info(turns)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("provider")) {
      // Which kind of agent took each turn, kept even after that agent is removed from the room (room icons).
      this.db.exec("ALTER TABLE turns ADD COLUMN provider TEXT");
      this.db.exec("UPDATE turns SET provider = (SELECT provider FROM members WHERE members.id = turns.member_id) WHERE provider IS NULL");
    }
    // Why each turn was queued (human, loop, mention): decides whether a reviewer's reply continues the loop.
    if (!cols.includes("origin")) this.db.exec("ALTER TABLE turns ADD COLUMN origin TEXT");
    // A reply waiting for a usage limit to reset (Turn.wait, status "waiting"): kept here, so it still carries on
    // after a restart, a deploy or a reboot.
    if (!cols.includes("wait")) this.db.exec("ALTER TABLE turns ADD COLUMN wait TEXT");
    // The turns whose work a turn takes up again (Turn.continues): it's hidden from other models when they are.
    if (!cols.includes("continues")) this.db.exec("ALTER TABLE turns ADD COLUMN continues TEXT");
    // What a turn told its agent that it wasn't waiting for (News: a helper's report), for when that turn is taken back.
    if (!cols.includes("news")) this.db.exec("ALTER TABLE turns ADD COLUMN news TEXT");
    const memberCols = (this.db.query("PRAGMA table_info(members)").all() as { name: string }[]).map((c) => c.name);
    // Replies that were still being written when an agent last read the chat: delivered once they're finished.
    if (!memberCols.includes("pending_seen")) this.db.exec("ALTER TABLE members ADD COLUMN pending_seen TEXT NOT NULL DEFAULT '[]'");
    // The usage limit an agent waits for (Member.wait), so its chats say when it comes back in the reader's own clock.
    if (!memberCols.includes("wait")) this.db.exec("ALTER TABLE members ADD COLUMN wait TEXT");
    if (!memberCols.includes("auto_accept_commands")) this.db.exec("ALTER TABLE members ADD COLUMN auto_accept_commands INTEGER NOT NULL DEFAULT 0");
    // Settings that wait for an agent's reply or helpers to finish (Member.held): only while its process runs.
    if (!memberCols.includes("held")) this.db.exec("ALTER TABLE members ADD COLUMN held TEXT");
    // Questions an agent asks you, and your answers (JSON).
    const approvalCols = (this.db.query("PRAGMA table_info(approvals)").all() as { name: string }[]).map((c) => c.name);
    if (!approvalCols.includes("questions")) this.db.exec("ALTER TABLE approvals ADD COLUMN questions TEXT");
    if (!approvalCols.includes("answers")) this.db.exec("ALTER TABLE approvals ADD COLUMN answers TEXT");
    // What "Always allow" allows, in words ("" when it can only be allowed once; NULL when not said).
    if (!approvalCols.includes("always")) this.db.exec("ALTER TABLE approvals ADD COLUMN always TEXT");
    // Questions the agent didn't wait for ("async", Approval.delivery), and for one it doesn't need, how long it waits
    // once a device shows it and when it goes on without you (Approval.autoResolveMs, autoResolveAt).
    if (!approvalCols.includes("delivery")) this.db.exec("ALTER TABLE approvals ADD COLUMN delivery TEXT");
    if (!approvalCols.includes("auto_resolve_at")) this.db.exec("ALTER TABLE approvals ADD COLUMN auto_resolve_at INTEGER");
    if (!approvalCols.includes("auto_resolve_ms")) this.db.exec("ALTER TABLE approvals ADD COLUMN auto_resolve_ms INTEGER");
    // Sign-ins of other machines' hubs ("peer": only what their agents need), and the codes that make them.
    const deviceCols = (this.db.query("PRAGMA table_info(devices)").all() as { name: string }[]).map((c) => c.name);
    if (!deviceCols.includes("scope")) this.db.exec("ALTER TABLE devices ADD COLUMN scope TEXT NOT NULL DEFAULT 'full'");
    if (!deviceCols.includes("hub_id")) this.db.exec("ALTER TABLE devices ADD COLUMN hub_id TEXT");
    // When a device last said something to an agent (auth.ts signs out a person's device that says nothing for a
    // month). Devices from before this start counting now, so an update signs nobody out by itself.
    if (!deviceCols.includes("last_message_at")) {
      this.db.exec("ALTER TABLE devices ADD COLUMN last_message_at INTEGER");
      this.db.query("UPDATE devices SET last_message_at = ?").run(Date.now());
    }
    // Why a sign-in ended, when Crosstalk ended it by itself ("idle"): the device is told, once.
    if (!deviceCols.includes("revoked_why")) this.db.exec("ALTER TABLE devices ADD COLUMN revoked_why TEXT");
    const codeCols = (this.db.query("PRAGMA table_info(pairing_codes)").all() as { name: string }[]).map((c) => c.name);
    if (!codeCols.includes("scope")) this.db.exec("ALTER TABLE pairing_codes ADD COLUMN scope TEXT NOT NULL DEFAULT 'full'");
    if (!codeCols.includes("hub_id")) this.db.exec("ALTER TABLE pairing_codes ADD COLUMN hub_id TEXT");
    // "hub": a code made for linking a machine (auth.ts).
    if (!codeCols.includes("kind")) this.db.exec("ALTER TABLE pairing_codes ADD COLUMN kind TEXT");
    // Messages from other chats' agents (where they came from, JSON), and chats kept away from other agents.
    const messageCols = (this.db.query("PRAGMA table_info(messages)").all() as { name: string }[]).map((c) => c.name);
    if (!messageCols.includes("via")) this.db.exec("ALTER TABLE messages ADD COLUMN via TEXT");
    // A duplicated chat's lines and copied replies (where they link to, who wrote them; JSON).
    if (!messageCols.includes("copy")) this.db.exec("ALTER TABLE messages ADD COLUMN copy TEXT");
    // Since when the person keeps it from the chat's other models (Message.hiddenAt); null: they may read it.
    if (!messageCols.includes("hidden_at")) this.db.exec("ALTER TABLE messages ADD COLUMN hidden_at INTEGER");
    if (!messageCols.includes("hidden_for")) this.db.exec("ALTER TABLE messages ADD COLUMN hidden_for TEXT");
    // The id the app sent it with (Message.sendId): once in a chat.
    if (!messageCols.includes("send_id")) this.db.exec("ALTER TABLE messages ADD COLUMN send_id TEXT");
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS messages_send ON messages(room_id, send_id) WHERE send_id IS NOT NULL");
    const roomCols = (this.db.query("PRAGMA table_info(rooms)").all() as { name: string }[]).map((c) => c.name);
    if (!roomCols.includes("private_agents")) this.db.exec("ALTER TABLE rooms ADD COLUMN private_agents INTEGER NOT NULL DEFAULT 0");
    // When an agent's reply last ended in each room, and up to when the user has read it (on any device).
    if (!roomCols.includes("last_reply_at")) this.db.exec("ALTER TABLE rooms ADD COLUMN last_reply_at INTEGER");
    if (!roomCols.includes("read_at")) {
      this.db.exec("ALTER TABLE rooms ADD COLUMN read_at INTEGER");
      // Rooms from before count as read up to their last activity: nothing looks unread the day this arrives.
      this.db.exec("UPDATE rooms SET read_at = updated_at");
    }
    // Chats pinned to the top of the list on every device (when; NULL: not pinned), and their place there (lowest
    // first). Pinning isn't activity: updated_at stays, so the recency list doesn't move.
    if (!roomCols.includes("pinned_at")) this.db.exec("ALTER TABLE rooms ADD COLUMN pinned_at INTEGER");
    if (!roomCols.includes("pin_order")) this.db.exec("ALTER TABLE rooms ADD COLUMN pin_order REAL");
    // Group chats: several agents in one chat. Every room that isn't a chat with one agent is one (the multi-agent
    // rooms from before them, with all their messages, agents and sessions), so it lists and opens like any chat.
    if (!roomCols.includes("group_chat")) this.db.exec("ALTER TABLE rooms ADD COLUMN group_chat INTEGER NOT NULL DEFAULT 0");
    this.foldRooms();
    // Conversations put away when a chat was switched to another agent or account (switchAgent.ts): each takes up its own
    // again when the chat is switched back. seen_seq: the chat's messages that conversation holds.
    this.db.exec(`CREATE TABLE IF NOT EXISTS parked_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      account TEXT NOT NULL,
      session TEXT NOT NULL,
      seen_seq INTEGER NOT NULL,
      settings TEXT NOT NULL DEFAULT '{}',
      parked_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS parked_sessions_member ON parked_sessions(member_id)`);
    // Messages between chats: what arrived here (to deduplicate and to tell which turn read it), and what agents here
    // sent (for their limits and for waiting on replies).
    this.db.exec(`CREATE TABLE IF NOT EXISTS xchat_in (
      request_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL UNIQUE,
      room_id TEXT NOT NULL,
      from_hub TEXT NOT NULL,
      kind TEXT NOT NULL,
      turn_id TEXT,
      created_at INTEGER NOT NULL
    )`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS xchat_out (
      message_id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL,
      room_id TEXT NOT NULL,
      anchor_id TEXT NOT NULL,
      hub_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      chat_name TEXT NOT NULL,
      kind TEXT NOT NULL,
      request_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`);
  }

  close() {
    this.db.close();
  }

  // ---------- rooms ----------
  /**
   * Finished turns and output tokens per kind of agent, per room (most work first). Each turn records its kind of
   * agent, so agents that were since removed from a room still count.
   */
  roomActivity(roomId?: string): Record<string, RoomActivity[]> {
    const rows = this.db
      .query(
        `SELECT t.room_id AS roomId, t.provider AS provider, COUNT(*) AS turns,
                COALESCE(SUM(CAST(json_extract(t.usage, '$.outputTokens') AS INTEGER)), 0) AS outputTokens
         FROM turns t
         WHERE t.status = 'done' AND t.provider IS NOT NULL ${roomId ? "AND t.room_id = $room" : ""}
         GROUP BY t.room_id, t.provider`,
      )
      .all(roomId ? { room: roomId } : {}) as { roomId: string; provider: Provider; turns: number; outputTokens: number }[];
    const out: Record<string, RoomActivity[]> = {};
    // Turns by a kind of agent this hub no longer supports don't count (there's no icon to show for them).
    for (const r of rows) if (r.provider in PROVIDER_INFO) (out[r.roomId] ??= []).push({ provider: r.provider, turns: r.turns, outputTokens: r.outputTokens });
    for (const list of Object.values(out)) list.sort((a, b) => b.turns - a.turns || b.outputTokens - a.outputTokens);
    return out;
  }

  /**
   * One-time migration: the older modes (lead, relay) work like Off ("direct"), where the lead answers. Build & review
   * stays, and so does round-robin: a group chat where everyone answers in turn.
   */
  normalizeRoomModes() {
    this.db.query("UPDATE rooms SET mode = 'direct' WHERE mode NOT IN ('review','direct','roundrobin')").run();
  }

  /** Rooms that aren't chats with one agent become group chats (nothing else of theirs changes). Returns how many. */
  foldRooms(): number {
    return this.db.query("UPDATE rooms SET group_chat = 1 WHERE group_chat = 0 AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.room_id = rooms.id)").run().changes;
  }

  /** Texts of a room's messages that mention an upload, for working out which uploads are still in use. */
  uploadMentions(roomId: string): string[] {
    return (this.db.query("SELECT text FROM messages WHERE room_id = ? AND text LIKE '%/api/rooms/%'").all(roomId) as { text: string }[]).map((r) => r.text);
  }

  listRooms(): Room[] {
    return this.db.query(`${ROOM_SELECT} WHERE r.archived = 0 ORDER BY r.updated_at DESC`).all().map(toRoom);
  }
  getRoom(id: string): Room | null {
    const r = this.db.query(`${ROOM_SELECT} WHERE r.id = ?`).get(id);
    return r ? toRoom(r) : null;
  }

  // ---------- chats ----------
  insertChat(c: { roomId: string; provider: Provider; origin: ChatOrigin; localId: string | null }) {
    this.db
      .query("INSERT INTO chats (room_id, provider, origin, local_id, created_at) VALUES (?,?,?,?,?)")
      .run(c.roomId, c.provider, c.origin, c.localId, Date.now());
  }
  getChat(roomId: string): { roomId: string; provider: Provider; origin: ChatOrigin; localId: string | null; sync: Record<string, unknown> } | null {
    const r = this.db.query("SELECT * FROM chats WHERE room_id = ?").get(roomId) as any;
    return r ? { roomId: r.room_id, provider: r.provider, origin: r.origin, localId: r.local_id, sync: j(r.sync, {}) } : null;
  }
  setChatSync(roomId: string, sync: Record<string, unknown>) {
    this.db.query("UPDATE chats SET sync = ? WHERE room_id = ?").run(JSON.stringify(sync), roomId);
  }
  setChatLocalId(roomId: string, localId: string) {
    this.db.query("UPDATE chats SET local_id = ? WHERE room_id = ?").run(localId, roomId);
  }
  /**
   * The chat answers with another kind of agent now, in that agent's own conversation (`localId`; null: none that the
   * agent's own apps on this machine know). `origin`: where that conversation started.
   */
  setChatAgent(roomId: string, provider: Provider, localId: string | null, origin: ChatOrigin) {
    this.db.query("UPDATE chats SET provider = ?, local_id = ?, origin = ? WHERE room_id = ?").run(provider, localId, origin, roomId);
  }
  /** Chat room id for each local conversation (Claude session / Codex thread) a chat continues, for one agent. */
  chatsByLocalId(provider: Provider): Map<string, string> {
    const rows = this.db.query("SELECT room_id, local_id FROM chats WHERE provider = ? AND local_id IS NOT NULL").all(provider) as { room_id: string; local_id: string }[];
    return new Map(rows.map((r) => [r.local_id, r.room_id]));
  }
  insertRoom(r: Room) {
    this.db
      .query(
        `INSERT INTO rooms (id,name,cwd,mode,lead_member_id,max_hops,rounds,parallel,created_at,updated_at,archived,private_agents,group_chat)
         VALUES ($id,$name,$cwd,$mode,$lead,$maxHops,$rounds,$parallel,$createdAt,$updatedAt,$archived,$privateAgents,$group)`,
      )
      .run({
        id: r.id,
        name: r.name,
        cwd: r.cwd,
        mode: r.mode,
        lead: r.leadMemberId,
        maxHops: r.maxHops,
        rounds: r.rounds,
        parallel: r.parallel ? 1 : 0,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        archived: r.archived ? 1 : 0,
        privateAgents: r.privateFromAgents ? 1 : 0,
        group: r.chat?.group ? 1 : 0,
      });
  }
  updateRoom(id: string, patch: Partial<Room>): Room | null {
    const cur = this.getRoom(id);
    if (!cur) return null;
    const n: Room = { ...cur, ...patch, id, updatedAt: Date.now() };
    this.db
      .query(
        `UPDATE rooms SET name=$name, cwd=$cwd, mode=$mode, lead_member_id=$lead, max_hops=$maxHops, rounds=$rounds,
         parallel=$parallel, updated_at=$updatedAt, archived=$archived, private_agents=$privateAgents WHERE id=$id`,
      )
      .run({
        id,
        name: n.name,
        cwd: n.cwd,
        mode: n.mode,
        lead: n.leadMemberId,
        maxHops: n.maxHops,
        rounds: n.rounds,
        parallel: n.parallel ? 1 : 0,
        updatedAt: n.updatedAt,
        archived: n.archived ? 1 : 0,
        privateAgents: n.privateFromAgents ? 1 : 0,
      });
    return n;
  }
  touchRoom(id: string, at = Date.now()) {
    this.db.query("UPDATE rooms SET updated_at = ? WHERE id = ?").run(at, id);
  }
  /** An agent's reply just ended in a room. */
  noteReply(id: string, at = Date.now()) {
    this.db.query("UPDATE rooms SET last_reply_at = ? WHERE id = ?").run(at, id);
  }
  /** The user has read a room up to `at`: the later of that and what was already read is kept. */
  markRead(id: string, at: number): Room | null {
    this.db.query("UPDATE rooms SET read_at = MAX(COALESCE(read_at, 0), ?) WHERE id = ?").run(at, id);
    return this.getRoom(id);
  }
  /** Pins a room (when, and its place among the pinned) or unpins it (null). Never its updatedAt: that's activity. */
  setPin(id: string, pin: { at: number; order: number } | null): Room | null {
    this.db.query("UPDATE rooms SET pinned_at = ?, pin_order = ? WHERE id = ?").run(pin?.at ?? null, pin?.order ?? null, id);
    return this.getRoom(id);
  }
  /** The top place among this hub's pinned rooms (the lowest), or null when none is pinned. */
  topPinOrder(): number | null {
    const r = this.db.query("SELECT MIN(pin_order) AS top FROM rooms WHERE pinned_at IS NOT NULL AND archived = 0").get() as { top: number | null } | null;
    return r?.top ?? null;
  }
  deleteRoom(id: string) {
    this.db.query("DELETE FROM rooms WHERE id = ?").run(id);
  }

  // ---------- members ----------
  /** Members whose kind of agent isn't one of `known` (a kind this hub no longer supports). */
  membersOfUnknownKind(known: string[]): { id: string; roomId: string; handle: string; provider: string }[] {
    const rows = this.db.query("SELECT id, room_id, handle, provider FROM members").all() as { id: string; room_id: string; handle: string; provider: string }[];
    return rows.filter((r) => !known.includes(r.provider)).map((r) => ({ id: r.id, roomId: r.room_id, handle: r.handle, provider: r.provider }));
  }

  listMembers(roomId?: string): Member[] {
    const rows = roomId
      ? this.db.query("SELECT * FROM members WHERE room_id = ? ORDER BY position, created_at").all(roomId)
      : this.db
          .query(
            "SELECT m.* FROM members m JOIN rooms r ON r.id = m.room_id WHERE r.archived = 0 ORDER BY m.position, m.created_at",
          )
          .all();
    return rows.map(toMember);
  }
  getMember(id: string): Member | null {
    const r = this.db.query("SELECT * FROM members WHERE id = ?").get(id);
    return r ? toMember(r) : null;
  }
  insertMember(m: Member) {
    this.db
      .query(
        `INSERT INTO members (id,room_id,handle,provider,model,role,permission_mode,status,status_detail,config,created_at,position)
         VALUES ($id,$roomId,$handle,$provider,$model,$role,$pm,$status,$sd,$config,$createdAt,$position)`,
      )
      .run({
        id: m.id,
        roomId: m.roomId,
        handle: m.handle,
        provider: m.provider,
        model: m.model,
        role: m.role,
        pm: m.permissionMode,
        status: m.status,
        sd: m.statusDetail,
        config: JSON.stringify(m.config ?? {}),
        createdAt: m.createdAt,
        position: m.position,
      });
  }
  updateMember(id: string, patch: Partial<Member>): Member | null {
    const cur = this.getMember(id);
    if (!cur) return null;
    const n: Member = { ...cur, ...patch, id };
    // A permission, never part of config or a parked session. A copy starts with it off.
    if (n.provider !== "codex" || n.permissionMode !== "full" || memberAccount(cur) !== memberAccount(n)) delete n.autoAcceptCommands;
    this.db
      .query(
        `UPDATE members SET handle=$handle, model=$model, role=$role, permission_mode=$pm, auto_accept_commands=$accept, status=$status,
         status_detail=$sd, wait=$wait, held=$held, config=$config, position=$position WHERE id=$id`,
      )
      .run({
        id,
        handle: n.handle,
        model: n.model,
        role: n.role,
        pm: n.permissionMode,
        accept: n.autoAcceptCommands === true ? 1 : 0,
        status: n.status,
        sd: n.statusDetail,
        wait: n.wait ? JSON.stringify(n.wait) : null,
        held: n.held ? JSON.stringify(n.held) : null,
        config: JSON.stringify(n.config ?? {}),
        position: n.position,
      });
    return n;
  }
  /** Which kind of agent a member is: only a switch changes it (switchAgent.ts), never a member's own settings. */
  setMemberProvider(id: string, provider: Provider) {
    this.db.query("UPDATE members SET provider = ?, auto_accept_commands = CASE WHEN provider = ? THEN auto_accept_commands ELSE 0 END WHERE id = ?").run(provider, provider, id);
  }
  /** The person started this member's conversation afresh after the message at this place: what came before isn't its to know. */
  freshFrom(memberId: string): number {
    return Number(this.kvGet(`freshFrom:${memberId}`)) || 0;
  }
  setFreshFrom(memberId: string, seq: number) {
    this.kvSet(`freshFrom:${memberId}`, String(seq));
  }
  deleteMember(id: string) {
    this.kvDelete(`freshFrom:${id}`);
    this.db.query("DELETE FROM members WHERE id = ?").run(id);
  }
  getMemberSession<T = Record<string, unknown>>(id: string): T {
    const r = this.db.query("SELECT session FROM members WHERE id = ?").get(id) as { session: string } | null;
    return j(r?.session ?? null, {} as T);
  }
  setMemberSession(id: string, session: Record<string, unknown>) {
    this.db.query("UPDATE members SET session = ? WHERE id = ?").run(JSON.stringify(session), id);
  }
  /** What an agent has read: every message up to `seq`, except `pending` (replies that were still being written). */
  getLastSeen(id: string): { seq: number; rosterVersion: number; pending: number[] } {
    const r = this.db.query("SELECT last_seen_seq, roster_version, pending_seen FROM members WHERE id = ?").get(id) as any;
    return { seq: r?.last_seen_seq ?? 0, rosterVersion: r?.roster_version ?? 0, pending: j(r?.pending_seen, [] as number[]) };
  }
  setLastSeen(id: string, seq: number, rosterVersion: number, pending: number[] = []) {
    this.db.query("UPDATE members SET last_seen_seq = ?, roster_version = ?, pending_seen = ? WHERE id = ?").run(seq, rosterVersion, JSON.stringify(pending), id);
  }
  resetAllMemberStatus() {
    this.db.query("UPDATE members SET status = 'idle', status_detail = NULL, wait = NULL WHERE status != 'idle'").run();
    // Nothing waits for a process that a restart ended.
    this.db.query("UPDATE members SET held = NULL WHERE held IS NOT NULL").run();
  }

  // ---------- conversations put away by a switch (switchAgent.ts) ----------
  parkSession(p: Omit<ParkedSession, "id">): number {
    const r = this.db
      .query("INSERT INTO parked_sessions (member_id, provider, account, session, seen_seq, settings, parked_at) VALUES (?,?,?,?,?,?,?)")
      .run(p.memberId, p.provider, p.account, JSON.stringify(p.session), p.seenSeq, JSON.stringify(p.settings), p.parkedAt);
    return Number(r.lastInsertRowid);
  }
  /** The conversations put away for one member, newest first; without one, everybody's. */
  parkedSessions(memberId?: string): ParkedSession[] {
    const rows = memberId ? this.db.query("SELECT * FROM parked_sessions WHERE member_id = ? ORDER BY id DESC").all(memberId) : this.db.query("SELECT * FROM parked_sessions ORDER BY id DESC").all();
    return (rows as any[]).map((r) => ({ id: r.id, memberId: r.member_id, provider: r.provider, account: r.account, session: j(r.session, {}), seenSeq: r.seen_seq, settings: j(r.settings, {}), parkedAt: r.parked_at }));
  }
  unparkSession(id: number) {
    this.db.query("DELETE FROM parked_sessions WHERE id = ?").run(id);
  }
  setParkedSession(id: number, session: Record<string, unknown>) {
    this.db.query("UPDATE parked_sessions SET session = ? WHERE id = ?").run(JSON.stringify(session), id);
  }
  /** Drops those that hold the message at `fromSeq` or a later one (it was taken back); with 0, all of them. */
  dropParkedSessions(memberId: string, fromSeq = 0) {
    this.db.query("DELETE FROM parked_sessions WHERE member_id = ? AND seen_seq >= ?").run(memberId, fromSeq);
  }

  // ---------- messages ----------
  insertMessage(m: Message): number {
    const res = this.db
      .query(
        `INSERT INTO messages (id,room_id,author_kind,member_id,author_name,text,mentions,turn_id,status,created_at,updated_at,via,copy,hidden_at,hidden_for,send_id)
         VALUES ($id,$roomId,$ak,$memberId,$an,$text,$mentions,$turnId,$status,$createdAt,$updatedAt,$via,$copy,$hidden,$hiddenFor,$sendId)`,
      )
      .run({
        id: m.id,
        roomId: m.roomId,
        ak: m.authorKind,
        memberId: m.memberId,
        an: m.authorName,
        text: m.text,
        mentions: JSON.stringify(m.mentions),
        turnId: m.turnId,
        status: m.status,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
        via: m.via ? JSON.stringify(m.via) : null,
        copy: m.copy ? JSON.stringify(m.copy) : null,
        hidden: m.hiddenAt ?? null,
        hiddenFor: m.hiddenAt && m.hiddenFor ? JSON.stringify(m.hiddenFor) : null,
        sendId: m.sendId ?? null,
      });
    return Number(res.lastInsertRowid);
  }
  updateMessage(id: string, patch: Partial<Pick<Message, "text" | "status" | "mentions">>): Message | null {
    const cur = this.getMessage(id);
    if (!cur) return null;
    const n = { ...cur, ...patch, updatedAt: Date.now() };
    this.db
      .query("UPDATE messages SET text=$text, status=$status, mentions=$mentions, updated_at=$u WHERE id=$id")
      .run({ id, text: n.text, status: n.status, mentions: JSON.stringify(n.mentions), u: n.updatedAt });
    return n;
  }
  getMessage(id: string): Message | null {
    const r = this.db.query("SELECT * FROM messages WHERE id = ?").get(id);
    return r ? toMessage(r) : null;
  }
  /** The chat's message that was sent with this id (Message.sendId). */
  messageSentAs(roomId: string, sendId: string): Message | null {
    const r = this.db.query("SELECT * FROM messages WHERE room_id = ? AND send_id = ?").get(roomId, sendId);
    return r ? toMessage(r) : null;
  }
  /** A member's replies up to `upTo` that carry no name of their own were `copy`'s agent's (the chat was switched to another). Returns how many. */
  nameReplies(roomId: string, memberId: string, upTo: number, copy: MessageCopy): number {
    return this.db.query("UPDATE messages SET copy = ?, updated_at = ? WHERE room_id = ? AND member_id = ? AND author_kind = 'agent' AND copy IS NULL AND seq <= ?").run(JSON.stringify(copy), Date.now(), roomId, memberId, upTo).changes;
  }
  /** Keeps these messages from the chat's other models since `at`, or (null) shows them again. `saidTo`: Message.hiddenFor of each. */
  hideMessages(ids: string[], at: number | null, saidTo: (id: string) => string[] | null = () => null) {
    const now = Date.now();
    this.db.transaction(() => {
      for (const id of ids) {
        const to = at === null ? null : saidTo(id);
        this.db.query("UPDATE messages SET hidden_at = $at, hidden_for = $to, updated_at = $now WHERE id = $id").run({ at, to: to ? JSON.stringify(to) : null, now, id });
      }
    })();
  }
  /** What a chat keeps from its other models, in order. */
  hiddenMessages(roomId: string): (Message & { seq: number })[] {
    return this.db.query("SELECT * FROM messages WHERE room_id = ? AND hidden_at IS NOT NULL ORDER BY seq").all(roomId).map((r: any) => ({ ...toMessage(r), seq: r.seq }));
  }
  /** Imported chat titles can summarize the first prompt, even far back in the chat. */
  firstPromptHidden(roomId: string): boolean {
    const first = this.db.query("SELECT hidden_at FROM messages WHERE room_id = ? AND author_kind = 'human' ORDER BY seq LIMIT 1").get(roomId) as { hidden_at: number | null } | null;
    return !!first?.hidden_at;
  }
  /**
   * Where what a duplicated chat brought along ends (duplicate.ts), 0 in any other: at its last copied reply, which has no
   * turn here. By place, as copying and a first message of its own can happen in the same millisecond.
   */
  copiedThrough(roomId: string): number {
    const row = this.db
      .query(`SELECT MAX(seq) AS last FROM messages
              WHERE room_id = $room AND author_kind = 'agent' AND turn_id IS NULL
                AND (SELECT json_extract(copy, '$.kind') FROM messages WHERE room_id = $room ORDER BY seq LIMIT 1) = 'from'
                AND seq < COALESCE((SELECT MIN(seq) FROM messages WHERE room_id = $room AND turn_id IS NOT NULL), $end)`)
      .get({ room: roomId, end: this.maxSeq(roomId) + 1 }) as { last: number | null };
    return row.last ?? 0;
  }
  /** For "hide with its answers": include answers still being written and don't truncate the start of a long chat.
   * No message text is needed to follow the links. Of Crosstalk's own lines, those about a turn's work. */
  afterForHide(roomId: string, seq: number) {
    return this.db
      .query(`SELECT m.id, m.seq, m.author_kind, m.member_id, m.mentions, m.turn_id, m.hidden_at, t.chain_id, t.continues
              FROM messages m LEFT JOIN turns t ON t.id = m.turn_id
              WHERE m.room_id = ? AND m.seq > ? AND (m.author_kind != 'system' OR m.turn_id IS NOT NULL) ORDER BY m.seq`)
      .all(roomId, seq)
      .map((r: any) => ({
        id: r.id as string,
        seq: r.seq as number,
        roomId,
        authorKind: r.author_kind as Message["authorKind"],
        memberId: r.member_id as string | null,
        mentions: j<string[]>(r.mentions, []),
        turnId: r.turn_id as string | null,
        chainId: r.chain_id as string | null,
        continues: r.continues ? j<string[]>(r.continues, []) : [],
        hiddenAt: r.hidden_at as number | null,
      }));
  }
  /** The replies a turn wrote (several when a message came in while it worked), in order. */
  repliesOf(turnId: string): (Message & { seq: number })[] {
    return this.db.query("SELECT * FROM messages WHERE turn_id = ? AND author_kind = 'agent' ORDER BY seq").all(turnId).map((r: any) => ({ ...toMessage(r), seq: r.seq }));
  }
  /**
   * Replies in a chat that weren't written there: brought in from an agent's own app, or copied from another chat. Nothing
   * is known of what was done in them. `first`: the chat's first reply is one.
   */
  outsideReplies(roomId: string): { some: boolean; first: boolean } {
    const first = this.db.query("SELECT turn_id IS NULL AS outside FROM messages WHERE room_id = ? AND author_kind = 'agent' ORDER BY seq LIMIT 1").get(roomId) as { outside: number } | null;
    return { some: !!this.db.query("SELECT 1 FROM messages WHERE room_id = ? AND author_kind = 'agent' AND turn_id IS NULL LIMIT 1").get(roomId), first: !!first?.outside };
  }
  /** Removes a room's messages from `fromSeq` on (a rewind); returns their ids. */
  deleteMessagesFrom(roomId: string, fromSeq: number): string[] {
    const ids = (this.db.query("SELECT id FROM messages WHERE room_id = ? AND seq >= ?").all(roomId, fromSeq) as { id: string }[]).map((r) => r.id);
    this.db.query("DELETE FROM messages WHERE room_id = ? AND seq >= ?").run(roomId, fromSeq);
    return ids;
  }
  /**
   * Turns whose replies are gone from the chat (rewound or unsent), with their steps and answered approvals: nothing
   * shows them any more. Returns their ids.
   */
  deleteTurnsWithoutReplies(roomId: string): string[] {
    const ids = (
      this.db
        .query("SELECT id FROM turns t WHERE t.room_id = ? AND t.status NOT IN ('running', 'queued') AND t.reply_message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = t.reply_message_id)")
        .all(roomId) as { id: string }[]
    ).map((r) => r.id);
    for (const id of ids) {
      this.db.query("DELETE FROM activities WHERE turn_id = ?").run(id);
      this.db.query("DELETE FROM approvals WHERE turn_id = ? AND status != 'pending'").run(id);
      this.db.query("DELETE FROM turns WHERE id = ?").run(id);
    }
    return ids;
  }
  deleteMessage(id: string) {
    this.db.query("DELETE FROM messages WHERE id = ?").run(id);
  }
  messageSeq(id: string): number {
    const r = this.db.query("SELECT seq FROM messages WHERE id = ?").get(id) as { seq: number } | null;
    return r?.seq ?? 0;
  }
  /** The seq of an agent's newest reply before `beforeSeq` in a room, 0 when it has none. */
  lastReplySeq(roomId: string, memberId: string, beforeSeq: number): number {
    const r = this.db.query("SELECT MAX(seq) AS s FROM messages WHERE room_id = ? AND member_id = ? AND author_kind = 'agent' AND seq < ?").get(roomId, memberId, beforeSeq) as { s: number | null } | null;
    return r?.s ?? 0;
  }
  listMessages(roomId: string, opts: { beforeSeq?: number; limit?: number } = {}): (Message & { seq: number })[] {
    // Whole, and between 1 and 500: SQLite reads a negative LIMIT as none at all (the whole chat), and refuses NaN.
    const asked = opts.limit ?? 100;
    const limit = Number.isNaN(asked) ? 100 : Math.max(1, Math.min(Math.floor(asked), 500));
    const rows = opts.beforeSeq
      ? this.db
          .query("SELECT * FROM messages WHERE room_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?")
          .all(roomId, opts.beforeSeq, limit)
      : this.db.query("SELECT * FROM messages WHERE room_id = ? ORDER BY seq DESC LIMIT ?").all(roomId, limit);
    return rows.reverse().map((r: any) => ({ ...toMessage(r), seq: r.seq }));
  }
  /** The newest `limit` finished messages after `afterSeq`, oldest first. */
  messagesAfter(roomId: string, afterSeq: number, limit = 500): (Message & { seq: number })[] {
    return this.db
      .query("SELECT * FROM (SELECT * FROM messages WHERE room_id = ? AND seq > ? AND status != 'streaming' ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC")
      .all(roomId, afterSeq, limit)
      .map((r: any) => ({ ...toMessage(r), seq: r.seq }));
  }
  /** Whether anybody said anything after `afterSeq` (Crosstalk's own lines aside). */
  saidAfter(roomId: string, afterSeq: number): boolean {
    return !!this.db.query("SELECT 1 FROM messages WHERE room_id = ? AND seq > ? AND author_kind != 'system' LIMIT 1").get(roomId, afterSeq);
  }
  /** The newest message there was in a chat at a time (Message.seq); 0: none. */
  newestBy(roomId: string, at: number): number {
    return (this.db.query("SELECT MAX(seq) AS seq FROM messages WHERE room_id = ? AND created_at <= ?").get(roomId, at) as { seq: number | null }).seq ?? 0;
  }
  /** How many messages there are up to this one (Crosstalk's own lines aside). */
  saidUpTo(roomId: string, seq: number): number {
    return (this.db.query("SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND seq <= ? AND author_kind != 'system'").get(roomId, seq) as { n: number }).n;
  }
  countMessagesAfter(roomId: string, afterSeq: number): number {
    const r = this.db.query("SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND seq > ? AND status != 'streaming'").get(roomId, afterSeq) as { n: number };
    return r?.n ?? 0;
  }
  /** Instructions after `afterSeq`, however many other messages came since: the human's, and those that @mention `memberId`. */
  instructionsAfter(roomId: string, afterSeq: number, memberId: string): (Message & { seq: number })[] {
    return this.db
      .query(
        `SELECT * FROM messages WHERE room_id = ? AND seq > ? AND status != 'streaming'
           AND (author_kind = 'human' OR EXISTS (SELECT 1 FROM json_each(messages.mentions) WHERE value = ?)) ORDER BY seq ASC`,
      )
      .all(roomId, afterSeq, memberId)
      .map((r: any) => ({ ...toMessage(r), seq: r.seq }));
  }
  /** Finished messages among `seqs` (replies that were still streaming when an agent last read the chat). */
  messagesBySeq(roomId: string, seqs: number[]): (Message & { seq: number })[] {
    if (!seqs.length) return [];
    return this.db
      .query(`SELECT * FROM messages WHERE room_id = ? AND seq IN (${seqs.map(() => "?").join(",")}) AND status != 'streaming' ORDER BY seq ASC`)
      .all(roomId, ...seqs)
      .map((r: any) => ({ ...toMessage(r), seq: r.seq }));
  }
  /** Seqs of other agents' replies that are still being written. */
  streamingSeqs(roomId: string, exceptMemberId: string): number[] {
    return (this.db.query("SELECT seq FROM messages WHERE room_id = ? AND status = 'streaming' AND (member_id IS NULL OR member_id != ?)").all(roomId, exceptMemberId) as { seq: number }[]).map((r) => r.seq);
  }
  /** Finished review-loop turns by one agent in a chain (review rounds). */
  countLoopTurns(chainId: string, memberId: string): number {
    const r = this.db.query("SELECT COUNT(*) AS n FROM turns WHERE chain_id = ? AND member_id = ? AND origin = 'loop' AND status = 'done'").get(chainId, memberId) as { n: number };
    return r?.n ?? 0;
  }
  maxSeq(roomId: string): number {
    const r = this.db.query("SELECT MAX(seq) AS s FROM messages WHERE room_id = ?").get(roomId) as { s: number | null };
    return r?.s ?? 0;
  }
  markStreamingStopped() {
    this.db.query("UPDATE messages SET status = 'stopped' WHERE status = 'streaming'").run();
  }

  // ---------- turns ----------
  insertTurn(t: Turn) {
    this.db
      .query(
        `INSERT INTO turns (id,room_id,member_id,trigger_message_id,reply_message_id,hop,chain_id,status,error,usage,created_at,started_at,ended_at,provider,origin,continues)
         VALUES ($id,$roomId,$memberId,$trig,$reply,$hop,$chain,$status,$error,$usage,$createdAt,$startedAt,$endedAt,(SELECT provider FROM members WHERE id = $memberId),$origin,$continues)`,
      )
      .run({
        id: t.id,
        roomId: t.roomId,
        memberId: t.memberId,
        trig: t.triggerMessageId,
        reply: t.replyMessageId,
        hop: t.hop,
        chain: t.chainId,
        origin: t.origin ?? null,
        continues: t.continues?.length ? JSON.stringify(t.continues) : null,
        status: t.status,
        error: t.error,
        usage: t.usage ? JSON.stringify(t.usage) : null,
        createdAt: t.createdAt,
        startedAt: t.startedAt,
        endedAt: t.endedAt,
      });
  }
  updateTurn(id: string, patch: Partial<Turn>): Turn | null {
    const cur = this.getTurn(id);
    if (!cur) return null;
    const n = { ...cur, ...patch };
    this.db
      .query(
        `UPDATE turns SET reply_message_id=$reply, status=$status, error=$error, usage=$usage, started_at=$s, ended_at=$e,
         trigger_message_id=$trigger, hop=$hop, chain_id=$chain, origin=$origin, wait=$wait, continues=$continues WHERE id=$id`,
      )
      .run({
        id,
        trigger: n.triggerMessageId,
        hop: n.hop,
        chain: n.chainId,
        origin: n.origin ?? null,
        reply: n.replyMessageId,
        status: n.status,
        error: n.error,
        usage: n.usage ? JSON.stringify(n.usage) : null,
        wait: n.wait ? JSON.stringify(n.wait) : null,
        continues: n.continues?.length ? JSON.stringify(n.continues) : null,
        s: n.startedAt,
        e: n.endedAt,
      });
    return n;
  }
  /** Notes with a turn what it told its agent (News), once a reply has gone on from that. */
  noteNews(turnId: string, news: News[]) {
    const r = this.db.query("SELECT news FROM turns WHERE id = ?").get(turnId) as { news: string | null } | null;
    this.db.query("UPDATE turns SET news = ? WHERE id = ?").run(JSON.stringify([...newsOf(j(r?.news ?? null, [])), ...news]), turnId);
  }
  /** What a member's turns with replies after the message at `seq` had told it (News.read), taken off them. */
  takeNews(memberId: string, seq: number): News[] {
    const rows = this.db
      .query("SELECT id, news FROM turns t WHERE member_id = ? AND news IS NOT NULL AND (SELECT MIN(seq) FROM messages WHERE turn_id = t.id AND author_kind = 'agent') > ? ORDER BY started_at, rowid")
      .all(memberId, seq) as { id: string; news: string }[];
    for (const r of rows) this.db.query("UPDATE turns SET news = NULL WHERE id = ?").run(r.id);
    return rows.flatMap((r) => newsOf(j(r.news, [])).map((n) => ({ ...n, read: r.id })));
  }
  /** Replies waiting for a usage limit to reset: picked up again when the hub starts (Engine.checkWaits). */
  waitingTurns(): Turn[] {
    return (this.db.query("SELECT * FROM turns WHERE status = 'waiting' ORDER BY created_at").all() as any[]).map(toTurn);
  }
  getTurn(id: string): Turn | null {
    const r = this.db.query("SELECT * FROM turns WHERE id = ?").get(id);
    return r ? toTurn(r) : null;
  }
  listTurns(roomId: string, limit = 200): Turn[] {
    return this.db
      .query("SELECT * FROM turns WHERE room_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(roomId, limit)
      .reverse()
      .map(toTurn);
  }
  /**
   * A member's newest turn that ran and has ended (done, failed or stopped), if any. A turn that waited and was dropped
   * before it started (its message went into the running reply, Take back removed it) never ran: it's left
   * out, though it was made after the reply that was running.
   */
  /** About how many tokens a member's conversation held at its last reply that said (only replies by the kind of agent it is now), or null. */
  contextHeld(memberId: string): number | null {
    const r = this.db
      .query(
        `SELECT json_extract(usage, '$.contextTokens') AS n FROM turns
         WHERE member_id = $id AND usage IS NOT NULL AND provider = (SELECT provider FROM members WHERE id = $id) AND started_at IS NOT NULL
         ORDER BY started_at DESC, rowid DESC LIMIT 20`,
      )
      .all({ id: memberId }) as { n: number | null }[];
    return r.find((x) => typeof x.n === "number" && x.n > 0)?.n ?? null;
  }
  lastEndedTurn(memberId: string): Turn | null {
    const r = this.db
      .query("SELECT * FROM turns WHERE member_id = ? AND status IN ('done','error','stopped') AND started_at IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1")
      .get(memberId);
    return r ? toTurn(r) : null;
  }
  /** The turn a member was on at a time, or had been on last by then. */
  turnAt(memberId: string, at: number): string | null {
    return (this.db.query("SELECT id FROM turns WHERE member_id = ? AND started_at <= ? ORDER BY started_at DESC, rowid DESC LIMIT 1").get(memberId, at) as { id: string } | null)?.id ?? null;
  }
  /** The turns that answered (or tried to answer) one message. */
  turnsFor(messageId: string): Turn[] {
    return (this.db.query("SELECT * FROM turns WHERE trigger_message_id = ? ORDER BY created_at").all(messageId) as any[]).map(toTurn);
  }
  /** Turns that were queued or running when the hub stopped (a restart, or a crash). */
  unfinishedTurns(): Turn[] {
    return (this.db.query("SELECT * FROM turns WHERE status IN ('queued','running') ORDER BY created_at").all() as any[]).map(toTurn);
  }
  failUnfinishedTurns() {
    this.db
      .query("UPDATE turns SET status = 'stopped', error = 'Crosstalk restarted', ended_at = ? WHERE status IN ('queued','running')")
      .run(Date.now());
  }
  roomTokenTotals(roomId: string): { inputTokens: number; outputTokens: number; costUsd: number } {
    const rows = this.db.query("SELECT usage FROM turns WHERE room_id = ? AND usage IS NOT NULL").all(roomId) as any[];
    let inputTokens = 0,
      outputTokens = 0,
      costUsd = 0;
    for (const r of rows) {
      const u = j<any>(r.usage, null);
      if (!u) continue;
      inputTokens += u.inputTokens || 0;
      outputTokens += u.outputTokens || 0;
      costUsd += u.costUsd || 0;
    }
    return { inputTokens, outputTokens, costUsd };
  }

  // ---------- activities ----------
  upsertActivity(a: Activity) {
    this.db
      .query(
        `INSERT INTO activities (id,room_id,turn_id,member_id,kind,title,detail,status,created_at,updated_at)
         VALUES ($id,$roomId,$turnId,$memberId,$kind,$title,$detail,$status,$createdAt,$updatedAt)
         ON CONFLICT(id) DO UPDATE SET kind=$kind, title=$title, detail=$detail, status=$status, updated_at=$updatedAt`,
      )
      .run({ id: a.id, roomId: a.roomId, turnId: a.turnId, memberId: a.memberId, kind: a.kind, title: a.title, detail: a.detail, status: a.status, createdAt: a.createdAt, updatedAt: a.updatedAt });
  }
  getActivity(id: string): Activity | null {
    const r = this.db.query("SELECT * FROM activities WHERE id = ?").get(id);
    return r ? toActivity(r) : null;
  }
  listActivities(roomId: string, turnIds: string[]): Activity[] {
    if (!turnIds.length) return [];
    const placeholders = turnIds.map(() => "?").join(",");
    return this.db
      .query(`SELECT * FROM activities WHERE room_id = ? AND turn_id IN (${placeholders}) ORDER BY created_at`)
      .all(roomId, ...turnIds)
      .map(toActivity);
  }

  /** A turn's steps with only the start and end of their details (`head` and `tail` characters), for telling another agent of them. */
  turnSteps(turnId: string, head = 0, tail = 0): StepExcerpt[] {
    return this.db
      .query(
        `SELECT id, kind, title, status, created_at AS at, length(detail) AS length, substr(detail, 1, $head) AS head,
           CASE WHEN $tail > 0 AND length(detail) > $head THEN substr(detail, -MIN($tail, length(detail) - $head)) ELSE '' END AS tail
         FROM activities WHERE turn_id = $turn ORDER BY created_at, rowid`,
      )
      .all({ turn: turnId, head, tail }) as StepExcerpt[];
  }
  /** One step's detail, the same way. */
  stepExcerpt(id: string, head: number, tail: number): { head: string; tail: string; length: number } | null {
    return this.db
      .query(
        `SELECT length(detail) AS length, substr(detail, 1, $head) AS head,
           CASE WHEN $tail > 0 AND length(detail) > $head THEN substr(detail, -MIN($tail, length(detail) - $head)) ELSE '' END AS tail
         FROM activities WHERE id = $id`,
      )
      .get({ id, head, tail }) as { head: string; tail: string; length: number } | null;
  }

  // ---------- approvals ----------
  insertApproval(a: Approval) {
    this.db
      .query(
        `INSERT INTO approvals (id,room_id,member_id,turn_id,kind,title,detail,status,decision,decided_by,created_at,decided_at,questions,answers,always,delivery,auto_resolve_ms,auto_resolve_at)
         VALUES ($id,$roomId,$memberId,$turnId,$kind,$title,$detail,$status,$decision,$decidedBy,$createdAt,$decidedAt,$questions,$answers,$always,$delivery,$autoResolveMs,$autoResolveAt)`,
      )
      .run({ id: a.id, roomId: a.roomId, memberId: a.memberId, turnId: a.turnId, kind: a.kind, title: a.title, detail: a.detail, status: a.status, decision: a.decision, decidedBy: a.decidedBy, createdAt: a.createdAt, decidedAt: a.decidedAt, questions: a.questions ? JSON.stringify(a.questions) : null, answers: a.answers ? JSON.stringify(a.answers) : null, always: a.always === undefined ? null : a.always ?? "", delivery: a.delivery ?? null, autoResolveMs: a.autoResolveMs ?? null, autoResolveAt: a.autoResolveAt ?? null });
  }
  updateApproval(id: string, patch: Partial<Approval>): Approval | null {
    const cur = this.getApproval(id);
    if (!cur) return null;
    const n = { ...cur, ...patch };
    this.db
      .query("UPDATE approvals SET status=$status, decision=$decision, decided_by=$by, decided_at=$at, answers=$answers, auto_resolve_ms=$autoResolveMs, auto_resolve_at=$autoResolveAt WHERE id=$id")
      .run({ id, status: n.status, decision: n.decision, by: n.decidedBy, at: n.decidedAt, answers: n.answers ? JSON.stringify(n.answers) : null, autoResolveMs: n.autoResolveMs ?? null, autoResolveAt: n.autoResolveAt ?? null });
    return n;
  }
  getApproval(id: string): Approval | null {
    const r = this.db.query("SELECT * FROM approvals WHERE id = ?").get(id);
    return r ? toApproval(r) : null;
  }
  listPendingApprovals(): Approval[] {
    return this.db.query("SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at").all().map(toApproval);
  }
  listApprovals(roomId: string, limit = 100): Approval[] {
    return this.db
      .query("SELECT * FROM approvals WHERE room_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(roomId, limit)
      .reverse()
      .map(toApproval);
  }
  /** What an agent asked the user in a room, and what they said no to, oldest first: decisions another agent has to know. */
  decisionsIn(roomId: string): Approval[] {
    return this.db.query("SELECT * FROM approvals WHERE room_id = ? AND (kind = 'question' OR status = 'denied') ORDER BY created_at").all(roomId).map(toApproval);
  }
  /**
   * A restart: what the agents were waiting for goes, except questions they didn't wait for (Approval.delivery
   * "async"), which are answered with a message whenever.
   */
  expirePendingApprovals() {
    this.db.query("UPDATE approvals SET status = 'expired', decided_at = ? WHERE status = 'pending' AND delivery IS NOT 'async'").run(Date.now());
  }

  // ---------- usage ----------
  setUsage(u: UsageSnapshot) {
    // Keyed per account: the default account keeps the plain provider key, so existing data stays where it was.
    const key = usageKey(u.provider, u.accountId);
    this.db
      .query(
        "INSERT INTO usage (provider,json,updated_at) VALUES (?,?,?) ON CONFLICT(provider) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at",
      )
      .run(key, JSON.stringify(u), u.updatedAt);
    // Keep a coarse history (one point per account per 10 minutes) for the chart.
    const last = this.db
      .query("SELECT ts, json FROM usage_history WHERE provider = ? ORDER BY ts DESC, rowid DESC LIMIT 1")
      .get(key) as { ts: number; json: string } | null;
    // Somebody else signed in to the same account should get their first point immediately.
    const prior: UsageSnapshot | null = last ? JSON.parse(last.json) : null;
    if (!last || u.updatedAt - last.ts > 10 * 60_000 || (prior && (prior.account !== u.account || prior.plan !== u.plan))) {
      this.db.query("INSERT INTO usage_history (provider, ts, json) VALUES (?,?,?)").run(key, u.updatedAt, JSON.stringify(u));
    }
  }
  /** Usage for one account (the default account when `accountId` is missing). */
  getUsage(provider: Provider, accountId?: string): UsageSnapshot | undefined {
    const r = this.db.query("SELECT json FROM usage WHERE provider = ?").get(usageKey(provider, accountId)) as { json: string } | null;
    return r ? JSON.parse(r.json) : undefined;
  }
  deleteUsage(provider: Provider, accountId: string) {
    this.db.query("DELETE FROM usage WHERE provider = ?").run(usageKey(provider, accountId));
  }
  listUsage(): UsageSnapshot[] {
    return (this.db.query("SELECT json FROM usage").all() as any[]).map((r) => JSON.parse(r.json));
  }
  usageHistory(provider: Provider, sinceMs: number, accountId?: string): UsageSnapshot[] {
    const current = this.getUsage(provider, accountId);
    if (!current) return [];
    const rows = this.db.query("SELECT json FROM usage_history WHERE provider = ? AND ts >= ? ORDER BY ts").all(usageKey(provider, accountId), sinceMs) as { json: string }[];
    // Keep historical measurements, but don't show a previous login's on this one's chart.
    return rows.map((r): UsageSnapshot => JSON.parse(r.json)).filter((u) => u.account === current.account);
  }

  // ---------- devices & pairing ----------
  insertDevice(d: Device, tokenHash: string) {
    this.db
      .query("INSERT INTO devices (id,name,platform,token_hash,created_at,last_seen_at,scope,hub_id,last_message_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(d.id, d.name, d.platform, tokenHash, d.createdAt, d.lastSeenAt, d.scope === "peer" ? "peer" : "full", d.hubId ?? null, d.lastMessageAt ?? d.createdAt);
  }
  getDevice(id: string): Device | null {
    const r = this.db.query("SELECT * FROM devices WHERE id = ? AND revoked = 0").get(id);
    return r ? toDevice(r) : null;
  }
  /** Ties a sign-in to the machine (hub) it belongs to. */
  setDeviceHub(id: string, hubId: string | null) {
    this.db.query("UPDATE devices SET hub_id = ? WHERE id = ?").run(hubId, id);
  }
  /** Every sign-in that belongs to a machine's hub. */
  devicesOfHub(hubId: string): Device[] {
    return this.db.query("SELECT * FROM devices WHERE hub_id = ? AND revoked = 0").all(hubId).map(toDevice);
  }
  deviceByTokenHash(hash: string): Device | null {
    const r = this.db.query("SELECT * FROM devices WHERE token_hash = ? AND revoked = 0").get(hash);
    return r ? toDevice(r) : null;
  }
  listDevices(): Device[] {
    return this.db.query("SELECT * FROM devices WHERE revoked = 0 ORDER BY created_at").all().map(toDevice);
  }
  touchDevice(id: string) {
    this.db.query("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(Date.now(), id);
  }
  revokeDevice(id: string, why: string | null = null) {
    this.db.query("UPDATE devices SET revoked = 1, revoked_why = ? WHERE id = ?").run(why, id);
  }
  /** The device said something to an agent just now. */
  deviceSpoke(id: string, at = Date.now()) {
    this.db.query("UPDATE devices SET last_message_at = ? WHERE id = ?").run(at, id);
  }
  /** People's devices (not linked machines) that have said nothing since `before`. */
  idleDevices(before: number): Device[] {
    // People's devices only: a linked machine's sign-in (limited or full) sends no messages of its own and stays.
    return this.db
      .query("SELECT * FROM devices WHERE revoked = 0 AND scope != 'peer' AND hub_id IS NULL AND platform != 'Crosstalk hub' AND COALESCE(last_message_at, created_at) < ? ORDER BY created_at")
      .all(before)
      .map(toDevice);
  }
  /** Why the sign-in with this token was ended, when Crosstalk ended it by itself; null for any other token. */
  revokedWhy(tokenHash: string): string | null {
    const r = this.db.query("SELECT revoked_why FROM devices WHERE token_hash = ? AND revoked = 1").get(tokenHash) as { revoked_why: string | null } | null;
    return r?.revoked_why ?? null;
  }
  renameDevice(id: string, name: string) {
    this.db.query("UPDATE devices SET name = ? WHERE id = ?").run(name, id);
  }
  /** Messages from other chats that a turn read (xchat.ts tells their senders when the reply is done). */
  markRelaysDelivered(messageIds: string[], turnId: string) {
    const q = this.db.query("UPDATE xchat_in SET turn_id = ? WHERE message_id = ?");
    for (const id of messageIds) q.run(turnId, id);
  }
  insertPairingCode(hash: string, expiresAt: number, opts: { scope?: "full" | "peer"; hubId?: string | null; kind?: "hub" | null } = {}) {
    this.db
      .query("INSERT INTO pairing_codes (code_hash, created_at, expires_at, scope, hub_id, kind) VALUES (?,?,?,?,?,?)")
      .run(hash, Date.now(), expiresAt, opts.scope === "peer" ? "peer" : "full", opts.hubId ?? null, opts.kind === "hub" ? "hub" : null);
  }
  /** Uses up a pairing code: what the sign-in it makes may do (null when the code is wrong, used or expired). */
  consumePairingCode(hash: string): { scope: "full" | "peer"; hubId: string | null; kind: "hub" | null } | null {
    const r = this.db
      .query("SELECT * FROM pairing_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?")
      .get(hash, Date.now()) as { scope?: string; hub_id?: string | null; kind?: string | null } | null;
    if (!r) return null;
    this.db.query("UPDATE pairing_codes SET used_at = ? WHERE code_hash = ?").run(Date.now(), hash);
    return { scope: r.scope === "peer" ? "peer" : "full", hubId: r.hub_id ?? null, kind: r.kind === "hub" ? "hub" : null };
  }

  // ---------- kv ----------
  kvGet(key: string): string | null {
    const r = this.db.query("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | null;
    return r?.value ?? null;
  }
  kvSet(key: string, value: string) {
    this.db
      .query("INSERT INTO kv (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }
  kvDelete(key: string) {
    this.db.query("DELETE FROM kv WHERE key = ?").run(key);
  }
  /** Deletes every key that starts with `prefix`. */
  kvDeletePrefix(prefix: string) {
    this.db.query("DELETE FROM kv WHERE substr(key, 1, length(?)) = ?").run(prefix, prefix);
  }
}

function usageKey(provider: string, accountId?: string): string {
  return accountId && accountId !== "default" ? `${provider}:${accountId}` : provider;
}
