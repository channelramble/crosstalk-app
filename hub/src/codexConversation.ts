// A Codex conversation that goes on with another of Codex's accounts (switchAgent.ts). Codex keeps each in a file of its own
// (a "rollout": one JSON object a line) in the folder of the account it's with, and goes on in any that's in its folder. So
// the other account gets a copy, with what only the first account can read taken out: OpenAI encrypts the model's thinking,
// what it tells its helpers and the summary a long conversation is cut down to, for the account they were made on, and
// refuses a conversation that brings another account's ("invalid_encrypted_content").
//
// - Thinking goes. (The model doesn't need it to go on: its words, commands and their output are all there.) So do OpenAI's
//   own ids of what's left: by them it could miss the thinking that came with a command.
// - Messages to and from helpers say that they can't be read.
// - A conversation that was summed up starts, for Codex, with that summary and the person's last messages. The copy starts
//   there too, with a note by Crosstalk in place of the summary (`note`), which tells what came before from the chat itself.
//
// Codex's files are only ever read here, and each copy is a conversation of its own with an id of its own, so nothing Codex
// or the person has is ever changed or written over.

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

type Json = Record<string, any>;

/** One line of a rollout. `ordinal`: its place in the conversation; files of older versions have none. */
interface Line {
  timestamp: string;
  ordinal?: number;
  type: string;
  payload: Json;
}

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
/** rollout-2026-12-26T10-33-33-<conversation>.jsonl, and …-<conversation>_<part>.jsonl from where it went back to an earlier message. */
const NAME = new RegExp(`^rollout-(\\d{4})-(\\d\\d)-(\\d\\d)T[\\d-]+?-(${ID})(?:_(${ID}))?\\.jsonl(?:\\.zst)?$`, "i");

interface File {
  path: string;
  /** The conversation it's of. */
  thread: string;
  /** What it's called where another file goes on from it: its part, or its conversation when it's the first. Newer ones sort last (UUIDv7). */
  id: string;
}

/** The files in one account's folder with this id in their name. (Codex packs older ones: .zst.) */
function filesOf(id: string, home: string): File[] {
  if (!new RegExp(`^${ID}$`, "i").test(id)) return [];
  const out: File[] = [];
  for (const folder of ["sessions", "archived_sessions"]) {
    const dir = join(home, folder);
    if (!existsSync(dir)) continue;
    for (const found of new Bun.Glob(`**/rollout-*${id}*`).scanSync({ cwd: dir, onlyFiles: true })) {
      const m = NAME.exec(basename(found));
      if (m) out.push({ path: join(dir, found), thread: m[4], id: m[5] ?? m[4] });
    }
  }
  return out;
}

/** The file Codex goes on in with this conversation, in one account's folder, or null. */
export function codexRollout(threadId: string, home: string): string | null {
  const files = filesOf(threadId, home).filter((f) => f.thread === threadId);
  return files.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).at(-1)?.path ?? null;
}

/** What another account can go on with of a conversation. */
export interface Portable {
  /** The copy's lines, all but its first (`meta`), with the summary's place empty (withNote). */
  lines: Line[];
  meta: Line;
  /** It was summed up, for its own account only: when, so what the chat has from before that is what the note has to tell. Null: all that Codex goes on with is here. */
  summedAt: number | null;
  /** The turns it has, by Codex's ids. */
  turns: string[];
}

/** Where a copy ends, if not where the conversation does: after a turn, or before one. */
export type End = { after: string } | { before: string };

/** Reads a conversation for another account. Null: it isn't there (or has no such turn), or not as this knows them. */
export function portable(threadId: string, home: string, end: End | null = null): Portable | null {
  const own = codexRollout(threadId, home);
  if (!own) return null;
  const parts: Line[][] = [];
  let summedAt: number | null = null;
  let meta: Line | null = null;
  const past = { end };
  // One that was forked, or went back to an earlier message, has in its file only what's new, and says how much of which
  // file comes before that.
  let path: string | null = own;
  let before = Infinity;
  for (let depth = 0; path; depth++) {
    const { first, lines, summed } = readPart(path, before, past);
    if (first?.type !== "session_meta" || depth > 200) return null;
    meta ??= first;
    parts.unshift(lines);
    const base = first.payload.history_base;
    if (summed) {
      const at = Date.parse(summed.timestamp);
      if (summed.payload.replacement_history.some(isSummary)) summedAt = Number.isNaN(at) ? 1 : at;
      break;
    }
    if (!base) break;
    if (typeof base.thread_id !== "string" || typeof base.end_ordinal_exclusive !== "number") return null;
    before = Math.min(before, base.end_ordinal_exclusive);
    path = filesOf(base.thread_id, home).find((f) => f.id === base.thread_id)?.path ?? null;
    if (!path) return null; // gone: Codex can't go on in it either
  }
  if (meta?.payload.id !== threadId || past.end) return null;
  const all = parts.flat();
  if (tooFarBack(all)) return null;
  return {
    lines: all.flatMap((l) => readable(l) ?? []),
    meta: { ...meta, ...(meta.ordinal === undefined ? {} : { ordinal: 0 }), payload: ownMeta(meta.payload) },
    summedAt,
    turns: all.filter((l) => TURN.test(kind(l)) && typeof l.payload.turn_id === "string").map((l) => l.payload.turn_id),
  };
}

/** Older versions write down that so many turns were taken back, which can be more than what follows the last summary. */
function tooFarBack(lines: Line[]): boolean {
  let turns = 0;
  for (const l of lines) {
    if (TURN.test(kind(l))) turns++;
    if (kind(l) !== "event_msg/thread_rolled_back") continue;
    const n = Number(l.payload.num_turns);
    if (!(n <= turns)) return true;
    turns -= n;
  }
  return false;
}

/** Writes the copy in an account's folder, `note` in place of the summary, and says which conversation it is there. */
export function bringCodexConversation(copy: Portable, home: string, note: string | null): string {
  const was = copy.meta.payload.id as string;
  const id = Bun.randomUUIDv7();
  const now = new Date();
  // Named as Codex names a new one: by the time here, in that day's folder.
  const [day, time] = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).split("T");
  const dir = join(home, "sessions", ...day.split("-"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const to = join(dir, `rollout-${day}T${time.replaceAll(":", "-")}-${id}.jsonl`);
  const temp = `${to}.tmp`;
  const meta = { ...copy.meta, timestamp: now.toISOString(), payload: { ...copy.meta.payload, timestamp: now.toISOString() } };
  try {
    const fd = openSync(temp, "wx", 0o600);
    try {
      let some = "";
      for (const l of [meta, ...copy.lines]) {
        const text = JSON.stringify(l.type === "compacted" ? withNote(l, note) : l);
        some += `${text.includes(was) ? JSON.stringify(renamed(JSON.parse(text), was, id)) : text}\n`;
        if (some.length < BLOCK) continue;
        writeFileSync(fd, some);
        some = "";
      }
      writeFileSync(fd, some);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, to);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
  return id;
}

/** A line of the copy names itself where the original's named that. What was said and done stays as it was. */
function renamed(o: unknown, was: string, id: string, key = ""): unknown {
  if (o === was) return /(^|_)id$/.test(key) ? id : o;
  if (Array.isArray(o)) return o.map((x) => renamed(x, was, id));
  return o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, renamed(v, was, id, k)])) : o;
}

/**
 * Whether OpenAI refused a conversation for what it holds: parts that are encrypted for another account. Of a `copy` it has
 * never answered in, anything else about its parts counts too.
 */
export const refusesConversation = (error: string, copy: boolean): boolean =>
  /invalid_encrypted_content|encrypted content\b[^]*\bcould not be verified/i.test(error) || (copy && /"invalid_request_error"/.test(error) && /\binput\b|\bitem\b|encrypted|(tool|function)[ _](call|output)/i.test(error));

/** Whether a member's session goes on in a copy (`copied`: the last turn before it) that nothing has been answered in yet. */
export const isFreshCopy = (session: Record<string, unknown>): boolean => typeof session.copied === "string" && session.copied === (session.lastTurn ?? "");

// ------------------------------------------------------------------ reading

/** How a file is read: from its end, because the longest are hundreds of megabytes and only what follows the last summary counts. */
interface Source {
  size: number;
  read(from: number, to: number): Buffer;
  close(): void;
}

function open(path: string): Source {
  if (path.endsWith(".zst")) {
    const all = Buffer.from(Bun.zstdDecompressSync(readFileSync(path)));
    return { size: all.length, read: (from, to) => all.subarray(from, to), close: () => {} };
  }
  const fd = openSync(path, "r");
  return {
    size: statSync(path).size,
    read(from, to) {
      const buf = Buffer.allocUnsafe(to - from);
      let got = 0;
      while (got < buf.length) {
        const n = readSync(fd, buf, got, buf.length - got, from + got);
        if (!n) break;
        got += n;
      }
      return buf.subarray(0, got);
    },
    close: () => closeSync(fd),
  };
}

const NEWLINE = 10;
const BLOCK = 4 * 1024 * 1024;

function parse(line: Buffer): Line | null {
  try {
    const o = JSON.parse(line.toString("utf8"));
    return o && typeof o === "object" && typeof o.type === "string" && o.payload && typeof o.payload === "object" ? o : null;
  } catch {
    return null; // cut off as Codex was ended, or not a line of this kind
  }
}

/** A file's lines from its last one to its first. */
function* backwards(src: Source): Generator<Buffer> {
  let end = src.size;
  let rest: Buffer[] = []; // the end of a line whose start isn't read yet, newest block first
  while (end > 0) {
    const from = Math.max(0, end - BLOCK);
    let block = src.read(from, end);
    end = from;
    for (let at = block.lastIndexOf(NEWLINE); at >= 0; at = block.lastIndexOf(NEWLINE)) {
      const line = Buffer.concat([block.subarray(at + 1), ...rest]);
      rest = [];
      if (line.length) yield line;
      block = block.subarray(0, at);
      if (!block.length) break;
    }
    if (block.length) rest = [block, ...rest];
  }
  const first = Buffer.concat(rest);
  if (first.length) yield first;
}

const TURN = /^event_msg\/(task|turn)_started$/;
const TURN_END = /^event_msg\/((task|turn)_complete|turn_aborted)$/;
/** Lines that say how a turn runs, not what was said in it. */
const FRAME = /^(event_msg\/((task|turn)_started|thread_settings_applied)|turn_context|world_state)$/;
const kind = (l: Line) => (typeof l.payload.type === "string" ? `${l.type}/${l.payload.type}` : l.type);

/**
 * What a file adds to its conversation: its first line, and its lines before the one at `before` (and before the end that's
 * asked for, `past.end`: null once it's found); from the last summary on, when there is one, with the frame of the turn that
 * was summed up in the middle.
 */
function readPart(path: string, before: number, past: { end: End | null }): { first: Line | null; lines: Line[]; summed: Line | null } {
  const src = open(path);
  try {
    const first = parse(firstLine(src));
    const lines: Line[] = [];
    let summed: Line | null = null;
    for (const raw of backwards(src)) {
      // Past the summary only the start of that turn is looked for, which can be far back: lines that can't be it aren't parsed.
      if (summed !== null && !/"type":"(task_started|turn_started|thread_settings_applied|turn_context|world_state|session_meta)"/.test(raw.toString("latin1", 0, 200))) continue;
      const l = parse(raw);
      if (!l || (l.ordinal ?? 0) >= before) continue;
      if (l.type === "session_meta") {
        if (l.ordinal !== undefined || l.payload.id === first?.payload.id) break;
        continue; // an older version's fork has the whole original in its file, its first line too
      }
      if (past.end) {
        const after = "after" in past.end;
        if (!(after ? TURN_END : TURN).test(kind(l)) || l.payload.turn_id !== ("after" in past.end ? past.end.after : past.end.before)) continue;
        past.end = null;
        if (!after) continue;
      }
      if (summed !== null) {
        if (!FRAME.test(kind(l))) continue;
        lines.push(l);
        if (TURN.test(kind(l))) break;
        continue;
      }
      lines.push(l);
      // (An old version's summary has no history beside it: Codex takes that from the lines before.)
      if (l.type === "compacted" && Array.isArray(l.payload.replacement_history)) summed = l;
    }
    return { first, lines: lines.reverse(), summed };
  } finally {
    src.close();
  }
}

function firstLine(src: Source): Buffer {
  const blocks: Buffer[] = [];
  for (let from = 0; from < src.size; from += BLOCK) {
    const block = src.read(from, Math.min(src.size, from + BLOCK));
    const at = block.indexOf(NEWLINE);
    blocks.push(at < 0 ? block : block.subarray(0, at));
    if (at >= 0) break;
  }
  return Buffer.concat(blocks);
}

// ------------------------------------------------------------------ what another account can read

const UNREADABLE = "[Encrypted for the account this was written on, so it can't be read here.]";
/** What OpenAI encrypts looks like this wherever it stands: a Fernet token. */
const ENCRYPTED = /^gAAAA[\w-]{20,}={0,2}$/;

/** A line another account can go on with; null: there's nothing in it for one. */
function readable(l: Line): Line | null {
  if (l.type === "response_item") {
    const item = readableItem(l.payload);
    return item && { ...l, payload: item };
  }
  if (l.type !== "compacted" || !Array.isArray(l.payload.replacement_history)) return l;
  const history: Json[] = l.payload.replacement_history;
  const about: unknown[] | null = Array.isArray(l.payload.replacement_history_metadata) ? l.payload.replacement_history_metadata : null;
  // The summary itself stays for now, without what's in it: its place is the note's (withNote).
  const kept = history.map((item, i) => ({ item: isSummary(item) ? { type: "compaction" } : readableItem(item), about: about?.[i] })).filter((x) => x.item);
  return { ...l, payload: { ...l.payload, replacement_history: kept.map((x) => x.item), ...(about ? { replacement_history_metadata: kept.map((x) => x.about) } : {}) } };
}

const isSummary = (item: Json) => item?.type === "compaction" || item?.type === "compaction_summary" || item?.type === "context_compaction";

function readableItem(whole: Json): Json | null {
  if (!whole || typeof whole !== "object") return null;
  const { id: _openAIs, ...item } = whole;
  if (item.type === "reasoning" || isSummary(item)) return null;
  if (Array.isArray(item.content) && item.content.some((c: Json) => typeof c?.encrypted_content === "string")) {
    return { ...item, content: item.content.map((c: Json) => (typeof c?.encrypted_content === "string" ? { type: item.role === "assistant" ? "output_text" : "input_text", text: UNREADABLE } : c)) };
  }
  if (typeof item.encrypted_content === "string") return null;
  // What a helper is told, in the call that tells it. (Left out under its own name: OpenAI may try to decrypt what's there.)
  if (item.type === "function_call" && typeof item.arguments === "string" && item.arguments.includes("gAAAA")) {
    try {
      const args = Object.entries(JSON.parse(item.arguments) as Json);
      const plain = args.filter(([, v]) => !(typeof v === "string" && ENCRYPTED.test(v)));
      return plain.length === args.length ? item : { ...item, arguments: JSON.stringify({ ...Object.fromEntries(plain), note: UNREADABLE }) };
    } catch {
      return item;
    }
  }
  return item;
}

/** A summed-up conversation's start, `note` where its summary was. */
function withNote(l: Line, note: string | null): Line {
  const history: Json[] | undefined = l.payload.replacement_history;
  if (!history?.some(isSummary)) return l;
  const about: unknown[] | undefined = l.payload.replacement_history_metadata;
  const out: Json[] = [];
  const outAbout: unknown[] = [];
  history.forEach((item, i) => {
    if (!isSummary(item)) out.push(item);
    else if (note) out.push({ type: "message", role: "user", content: [{ type: "input_text", text: note }] });
    else return;
    outAbout.push(about?.[i]);
  });
  return { ...l, payload: { ...l.payload, replacement_history: out, ...(about ? { replacement_history_metadata: outAbout } : {}) } };
}

/** The first line of a copy: a conversation that's nobody else's and has all of itself in its own file. */
function ownMeta({ account_scoped: _a, creator_user_id: _b, creator_account_id: _c, history_base: _d, forked_from_id: _e, forked_from_ordinal_exclusive: _f, ...meta }: Json): Json {
  return meta;
}
