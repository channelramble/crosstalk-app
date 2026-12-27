// One chat on several Codex accounts: its conversation goes along when it's switched from one to another (its limit ran out,
// say), in a copy without what OpenAI encrypts for the account it was made on. End to end on a stand-in for Codex that keeps
// its conversations as the real one does, and for OpenAI refusing another account's.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HideResult, SwitchPlan, SwitchResult } from "@crosstalk/shared";
import { registerDriver } from "../src/agents";
import { ClaudeDriver } from "../src/agents/claude";
import { CodexDriver } from "../src/agents/codex";
import type { DriverContext } from "../src/agents/driver";
import { App } from "../src/app";
import { codexRollout } from "../src/codexConversation";
import { duplicateChat } from "../src/duplicate";
import { buildRoutes } from "../src/server";
import { recordPath } from "../src/takeoverRecord";
import { conversation } from "./fixtures/fake-codex-keeps";
import { endStarted } from "./standins";

setDefaultTimeout(30_000);
const FIX = join(import.meta.dir, "fixtures");
const KNOBS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "FAKE_CODEX_KEEPS", "FAKE_CODEX_SEEN", "FAKE_CODEX_REFUSES_COPIES", "FAKE_CLAUDE_INPUT_OUT"];
const saved = KNOBS.map((k) => [k, process.env[k]] as const);
const cleanups: (() => Promise<void> | void)[] = [];
interface Seen { home: string; thread: string; turn: string; input: string[] }

beforeEach(() => {
  registerDriver("codex", (ctx: DriverContext) => new CodexDriver(ctx, ctx.bin));
  registerDriver("claude", (ctx) => new ClaudeDriver(ctx, ctx.bin));
});
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  await endStarted();
});
afterAll(() => {
  registerDriver("claude", (ctx) => new ClaudeDriver(ctx, ctx.bin!));
  registerDriver("codex", (ctx) => new CodexDriver(ctx, ctx.bin!));
});

/** A prompt as the person wrote it: without what Crosstalk puts in front (its notes for the agent). */
const own = (text: string) => text.replace(/^user: \(Note from Crosstalk: (?!this is the first part|you're taking over)[^]*?\)\n\n/, "user: ").trim();

function hub(knobs: Record<string, string> = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ct-codex-accounts-")));
  const at = (name: string) => join(dir, name);
  const main = at("main");
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: at("claude"), CODEX_HOME: main, FAKE_CODEX_KEEPS: "1", FAKE_CODEX_SEEN: at("seen.jsonl"), FAKE_CLAUDE_INPUT_OUT: at("claude-inputs.jsonl") }, knobs);
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  const bins: Record<string, string> = { claude: join(FIX, "fake-claude"), codex: join(FIX, "fake-codex-app") };
  app.providers.which = (p) => bins[p] ?? null;
  app.providers.models = async (provider) => ({ provider, live: true, error: null, models: [] });
  const accounts = app.providers.accounts.bind(app.providers);
  app.providers.accounts = () => accounts().map((a) => (a.provider === "codex" ? { ...a, signedIn: true } : a));
  const extra: string[] = [];
  const add = (label: string) => {
    const { id } = app.providers.addAccount("codex", label);
    const home = app.providers.accountDir("codex", id);
    extra.push(home);
    return { id, home };
  };
  cleanups.push(() => [dir, ...extra].forEach((d) => rmSync(d, { recursive: true, force: true })), () => app.shutdown());
  const routes = buildRoutes(app);
  const call = async <T>(method: string, path: string, body: unknown = {}): Promise<T> => {
    const url = new URL(path, "http://hub");
    const r = routes.find((x) => x.method === method && x.pattern.test(url.pathname))!;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, r.pattern.exec(url.pathname)![i + 1]]));
    return (await r.handler({ req: new Request(url.href, { method }), url, params, device: { id: "dev", name: "iPhone" } as never, body: async () => body })) as T;
  };
  const idle = async () => { await Bun.sleep(20); await app.engine.whenIdle(); await Bun.sleep(20); };
  const room = app.chats.create({ provider: "codex", name: "Importer", cwd: at("project"), permissionMode: "ask", model: "gpt-test" });
  const id = app.chats.member(room.id)!.id;
  const seen = () => (existsSync(at("seen.jsonl")) ? readFileSync(at("seen.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Seen) : []);
  const files = (home: string) => (existsSync(join(home, "sessions")) ? (readdirSync(join(home, "sessions"), { recursive: true }) as string[]).filter((f) => f.endsWith(".jsonl")) : []);
  const chat = {
    app, dir, main, room, id, add, call, idle, files, seen,
    work: () => add("Work"),
    session: (member = id) => app.store.getMemberSession(member) as Record<string, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
    say: (text: string, to = room.id) => app.engine.postHumanMessage(to, text, "iPhone"),
    ask: async (text: string, to = room.id) => { const m = chat.say(text, to); await idle(); return m; },
    switchTo: (account: string, more: Record<string, unknown> = {}) => call<SwitchResult>("POST", `/api/members/${id}/switch`, { provider: "codex", account, model: "gpt-test", effort: null, ...more }),
    plan: (account: string, more: Record<string, string> = {}) => call<SwitchPlan>("GET", `/api/members/${id}/switch?${new URLSearchParams({ provider: "codex", account, model: "gpt-test", ...more })}`),
    hide: (messageId: string) => call<HideResult>("POST", `/api/messages/${messageId}/hide`, { hidden: true }),
    /** What the model was given with the newest request, the person's messages as they wrote them. */
    given: () => seen().at(-1)!.input.map(own),
    said: (to = room.id) => app.store.listMessages(to).filter((m) => m.authorKind === "system").map((m) => m.text),
    messages: (to = room.id) => app.store.listMessages(to).filter((m) => m.authorKind !== "system"),
    texts: (to = room.id) => chat.messages(to).map((m) => m.text),
    notices: (messageId: string) => app.store.getTurn(app.store.getMessage(messageId)!.turnId!) && app.store.turnSteps(app.store.getMessage(messageId)!.turnId!, 400).filter((s) => s.kind === "notice").map((s) => s.title),
  };
  return chat;
}

describe("switching a chat to another Codex account", () => {
  test("it goes on in the same conversation there, in a copy that account can read, with nothing retold", async () => {
    const h = hub();
    const work = h.work();
    await h.ask("Fix the importer");
    const was = h.session().threadId as string;
    const original = readFileSync(codexRollout(was, h.main)!, "utf8");
    expect(await h.plan(work.id)).toMatchObject({ same: true, back: false, rereads: "plan", messages: 0 });
    await h.switchTo(work.id);
    expect(h.said()).toEqual(["Switched from Codex (Main) to Codex (Work) on iPhone. It goes on in the same conversation."]);
    expect(h.messages().find((m) => m.authorKind === "agent")!.copy).toEqual({ kind: "reply", agent: "Codex (Main)", provider: "codex" });
    // Nothing is copied before it's needed.
    expect(h.files(work.home)).toEqual([]);
    await h.ask("Now the exporter");
    expect(h.texts()).toEqual(["Fix the importer", "Answer 1.", "Now the exporter", "Answer 2."]);
    const { thread, home } = h.seen().at(-1)!;
    expect([thread === was, home]).toEqual([false, work.home]);
    expect(h.given()).toEqual(["user: Fix the importer", "assistant: Answer 1.", "user: Now the exporter"]);
    expect(h.session()).toMatchObject({ threadId: thread, copyOf: [was] });
    expect(h.session().moved).toBeUndefined();
    // Main's own is as it was left.
    expect(readFileSync(codexRollout(was, h.main)!, "utf8")).toBe(original);
    // Going back to a message from before the switch works in the copy too.
    const [first] = h.messages();
    await h.call("PATCH", `/api/messages/${first.id}`, { text: "Fix the exporter first" });
    await h.idle();
    expect(h.seen().at(-1)!.thread).toBe(thread);
    expect(h.given()).toEqual(["user: Fix the exporter first"]);
  });

  test("back with nothing done meanwhile: its own conversation from there goes on, with all it had", async () => {
    const h = hub();
    const work = h.work();
    await h.ask("Fix the importer");
    const was = h.session().threadId as string;
    await h.switchTo(work.id);
    // Before any copy was made it's the same one.
    expect(await h.plan("default")).toMatchObject({ same: true });
    await h.switchTo("default");
    expect(h.session()).toMatchObject({ threadId: was });
    expect(h.session().moved).toBeUndefined();
    expect(h.app.store.parkedSessions(h.id)).toEqual([]);
    // The reply on the other one got nowhere: a copy was made, and the original has more in it.
    await h.switchTo(work.id);
    await h.ask("OUT_OF_LIMIT please");
    expect(h.session().threadId).not.toBe(was);
    expect(await h.plan("default")).toMatchObject({ same: false, back: true });
    await h.switchTo("default", { carryOn: true });
    await h.idle();
    expect(h.session().threadId).toBe(was);
    expect(h.given().filter((t) => t === "reasoning")).toHaveLength(1);
    expect(h.given().at(-1)).toEndWith("OUT_OF_LIMIT please");
    expect(h.files(work.home)).toHaveLength(1);
  });

  test("back after more was done there: that comes along, and nothing comes in twice from the Codex app's list", async () => {
    const h = hub();
    const work = h.work();
    await h.ask("Fix the importer");
    const was = h.session().threadId as string;
    await h.switchTo(work.id);
    await h.ask("Now the exporter");
    const there = h.session().threadId as string;
    expect(await h.plan("default")).toMatchObject({ same: true });
    await h.switchTo("default");
    await h.ask("And the docs");
    const now = h.session();
    expect(h.given()).toEqual(["user: Fix the importer", "assistant: Answer 1.", "user: Now the exporter", "assistant: Answer 2.", "user: And the docs"]);
    expect(h.seen().at(-1)!.home).toBe(h.main);
    expect(now.copyOf).toEqual([was, there]);
    expect(new Set([was, there, now.threadId]).size).toBe(3);
    await Bun.sleep(1_600); // afterTurn marks it as caught up
    expect(await h.app.chats.sync(h.room.id, true)).toBe(0);
    expect(h.messages()).toHaveLength(6);
    // Both of the main account's files are this chat's.
    const list = await h.app.chats.localSessions("codex");
    expect(list.map((s) => [s.id, s.chatId]).sort()).toEqual([[was, h.room.id], [now.threadId, h.room.id]].sort());
  });

  test("a limit in the middle of a reply: the other account carries on at once, knowing why", async () => {
    const h = hub();
    const work = h.work();
    await h.ask("Fix the importer");
    await h.ask("OUT_OF_LIMIT Now the exporter");
    await h.switchTo(work.id, { carryOn: true });
    await h.idle();
    const last = h.given().at(-1)!;
    expect(last).toContain("Your usage limit ran out in the middle of your last reply, and the user switched this chat to another of their Codex accounts and asked you to carry on now.");
    expect(last).toContain("Now the exporter");
    expect(h.seen().at(-1)!.home).toBe(work.home);
    expect(h.given()[0]).toBe("user: Fix the importer");
  });

  test("Claude Code in between: the second account takes up the first one's conversation, and is told the rest", async () => {
    const h = hub();
    const work = h.work();
    await h.ask("Fix the importer");
    await h.call("POST", `/api/members/${h.id}/switch`, { provider: "claude", account: "default", model: null, effort: null });
    await h.ask("Claude, the exporter please");
    expect(await h.plan(work.id)).toMatchObject({ same: false, back: true });
    await h.switchTo(work.id);
    await h.ask("Now the docs");
    const given = h.given();
    expect(given.slice(0, 2)).toEqual(["user: Fix the importer", "assistant: Answer 1."]);
    expect(given[2]).toContain("Claude, the exporter please");
    expect(given[2]).toEndWith("Now the docs");
  });

  test("another model there, with something hidden: it's told the rest, without that", async () => {
    const h = hub();
    const work = h.work();
    const secret = await h.ask("The PRIVATE number is 7");
    await h.ask("Fix the importer");
    await h.hide(secret.id);
    expect(await h.plan(work.id)).toMatchObject({ same: true });
    expect(await h.plan(work.id, { model: "gpt-other" })).toMatchObject({ same: false, hidden: 2 });
    await h.switchTo(work.id, { model: "gpt-other" });
    await h.ask("Now the exporter");
    expect(h.given()).toHaveLength(1);
    expect(h.given()[0]).toContain("Fix the importer");
    expect(h.given()[0]).not.toContain("PRIVATE");
  });

  test("its file is gone: a new one starts, told the whole chat, and the chat says so", async () => {
    const h = hub();
    const work = h.work();
    await h.ask("Fix the importer");
    await h.switchTo(work.id);
    rmSync(codexRollout(h.session().threadId, h.main)!);
    await h.ask("Now the exporter");
    expect(h.given()).toHaveLength(1);
    expect(h.given()[0]).toContain("Fix the importer");
    expect(h.said().at(-1)).toMatch(/^Codex \(Work\) couldn't go on in the same conversation: it isn't on .+ any more\. It starts a new one, and knows this chat so far\.$/);
  });

  test("the account it came from is removed first: the conversation is brought before its folder goes", async () => {
    const h = hub();
    const work = h.work();
    await h.switchTo(work.id);
    await h.ask("Fix the importer");
    await h.switchTo("default");
    expect(h.session().moved.folder).toBe(work.home);
    h.app.providers.removeAccount("codex", work.id);
    expect(existsSync(work.home)).toBe(false);
    await h.ask("Now the exporter");
    expect(h.given()).toEqual(["user: Fix the importer", "assistant: Answer 1.", "user: Now the exporter"]);
  });

  test("in a group chat, each agent for itself", async () => {
    const h = hub();
    const work = h.work();
    const group = h.app.chats.createGroup({ name: "Pair", cwd: h.room.cwd, members: [{ provider: "codex", model: "gpt-test" }, { provider: "claude" }] });
    const [codex] = h.app.store.listMembers(group.id);
    await h.ask("@codex Fix the importer", group.id);
    const was = h.session(codex.id).threadId as string;
    await h.call("POST", `/api/members/${codex.id}/switch`, { provider: "codex", account: work.id, model: "gpt-test", effort: null });
    expect(h.app.store.getMember(codex.id)!.handle).toBe("work");
    await h.ask("@work Now the exporter", group.id);
    const given = h.given();
    expect(h.seen().at(-1)!.home).toBe(work.home);
    expect(given[0]).toContain("Fix the importer");
    expect(given.at(-1)).toContain("Now the exporter");
    expect(given.at(-1)).not.toContain("Fix the importer");
    expect(h.session(codex.id).copyOf).toEqual([was]);
  });
});

describe("a conversation that was summed up for its own account", () => {
  /** What stands in the summary's place, in what the model was given. */
  const noteOf = (given: string[]) => given.find((t) => t.startsWith("user: (Note from Crosstalk: this is the first part of this conversation."))!;

  test("the chat itself is told in the summary's place, once, and it goes on from there", async () => {
    const h = hub();
    const work = h.work();
    await h.ask("Fix the importer");
    await h.ask("Rename it too SUM_UP");
    const third = await h.ask("Now the exporter");
    expect(h.given()).toEqual(["user: Fix the importer", "user: Rename it too SUM_UP", "compaction", "user: Now the exporter"].map((t) => (t.startsWith("user") ? t : t)));
    await h.switchTo(work.id);
    await h.ask("And the docs");
    const given = h.given();
    expect(given.map((t) => (t === noteOf(given) ? "note" : t))).toEqual(["user: Fix the importer", "user: Rename it too SUM_UP", "note", "user: Now the exporter", "assistant: Answer 3.", "user: And the docs"]);
    const note = noteOf(given);
    expect(note).toContain("not the one you, Codex (Work), answer on now.");
    expect(note).toContain("Codex (Main) answered then.");
    expect(note).toContain("Fix the importer");
    expect(note).toContain("Answer 2.");
    expect(note).toContain(recordPath(h.id));
    expect(note).not.toContain("Now the exporter");
    expect(note).toEndWith("What comes after it is the rest of this conversation, as it was. Go on from its end.\n\n(End of Crosstalk's note.)");
    // The whole chat is in the file it names.
    expect(readFileSync(recordPath(h.id), "utf8")).toContain("Now the exporter");
    // Going back to a message after the summary: in the same conversation, the note stays.
    const thread = h.session().threadId;
    await h.call("PATCH", `/api/messages/${third.id}`, { text: "Now the CLI" });
    await h.idle();
    expect(h.seen().at(-1)!.thread).toBe(thread);
    expect(h.given().slice(-2)).toEqual([noteOf(h.given()), "user: Now the CLI"]);
    // To one from before it: that part can't be taken apart, so it starts again, told what's left of the chat.
    const [, , second] = h.messages();
    await h.call("PATCH", `/api/messages/${second.id}`, { text: "Rename it to intake" });
    await h.idle();
    expect(h.given()).toHaveLength(1);
    expect(h.given()[0]).toContain("Fix the importer");
    expect(h.given()[0]).not.toContain("Rename it too");
    expect(h.given()[0]).not.toContain("CLI");
  });

  test("summed up in the middle of a reply: the note says that reply goes on after it", async () => {
    const h = hub();
    const work = h.work();
    await h.ask("Fix the importer");
    await h.ask("Rename it too SUM_UP_NOW");
    await h.switchTo(work.id);
    await h.ask("And the docs");
    const given = h.given();
    const note = noteOf(given);
    expect(note).toContain("(This reply was still being written: the rest of it comes after this note.)");
    expect(given.slice(given.indexOf(note) + 1)).toEqual(["assistant: Answer 2.", "user: And the docs"]);
  });

  test("with another account after that, the note goes along as it is", async () => {
    const h = hub();
    const [work, home] = [h.work(), h.add("Home")];
    await h.ask("Fix the importer SUM_UP");
    await h.switchTo(work.id);
    await h.ask("Now the exporter");
    const note = noteOf(h.given());
    await h.switchTo(home.id);
    await h.ask("And the docs");
    expect(h.seen().at(-1)!.home).toBe(home.home);
    expect(noteOf(h.given())).toBe(note);
    expect(h.given().slice(-3)).toEqual(["user: Now the exporter", "assistant: Answer 2.", "user: And the docs"]);
    expect(h.session().takeovers).toHaveLength(1);
  });

  test("what was hidden from other models stays with the one that knows it, and out of the file", async () => {
    const h = hub();
    const work = h.work();
    const secret = await h.ask("The PRIVATE number is 7");
    await h.ask("Fix the importer SUM_UP");
    await h.hide(secret.id);
    await h.switchTo(work.id);
    await h.ask("Now the exporter");
    const note = noteOf(h.given());
    expect(note).toContain("PRIVATE");
    // It's told again which that is: it was told before the summary, if ever.
    expect(h.given().at(-1)).toContain('The user keeps this from other models: their message "The PRIVATE number is 7"');
    expect(readFileSync(recordPath(h.id), "utf8")).not.toContain("PRIVATE");
    // Another model gets neither.
    expect(await h.plan(work.id, { model: "gpt-other" })).toMatchObject({ same: false, hidden: 2 });
    await h.switchTo(work.id, { model: "gpt-other" });
    await h.ask("And the docs");
    expect(h.given().join("\n")).not.toContain("PRIVATE");
  });

  test("what an earlier note told of is in the new one, and hidden since, it isn't", async () => {
    const h = hub();
    const work = h.work();
    await h.call("POST", `/api/members/${h.id}/switch`, { provider: "claude", account: "default", model: null, effort: null });
    const secret = await h.ask("The PRIVATE number is 7");
    await h.ask("Claude, fix the importer");
    await h.switchTo("default");
    await h.ask("Now the exporter SUM_UP");
    await h.hide(secret.id);
    await h.switchTo(work.id);
    await h.ask("And the docs");
    const note = noteOf(h.given());
    expect(note).toContain("Claude, fix the importer");
    expect(note).toContain("Claude Code and Codex (Main) answered then.");
    expect(note).not.toContain("PRIVATE");
    // The person's messages beside a summary can still have it: it counts as known.
    expect(await h.plan(work.id, { model: "gpt-other" })).toMatchObject({ same: false });
  });

  test("a chat kept from other chats' agents names no file", async () => {
    const h = hub();
    const work = h.work();
    await h.call("PATCH", `/api/rooms/${h.room.id}`, { privateFromAgents: true });
    await h.ask("Fix the importer SUM_UP");
    await h.switchTo(work.id);
    await h.ask("Now the exporter");
    expect(noteOf(h.given())).toContain("It's shortened: long messages and outputs are cut");
    expect(noteOf(h.given())).not.toContain("chat-record.md");
    expect(existsSync(recordPath(h.id))).toBe(false);
  });
});

describe("OpenAI refuses a conversation", () => {
  test("somebody signed in to the same account with another ChatGPT account: it goes on in a copy, in the same reply", async () => {
    const h = hub();
    await h.ask("Fix the importer SUM_UP");
    await h.ask("Rename it too");
    const was = h.session().threadId as string;
    writeFileSync(join(h.main, "who"), "somebody-else");
    const m = await h.ask("Now the exporter");
    const reply = h.messages().at(-1)!;
    expect(reply).toMatchObject({ status: "done", text: "Answer 3." });
    expect(h.notices(reply.id)).toEqual(["Codex goes on in a copy of this chat's conversation"]);
    const [refused, again] = h.seen().slice(-2);
    expect([refused.thread, again.thread]).toEqual([was, h.session().threadId]);
    expect(again.input.map(own).slice(-3)).toEqual(["user: Rename it too", "assistant: Answer 2.", "user: Now the exporter"]);
    expect(again.input.filter((t) => t.includes("Now the exporter"))).toHaveLength(1);
    // The refused turn isn't in it, and going back to this message works.
    await h.call("PATCH", `/api/messages/${m.id}`, { text: "Now the CLI" });
    await h.idle();
    expect(h.given().slice(-2)).toEqual(["assistant: Answer 2.", "user: Now the CLI"]);
  });

  test("the copy too: it starts a new conversation, told the chat, and other chats aren't copied any more", async () => {
    const h = hub({ FAKE_CODEX_REFUSES_COPIES: "1" });
    const work = h.work();
    await h.ask("Fix the importer");
    await h.switchTo(work.id);
    await h.ask("Now the exporter");
    const reply = h.messages().at(-1)!;
    expect(reply).toMatchObject({ status: "done", text: "Answer 1." });
    expect(h.notices(reply.id)).toEqual(["Codex started a new conversation for this chat"]);
    expect(h.given()).toHaveLength(1);
    expect(h.given()[0]).toContain("Fix the importer");
    expect(h.given()[0]).toEndWith("Now the exporter");
    expect(await h.plan("default")).toMatchObject({ same: false });
    await h.ask("And the docs");
    expect(h.given().at(-1)).toBe("user: And the docs");
  });

  test("a message sent into the refused reply goes along", async () => {
    const h = hub();
    await h.ask("Fix the importer");
    writeFileSync(join(h.main, "who"), "somebody-else");
    h.say("Now the exporter");
    h.say("And the docs");
    await h.idle();
    const texts = h.texts();
    expect(texts.filter((t) => t === "And the docs")).toHaveLength(1);
    expect(h.messages().filter((m) => m.status === "error")).toEqual([]);
    expect(h.seen().at(-1)!.input.join("\n")).toContain("And the docs");
  });
});

describe("duplicating a chat onto another Codex account", () => {
  const copyTo = (h: ReturnType<typeof hub>, account: string, more: Record<string, unknown> = {}) => duplicateChat(h.app, h.room.id, { provider: "codex", account, model: "gpt-test", effort: null, helperModel: null, folder: "same", ...more });

  test("the copy remembers it all, up to the last finished reply, and the original goes on by itself", async () => {
    const h = hub();
    const work = h.work();
    await h.ask("Fix the importer");
    const was = h.session().threadId as string;
    const copy = await copyTo(h, work.id);
    const m = h.app.chats.member(copy.id)!;
    expect(h.session(m.id)).toMatchObject({ copied: "", hasCopied: true });
    expect(h.session(m.id).handoff).toBeUndefined();
    await h.ask("Now the exporter", copy.id);
    expect(h.seen().at(-1)!.home).toBe(work.home);
    expect(h.given()).toEqual(["user: Fix the importer", "assistant: Answer 1.", "user: Now the exporter"]);
    await h.ask("And the docs");
    expect(h.seen().at(-1)).toMatchObject({ home: h.main, thread: was });
    expect(h.given()).toEqual(["user: Fix the importer", "reasoning", "assistant: Answer 1.", "user: And the docs"]);
  });

  test("onto the main one: what's in it already doesn't come in again from the Codex app", async () => {
    const h = hub();
    const work = h.work();
    await h.switchTo(work.id);
    await h.ask("Fix the importer SUM_UP");
    await h.ask("Rename it too");
    const copy = await copyTo(h, "default");
    expect(await h.app.chats.sync(copy.id, true)).toBe(0);
    await h.ask("Now the exporter", copy.id);
    await Bun.sleep(1_600);
    expect(await h.app.chats.sync(copy.id, true)).toBe(0);
    expect(h.texts(copy.id)).toEqual(["Fix the importer SUM_UP", "Answer 1.", "Rename it too", "Answer 2.", "Now the exporter", "Answer 3."]);
    // What it knows of the summed-up part is told from the original chat, whose record isn't the copy's to open.
    const note = h.given().find((t) => t.includes("this is the first part of this conversation"))!;
    expect(note).toContain("Fix the importer");
    expect(note).not.toContain("chat-record.md");
  });

  test("on the same account it's Codex's own copy, and what was copied doesn't come in again", async () => {
    const h = hub();
    await h.ask("Fix the importer");
    const copy = await copyTo(h, "default");
    await h.ask("Now the exporter", copy.id);
    expect(h.given()).toEqual(["user: Fix the importer", "reasoning", "assistant: Answer 1.", "user: Now the exporter"]);
    await Bun.sleep(1_600);
    expect(await h.app.chats.sync(copy.id, true)).toBe(0);
    expect(h.texts(copy.id)).toEqual(["Fix the importer", "Answer 1.", "Now the exporter", "Answer 2."]);
  });

  test("the original went back since, so the turn the copy was to end at is gone: it's told the chat, never what was taken back", async () => {
    const h = hub();
    await h.ask("Fix the importer");
    const second = await h.ask("The PRIVATE number is 7");
    const copy = await copyTo(h, "default");
    await h.call("PATCH", `/api/messages/${second.id}`, { text: "Rename it" });
    await h.idle();
    await h.ask("Now the exporter", copy.id);
    const all = h.given().join("\n");
    expect(all).toContain("Fix the importer");
    expect(all).toEndWith("Now the exporter");
    expect(all).not.toContain("Rename it");
  });

  test("a chat that just moved and hasn't answered there yet", async () => {
    const h = hub();
    const work = h.work();
    await h.ask("Fix the importer");
    await h.switchTo(work.id);
    const copy = await copyTo(h, work.id);
    await h.ask("Now the exporter", copy.id);
    expect(h.given()).toEqual(["user: Fix the importer", "assistant: Answer 1.", "user: Now the exporter"]);
    const group = await h.app.chats.localSessions("codex");
    expect(group.map((s) => s.chatId)).toEqual([h.room.id]);
  });
});

test("the stand-in reads a file the way a request is made of it", async () => {
  const h = hub();
  await h.ask("Fix the importer SUM_UP");
  expect(conversation(codexRollout(h.session().threadId, h.main)!).map(own)).toEqual(["user: Fix the importer SUM_UP", "compaction"]);
});
