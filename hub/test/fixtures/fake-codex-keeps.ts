// The stand-in for Codex (fake-codex-app) with FAKE_CODEX_KEEPS=1 keeps its conversations as Codex 0.169 does: one file each
// under sessions/ in its sign-in's folder (CODEX_HOME), each line with its place in it; a new file from where it goes back
// to an earlier message; and only one that's in its folder can be gone on in. What OpenAI encrypts for an account (the
// model's thinking, the summary of a long conversation) is marked with who's signed in (the file `who` in that folder, else
// the folder's own name), and as OpenAI does, a request that brings another account's is refused.
//
// In a message: SUM_UP has the conversation summed up after the reply, SUM_UP_NOW in the middle of it (the reply goes on
// after that), HOLD keeps the reply going until it's stopped, OUT_OF_LIMIT ends it with a usage limit.
// FAKE_CODEX_SEEN: a file that gets a line for each request: which thread, and what the model was given, in order.
// FAKE_CODEX_REFUSES_COPIES=1: OpenAI takes no conversation that wasn't begun on an account.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

type Json = Record<string, any>;
interface Thread {
  id: string;
  path: string;
  /** All of it, what its file says comes before that too. */
  lines: Json[];
}

const home = process.env.CODEX_HOME ?? "";
const who = () => (existsSync(join(home, "who")) ? readFileSync(join(home, "who"), "utf8").trim() : basename(home));
const secret = () => `gAAAA${Buffer.from(`of ${who()} `.padEnd(30, "x")).toString("hex")}`;
const mine = (text: string) => text.startsWith(`gAAAA${Buffer.from(`of ${who()} `).toString("hex")}`);

const files = () => (existsSync(join(home, "sessions")) ? (readdirSync(join(home, "sessions"), { recursive: true }) as string[]).filter((f) => f.endsWith(".jsonl")).map((f) => join(home, "sessions", f)) : []);
const nameOf = (path: string) => /-([0-9a-f-]{36})(?:_([0-9a-f-]{36}))?\.jsonl$/.exec(basename(path))!;
const linesOf = (path: string): Json[] => readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Json);

/** A file's conversation: what it goes on from, then its own lines. */
function whole(path: string): Json[] {
  const own = linesOf(path);
  const base = own[0].payload.history_base;
  if (!base) return own;
  const from = files().find((f) => (nameOf(f)[2] ?? nameOf(f)[1]) === base.thread_id);
  if (!from) throw new Error(`no rollout found for history base ${base.thread_id}`);
  return [...whole(from).filter((l) => l.ordinal < base.end_ordinal_exclusive), ...own];
}

/** What the model is given: from the last summary on. */
function given(lines: Json[]): Json[] {
  const at = lines.findLastIndex((l) => l.type === "compacted");
  return [...(at < 0 ? [] : lines[at].payload.replacement_history), ...lines.slice(at + 1).filter((l) => l.type === "response_item").map((l) => l.payload)];
}
const asText = (i: Json): string => (i.type === "message" ? `${i.role}: ${i.content.map((c: Json) => c.text).join("\n")}` : i.type);

export function keeper(out: (o: unknown) => void): (m: Json) => boolean {
  const loaded = new Map<string, Thread>();
  const held = new Map<string, () => void>();
  const add = (t: Thread, type: string, payload: Json) => {
    const line = { timestamp: new Date().toISOString(), ordinal: (t.lines.at(-1)?.ordinal ?? -1) + 1, type, payload };
    t.lines.push(line);
    mkdirSync(join(t.path, ".."), { recursive: true });
    appendFileSync(t.path, `${JSON.stringify(line)}\n`);
  };
  const file = (id: string, part = "") => {
    const now = new Date().toISOString();
    return join(home, "sessions", ...now.slice(0, 10).split("-"), `rollout-${now.slice(0, 19).replaceAll(":", "-")}-${id}${part && `_${part}`}.jsonl`);
  };
  const meta = (id: string, more: Json = {}) => ({ account_scoped: true, creator_user_id: `user-${who()}`, creator_account_id: who(), session_id: id, id, history_mode: "paginated", ...more });
  const load = (id: string): Thread | null => {
    const path = files().filter((f) => nameOf(f)[1] === id).sort((a, b) => ((nameOf(a)[2] ?? "") < (nameOf(b)[2] ?? "") ? -1 : 1)).at(-1);
    if (!path) return null;
    const t = { id, path, lines: whole(path) };
    loaded.set(id, t);
    return t;
  };
  const turns = (t: Thread) => {
    const list: Json[] = [];
    for (const l of t.lines) {
      const at = Date.parse(l.timestamp) / 1000;
      if (l.payload.type === "task_started") list.push({ id: l.payload.turn_id, status: "inProgress", startedAt: at, items: [] });
      else if (l.payload.type === "task_complete" || l.payload.type === "turn_aborted") Object.assign(list.at(-1)!, { status: "completed", completedAt: at });
      else if (l.type === "response_item" && l.payload.type === "message") list.at(-1)!.items.push(l.payload.role === "user" ? { type: "userMessage", content: l.payload.content.map((c: Json) => ({ type: "text", text: c.text })) } : { type: "agentMessage", text: l.payload.content[0].text });
    }
    return list;
  };
  const told = (t: Thread, m: Json) => out({ id: m.id, result: { thread: { id: t.id, turns: turns(t) }, model: m.params.model || "gpt-test", reasoningEffort: null } });
  const message = (role: string, text: string) => ({ type: "message", id: `msg_${crypto.randomUUID()}`, role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] });

  const turn = async (t: Thread, m: Json) => {
    const id = Bun.randomUUIDv7();
    const text = m.params.input.map((i: Json) => i.text).join("\n");
    out({ id: m.id, result: { turn: { id } } });
    await Bun.sleep(2);
    out({ method: "turn/started", params: { threadId: t.id, turn: { id } } });
    add(t, "event_msg", { type: "task_started", turn_id: id });
    add(t, "turn_context", { turn_id: id });
    add(t, "response_item", message("user", text));
    out({ method: "item/completed", params: { threadId: t.id, turnId: id, item: { type: "userMessage", id: `u-${id}`, clientId: m.params.clientUserMessageId ?? null, content: [{ type: "text", text, text_elements: [] }] } } });
    const end = (status: string, error?: Json) => {
      add(t, "event_msg", status === "interrupted" ? { type: "turn_aborted", turn_id: id, reason: "interrupted" } : { type: "task_complete", turn_id: id });
      out({ method: "turn/completed", params: { threadId: t.id, turn: { id, status, ...(error ? { error } : {}) } } });
    };
    const input = given(t.lines);
    if (process.env.FAKE_CODEX_SEEN) appendFileSync(process.env.FAKE_CODEX_SEEN, `${JSON.stringify({ home, thread: t.id, turn: id, input: input.map(asText) })}\n`);
    const refused = (code: string | null, words: string) => end("failed", { message: JSON.stringify({ error: { message: words, type: "invalid_request_error", param: code ? null : "input", code } }), codexErrorInfo: "other", additionalDetails: null });
    const foreign = input.find((i) => typeof i.encrypted_content === "string" && !mine(i.encrypted_content));
    if (foreign) return refused("invalid_encrypted_content", `The encrypted content ${foreign.encrypted_content.slice(0, 8)}... could not be verified. Reason: Encrypted content organization_id did not match the target organization.`);
    if (process.env.FAKE_CODEX_REFUSES_COPIES === "1" && !linesOf(files().find((f) => nameOf(f)[1] === t.id)!)[0].payload.creator_account_id) return refused(null, "Invalid 'input[0]': an item is missing its reasoning.");
    if (text.includes("OUT_OF_LIMIT")) {
      out({ method: "account/rateLimits/updated", params: { rateLimits: { limitName: null, primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 1800 }, secondary: null, planType: "pro", rateLimitReachedType: "rate_limit_reached" } } });
      return end("failed", { message: "You've hit your usage limit for 5h.", codexErrorInfo: "usageLimitExceeded", additionalDetails: null });
    }
    const say = (words: string) => {
      out({ method: "item/agentMessage/delta", params: { threadId: t.id, turnId: id, itemId: `a-${id}-${t.lines.length}`, delta: words } });
      add(t, "response_item", message("assistant", words));
    };
    const sumUp = () => {
      const kept = given(t.lines).filter((i) => i.type === "message" && i.role === "user");
      add(t, "compacted", { message: "", replacement_history: [...kept, { type: "compaction", id: `cmp_${id}`, encrypted_content: secret() }], window_number: 1 });
    };
    add(t, "response_item", { type: "reasoning", id: `rs_${id}`, summary: [], encrypted_content: secret() });
    if (text.includes("SUM_UP_NOW")) {
      say("Before the summary.");
      await Bun.sleep(15);
      sumUp();
      await Bun.sleep(15);
    }
    if (text.includes("HOLD")) {
      say("Working on it.");
      await new Promise<void>((done) => held.set(id, done));
      return end("interrupted");
    }
    say(`Answer ${turns(t).length}.`);
    if (/SUM_UP\b/.test(text)) sumUp();
    end("completed");
  };

  return (m) => {
    const p = m.params ?? {};
    const t = p.threadId ? loaded.get(p.threadId) ?? null : null;
    const no = (message: string) => out({ id: m.id, error: { code: -32600, message } });
    switch (m.method) {
      case "thread/start": {
        const id = Bun.randomUUIDv7();
        const made: Thread = { id, path: file(id), lines: [] };
        add(made, "session_meta", meta(id));
        loaded.set(id, made);
        told(made, m);
        return true;
      }
      case "thread/resume": {
        const found = t ?? load(p.threadId);
        if (found) told(found, m);
        else no(`no rollout found for thread id ${p.threadId}`);
        return true;
      }
      case "thread/read": {
        const found = t ?? load(p.threadId);
        if (found) out({ id: m.id, result: { thread: { id: found.id, turns: turns(found) } } });
        else no(`thread not loaded: ${p.threadId}`);
        return true;
      }
      case "thread/fork": {
        const from = t ?? load(p.threadId);
        if (!from) return no(`no rollout found for thread id ${p.threadId}`), true;
        const last = p.lastTurnId ? from.lines.findIndex((l) => l.payload.type === "task_complete" && l.payload.turn_id === p.lastTurnId) : from.lines.length - 1;
        if (last < 0) return no(`turn ${p.lastTurnId} not found`), true;
        const id = Bun.randomUUIDv7();
        const base = nameOf(from.path);
        const made: Thread = { id, path: file(id), lines: from.lines.slice(0, last + 1) };
        add(made, "session_meta", meta(id, { forked_from_id: from.id, history_base: { thread_id: base[2] ?? base[1], end_ordinal_exclusive: from.lines[last].ordinal + 1 } }));
        loaded.set(id, made);
        told(made, m);
        return true;
      }
      case "thread/revert": {
        if (!t) return no(`thread not loaded: ${p.threadId}`), true;
        const at = t.lines.findIndex((l) => l.payload.type === "task_started" && l.payload.turn_id === p.beforeTurnId);
        if (at < 0) return no(`turn ${p.beforeTurnId} not found in thread ${t.id}`), true;
        const base = nameOf(t.path);
        const end = t.lines[at].ordinal;
        t.lines = t.lines.slice(0, at);
        t.path = file(t.id, Bun.randomUUIDv7());
        add(t, "session_meta", meta(t.id, { history_base: { thread_id: base[2] ?? base[1], end_ordinal_exclusive: end } }));
        out({ id: m.id, result: {} });
        return true;
      }
      case "thread/list": {
        const parts = files().sort().reverse().map((f) => ({ id: nameOf(f)[1], preview: "", updatedAt: Date.now() / 1000, cwd: "/tmp" }));
        out({ id: m.id, result: { data: parts, nextCursor: null } });
        return true;
      }
      case "turn/start":
        if (!t) no(`thread not loaded: ${p.threadId}`);
        else void turn(t, m);
        return true;
      case "turn/interrupt": {
        const stop = held.get(p.turnId);
        held.delete(p.turnId);
        out({ id: m.id, result: {} });
        stop?.();
        return true;
      }
    }
    return false;
  };
}

/** For a test: how a file's conversation reads, by what the model would be given. */
export const conversation = (path: string): string[] => given(whole(path)).map(asText);
