// One chat on several Claude sign-ins: its conversation goes along, whole, when it's switched from one to another (its limit
// ran out, say). End to end on a stand-in for Claude Code that keeps its conversations as the real one does, one folder
// per sign-in.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HideResult, ServiceAgent, SwitchPlan, SwitchResult } from "@crosstalk/shared";
import { registerDriver } from "../src/agents";
import { ClaudeDriver, claudeSupports } from "../src/agents/claude";
import { CodexDriver } from "../src/agents/codex";
import type { DriverContext } from "../src/agents/driver";
import { App } from "../src/app";
import { claudeTranscriptPath } from "../src/local-sessions";
import { registerProvider } from "../src/providers";
import { claudeProvider } from "../src/providers/claude";
import { buildRoutes } from "../src/server";
import { endStarted } from "./standins";

setDefaultTimeout(30_000);
const FIX = join(import.meta.dir, "fixtures");
const KNOBS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "FAKE_CLAUDE_KEEPS", "FAKE_CLAUDE_LACKS", "FAKE_CLAUDE_ARGS_OUT", "FAKE_CLAUDE_INPUT_OUT", "FAKE_CLAUDE_RUN_LIMITS", "FAKE_CLAUDE_QUEUE", "FAKE_CODEX_RPC_LOG"];
const saved = KNOBS.map((k) => [k, process.env[k]] as const);
const inUse = ClaudeDriver.sessionsInUse;
const cleanups: (() => Promise<void> | void)[] = [];
/** The folder each Claude Code was started on, and what it could read without asking. */
const made: { home?: string; readable: string[] }[] = [];
const lines = <T>(f: string): T[] => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : []);
const flag = (args: string[] | undefined, name: string) => (args?.includes(name) ? args[args.indexOf(name) + 1] : null);
const OPUS = "claude-opus-5-6";
const SONNET = "claude-sonnet-5-6";

beforeEach(() => {
  made.length = 0;
  registerDriver("claude", (ctx: DriverContext) => (made.push({ home: ctx.env.CLAUDE_CONFIG_DIR, readable: ctx.chat?.readable ?? [] }), new ClaudeDriver(ctx, ctx.bin)));
  registerDriver("codex", (ctx) => new CodexDriver(ctx, ctx.bin));
  ClaudeDriver.sessionsInUse = () => new Set();
  registerProvider(claudeProvider);
});
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  ClaudeDriver.sessionsInUse = inUse;
  claudeSupports.accountSwitch = true;
  for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  await endStarted();
});
afterAll(() => {
  registerDriver("claude", (ctx) => new ClaudeDriver(ctx, ctx.bin!));
  registerDriver("codex", (ctx) => new CodexDriver(ctx, ctx.bin!));
});

function hub(knobs: Record<string, string> = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ct-claude-accounts-")));
  const at = (name: string) => join(dir, name);
  const main = at("claude");
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: main, CODEX_HOME: at("codex-home"), FAKE_CLAUDE_KEEPS: "1", FAKE_CLAUDE_ARGS_OUT: at("args.jsonl"), FAKE_CLAUDE_INPUT_OUT: at("inputs.jsonl"), FAKE_CODEX_RPC_LOG: at("rpc.jsonl") }, knobs);
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  const bins: Record<string, string> = { claude: join(FIX, "fake-claude"), codex: join(FIX, "fake-codex-app") };
  app.providers.which = (p) => bins[p] ?? null;
  app.providers.models = async (provider) => ({ provider, live: true, error: null, models: [] });
  const extra: string[] = [];
  /** Another Claude sign-in, signed in. */
  const add = async (label: string) => {
    const { id } = app.providers.addAccount("claude", label);
    const home = app.providers.accountDir("claude", id);
    extra.push(home);
    expect((await app.providers.refreshAccount("claude", id)).signedIn).toBe(true);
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
  const room = app.chats.create({ provider: "claude", name: "Importer", cwd: at("project"), permissionMode: "ask", model: OPUS });
  const id = app.chats.member(room.id)!.id;
  const kept = (home: string) => {
    const session = app.store.getMemberSession(id).sessionId as string;
    return claudeTranscriptPath(session, join(home, "projects"));
  };
  const chat = {
    app, dir, main, room, id, add, call, idle, kept,
    work: () => add("Work"),
    session: () => app.store.getMemberSession(id),
    now: () => app.store.getMember(id)!,
    say: (text: string) => app.engine.postHumanMessage(room.id, text, "iPhone"),
    ask: async (text: string) => { const m = chat.say(text); await idle(); return m; },
    switchTo: (account: string, more: Record<string, unknown> = {}) => call<SwitchResult>("POST", `/api/members/${id}/switch`, { provider: "claude" as ServiceAgent, account, model: OPUS, effort: null, ...more }),
    plan: (account: string, more: Record<string, string> = {}) => call<SwitchPlan>("GET", `/api/members/${id}/switch?${new URLSearchParams({ provider: "claude", account, model: OPUS, ...more })}`),
    hide: (messageId: string) => call<HideResult>("POST", `/api/messages/${messageId}/hide`, { hidden: true }),
    starts: () => lines<string[]>(at("args.jsonl")),
    got: () => lines<string>(at("inputs.jsonl")),
    codexGot: () => lines<any>(at("rpc.jsonl")).filter((r) => r.method === "turn/start").map((r) => String(r.params.input[0].text)), // eslint-disable-line @typescript-eslint/no-explicit-any
    said: () => app.store.listMessages(room.id).filter((m) => m.authorKind === "system").map((m) => m.text),
    messages: () => app.store.listMessages(room.id).filter((m) => m.authorKind !== "system"),
    /** What a sign-in's copy of the conversation holds, in order. */
    holds: (home: string) => lines<any>(kept(home)!).map((e) => String(e.message?.content?.[0]?.text ?? "")), // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  return chat;
}

describe("switching a chat to another Claude account", () => {
  test("it goes on in the same conversation there, with nothing retold", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    const session = h.session().sessionId as string;
    // A helper's transcript and a long output saved beside it.
    const beside = h.kept(h.main)!.slice(0, -".jsonl".length);
    mkdirSync(join(beside, "tool-results"), { recursive: true });
    writeFileSync(join(beside, "tool-results", "long.txt"), "a long output");
    expect(await h.plan(work.id)).toMatchObject({ same: true, back: false, rereads: "plan", messages: 0 });
    await h.switchTo(work.id);
    expect(h.said()).toEqual(["Switched from Claude Code (Main) to Claude Code (Work) on iPhone. It goes on in the same conversation."]);
    // The replies until now keep the name of the account that gave them.
    expect(h.messages().find((m) => m.authorKind === "agent")!.copy).toEqual({ kind: "reply", agent: "Claude Code (Main)", provider: "claude" });
    await h.ask("Now the exporter");
    expect(flag(h.starts()[1], "--resume")).toBe(session);
    expect(h.starts()[1]).toContain("--allow-account-switch");
    expect(h.got()[1]).toBe("Now the exporter");
    expect(made[1].home).toBe(work.home);
    expect(h.session()).toMatchObject({ sessionId: session });
    expect(h.session().moved).toBeUndefined();
    const all = h.holds(work.home);
    expect(all.filter((t) => ["Fix the importer", "Now the exporter"].includes(t))).toEqual(["Fix the importer", "Now the exporter"]);
    expect(readFileSync(join(kept(work.home, h), "tool-results", "long.txt"), "utf8")).toBe("a long output");
    // Where the conversation says that output was: it opens it there without asking.
    expect(made[1].readable).toContain(beside);
    // Main's own is as it was left: the Claude app still has that conversation.
    expect(h.holds(h.main)).toHaveLength(2);
  });

  test("and back: what was said on the other account is there, and doesn't come in twice", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    const session = h.session().sessionId;
    await h.switchTo(work.id);
    expect(h.app.store.getChat(h.room.id)!.localId).toBeNull(); // the Mac's own apps have nothing of what follows
    await h.ask("Now the exporter");
    await h.switchTo("default");
    expect(h.said().at(-1)).toBe("Switched from Claude Code (Work) to Claude Code (Main) on iPhone. It goes on in the same conversation.");
    expect(await h.app.chats.sync(h.room.id)).toBe(0); // still in the other folder
    await h.ask("And the docs");
    expect(flag(h.starts()[2], "--resume")).toBe(session as string);
    expect(h.got()[2]).toBe("And the docs");
    expect(made[2].home).toBe(h.main);
    expect(h.holds(h.main).filter((t) => /importer|exporter|docs/.test(t))).toEqual(["Fix the importer", "Now the exporter", "And the docs"]);
    expect(h.app.store.getChat(h.room.id)!.localId).toBe(session as string);
    const before = h.messages().length;
    await Bun.sleep(1700); // the chat notes where its transcript ends a moment after a reply (Chats.afterTurn)
    expect(await h.app.chats.sync(h.room.id)).toBe(0);
    expect(h.messages()).toHaveLength(before);
    // What someone says in the Claude app from now on still comes in.
    appendFileSync(h.kept(h.main)!, `${JSON.stringify({ type: "user", uuid: crypto.randomUUID(), sessionId: session, cwd: h.room.cwd, timestamp: new Date().toISOString(), message: { role: "user", content: "Said in the app" } })}\n`);
    expect(await h.app.chats.sync(h.room.id)).toBe(1);
  });

  test("there and back before anything was said: nothing moved", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    await h.switchTo(work.id);
    expect(h.session().moved).toMatchObject({ folder: join(h.main, "projects") });
    await h.switchTo("default");
    expect(h.session().moved).toBeUndefined();
    await h.ask("Go on");
    expect(flag(h.starts()[1], "--resume")).toBe(h.session().sessionId as string);
    expect(existsSync(join(work.home, "projects"))).toBe(false);
  });

  test("a limit in the middle of a reply: the other account carries on at once, knowing why", async () => {
    const h = hub({ FAKE_CLAUDE_RUN_LIMITS: "1" });
    const work = await h.work();
    await h.ask("Fix the importer");
    expect(h.now().status).toBe("waiting");
    const { turn } = await h.switchTo(work.id, { carryOn: true });
    expect(turn).not.toBeNull();
    await h.idle();
    expect(flag(h.starts()[1], "--resume")).toBe(h.session().sessionId as string);
    expect(h.got()[1]).toContain("the user switched this chat to another of their Claude accounts and asked you to carry on now");
    expect(h.got()[1]).toContain("Fix the importer");
    expect(h.now().status).toBe("idle");
  });

  test("another model there: the model it was kept on doesn't go along", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    h.app.store.setMemberSession(h.id, { ...h.session(), model: OPUS, modelRequested: null });
    await h.switchTo(work.id, { model: SONNET, effort: "high" });
    expect(h.said()[0]).toBe("Switched from Claude Code (Main) to Claude Code (Work) on iPhone. It goes on in the same conversation, on Sonnet 5.6.");
    await h.ask("Now the exporter");
    expect([flag(h.starts()[1], "--model"), flag(h.starts()[1], "--effort")]).toEqual([SONNET, "high"]);
    expect(flag(h.starts()[1], "--resume")).toBe(h.session().sessionId as string);
  });

  test("Codex in between: the second account takes up the first one's conversation, and is told the rest", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    const session = h.session().sessionId;
    await h.switchTo("default", { provider: "codex", model: null });
    await h.ask("Codex, the exporter please");
    const plan = await h.plan(work.id);
    expect(plan).toMatchObject({ same: false, back: true, messages: 2 });
    await h.switchTo(work.id);
    expect(h.said().at(-1)).toBe("Switched back from Codex to Claude Code (Work) on iPhone. It goes on where it left off, and knows what happened since.");
    await h.ask("And the docs");
    expect(flag(h.starts()[1], "--resume")).toBe(session as string);
    expect(h.got()[1]).toContain("Codex, the exporter please");
    expect(h.got()[1]).not.toContain("Fix the importer");
    expect(h.holds(work.home)[0]).toBe("Fix the importer");
  });

  test("a rewind right after it: it goes back in the copy", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    const second = await h.ask("Rename it too");
    await h.switchTo(work.id);
    await h.call("PATCH", `/api/messages/${second.id}`, { text: "Rename it to intake" });
    await h.idle();
    expect(made.at(-1)!.home).toBe(work.home);
    expect(h.got().at(-1)).toBe("Rename it to intake");
    const file = lines<{ uuid: string; parentUuid: string | null; message: { content: { text: string }[] } }>(h.kept(work.home)!);
    const at = (text: string) => file.find((e) => e.message.content[0].text === text)!;
    expect(at("Rename it to intake").parentUuid).toBe(at("Rename it too").parentUuid);
  });

  test("an older Claude Code without the option still goes on", async () => {
    const h = hub({ FAKE_CLAUDE_LACKS: "--allow-account-switch" });
    const work = await h.work();
    await h.ask("Fix the importer");
    await h.switchTo(work.id);
    await h.ask("Now the exporter");
    expect(h.starts().at(-1)).not.toContain("--allow-account-switch");
    expect(h.messages().at(-1)).toMatchObject({ authorKind: "agent", status: "done" });
    expect(h.holds(work.home)[0]).toBe("Fix the importer");
  });
});

describe("when the same conversation can't go on there", () => {
  test("its transcript is gone: a new one starts, told the whole chat, and the chat says so", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    await h.switchTo(work.id);
    rmSync(h.kept(h.main)!);
    await h.ask("Now the exporter");
    expect(flag(h.starts()[1], "--resume")).toBeNull();
    expect(h.got()[1]).toContain("Fix the importer");
    expect(h.got()[1]).toEndWith("Now the exporter");
    expect(h.said().at(-1)).toContain("couldn't go on in the same conversation");
    expect(h.messages().at(-1)).toMatchObject({ authorKind: "agent", status: "done" });
  });

  test("someone went on in it in the Claude app too: neither's words are lost", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    await h.switchTo(work.id);
    await h.ask("Now the exporter");
    const app = { type: "user", uuid: crypto.randomUUID(), sessionId: h.session().sessionId, cwd: h.room.cwd, message: { role: "user", content: "Said in the app" } };
    const mains = h.kept(h.main)!;
    appendFileSync(mains, `${JSON.stringify(app)}\n`);
    await h.switchTo("default");
    await h.ask("And the docs");
    expect(flag(h.starts()[2], "--resume")).toBeNull();
    expect(h.got()[2]).toContain("Now the exporter");
    expect(readFileSync(mains, "utf8")).toContain("Said in the app");
    expect(h.said().at(-1)).toContain("it went on in the Claude app too");
  });

  test("the Claude app has it open: nothing is written over, and Try again goes on once it's closed", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    await h.switchTo(work.id);
    await h.ask("Now the exporter");
    await h.switchTo("default");
    const session = h.session().sessionId as string;
    const before = readFileSync(h.kept(h.main)!, "utf8");
    ClaudeDriver.sessionsInUse = () => new Set([session]);
    await h.ask("And the docs");
    expect(h.messages().at(-1)).toMatchObject({ authorKind: "agent", status: "error" });
    expect(h.messages().at(-1)!.text).toContain("open in the Claude app right now");
    expect(readFileSync(h.kept(h.main)!, "utf8")).toBe(before);
    ClaudeDriver.sessionsInUse = () => new Set();
    await h.call("POST", `/api/rooms/${h.room.id}/retry`);
    await h.idle();
    expect(flag(h.starts().at(-1), "--resume")).toBe(session);
    expect(h.holds(h.main).filter((t) => /importer|exporter|docs/.test(t))).toEqual(["Fix the importer", "Now the exporter", "And the docs"]);
  });

  test("something is hidden from other models: the same model has it, another one is told the rest", async () => {
    const h = hub();
    const work = await h.work();
    const secret = await h.ask("Private project notes");
    await h.ask("Fix the visible counter");
    await h.hide(secret.id);
    expect(await h.plan(work.id)).toMatchObject({ same: true });
    expect(await h.plan(work.id, { model: SONNET })).toMatchObject({ same: false, hidden: 2 });
    await h.switchTo(work.id, { model: SONNET });
    await h.ask("Add a test");
    expect(flag(h.starts().at(-1), "--resume")).toBeNull();
    expect(h.got().at(-1)).toContain("Fix the visible counter");
    expect(h.got().at(-1)).not.toContain("Private project notes");
  });

  test("it holds more than the model does there: a note instead", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    h.app.store.db.query("UPDATE turns SET usage = json_set(usage, '$.contextTokens', 600000) WHERE member_id = ?").run(h.id);
    h.app.providers.knownModel = (_p, account) => ({ id: OPUS, label: "Opus 5.6", description: null, isDefault: true, efforts: [], defaultEffort: null, contextWindow: account === work.id ? 200_000 : 1_000_000 }) as never;
    expect(await h.plan(work.id)).toMatchObject({ same: false, window: 200_000 });
    await h.switchTo(work.id);
    await h.ask("Go on");
    expect(flag(h.starts()[1], "--resume")).toBeNull();
    expect(h.got()[1]).toContain("Fix the importer");
  });

  test("the account it came from is removed first: the conversation is brought before its folder goes", async () => {
    const h = hub();
    const work = await h.work();
    await h.switchTo(work.id);
    await h.ask("Fix the importer");
    const session = h.session().sessionId;
    await h.switchTo("default");
    await h.app.providers.removeAccount("claude", work.id);
    expect(existsSync(work.home)).toBe(false);
    await h.ask("Now the exporter");
    expect(existsSync(work.home)).toBe(false); // nothing makes it again
    expect(flag(h.starts()[1], "--resume")).toBe(session as string);
    expect(h.holds(h.main).filter((t) => /importer|exporter/.test(t))).toEqual(["Fix the importer", "Now the exporter"]);
  });
});

/** The folder beside a sign-in's copy of the chat's conversation. */
function kept(home: string, h: { kept: (home: string) => string | null }) {
  return h.kept(home)!.slice(0, -".jsonl".length);
}

// Claude Code deletes a conversation nobody used for 30 days, and people tidy up its folder.
describe("a chat whose conversation is gone", () => {
  /** The chat a while later: no process of its agent runs any more, and `file` is gone. */
  const later = async (h: ReturnType<typeof hub>, file: string) => {
    h.app.engine.endIdleNow(0);
    await Bun.sleep(80);
    rmSync(file);
  };
  const notices = (h: ReturnType<typeof hub>, roomId = h.room.id) =>
    h.app.store.listActivities(roomId, h.app.store.listMessages(roomId).flatMap((m) => m.turnId ?? [])).filter((a) => a.kind === "notice").map((a) => a.title);
  const LOST = "Claude Code couldn't find its earlier conversation";

  test("its next reply starts a new one that's told the whole chat, and says so", async () => {
    const h = hub();
    await h.ask("Fix the importer");
    await h.ask("Now the exporter");
    const old = h.session().sessionId as string;
    await later(h, h.kept(h.main)!);
    await h.ask("And the tests");
    expect(flag(h.starts().at(-2), "--resume")).toBe(old);
    expect(flag(h.starts().at(-1), "--resume")).toBeNull();
    const got = h.got().at(-1)!;
    expect(got).toContain("you, Claude Code, go on");
    expect(got).toContain("Fix the importer");
    expect(got).toContain("Now the exporter");
    expect(got).toEndWith("And the tests");
    expect(got.split("And the tests")).toHaveLength(2);
    expect(h.messages().at(-1)).toMatchObject({ authorKind: "agent", status: "done" });
    expect(h.session().sessionId).not.toBe(old);
    expect(notices(h)).toEqual([LOST]);
    // All of the chat is in a file too, which it reads without asking.
    const record = /is in (\/\S+chat-record\.md)/.exec(got)?.[1] ?? "";
    expect(readFileSync(record, "utf8")).toContain("Now the exporter");
    expect(made.at(-1)!.readable).toContain(join(record, ".."));
    // Told once: the next message comes alone, in the new conversation.
    await h.ask("Thanks");
    expect(h.got().at(-1)).toBe("Thanks");
    expect(notices(h)).toEqual([LOST]);
  });

  test("going back to an earlier message still works: it's told what's left of the chat", async () => {
    const h = hub();
    await h.ask("Fix the importer");
    const second = await h.ask("Now the exporter");
    await h.ask("And the tests");
    await later(h, h.kept(h.main)!);
    await h.call("PATCH", `/api/messages/${second.id}`, { text: "Now the docs" });
    await h.idle();
    const got = h.got().at(-1)!;
    expect(got).toContain("Fix the importer");
    expect(got).toEndWith("Now the docs");
    expect(got).not.toContain("exporter");
    expect(got).not.toContain("And the tests");
    expect(h.messages().at(-1)).toMatchObject({ authorKind: "agent", status: "done" });
  });

  test("a copy that hasn't said a word yet: it's told the chat, and never forks itself later", async () => {
    const h = hub();
    await h.ask("Fix the importer");
    const copy = await h.call<{ id: string }>("POST", `/api/chats/${h.room.id}/duplicate`, { provider: "claude", account: "default", model: OPUS, effort: null, helperModel: null, folder: "same", name: "Copy" });
    await later(h, h.kept(h.main)!);
    const ask = async (text: string) => { h.app.engine.postHumanMessage(copy.id, text, "iPhone"); await h.idle(); };
    await ask("Go on");
    expect(h.got().at(-1)).toContain("Fix the importer");
    expect(h.got().at(-1)).toEndWith("Go on");
    expect(notices(h, copy.id)).toEqual([LOST]);
    h.app.engine.endIdleNow(0);
    await Bun.sleep(80);
    await ask("Thanks");
    expect(h.got().at(-1)).toBe("Thanks");
    expect(h.starts().at(-1)).not.toContain("--fork-session");
  });

  test("what the person hid from other models is still this one's", async () => {
    const h = hub();
    const secret = await h.ask("The secret word is heron");
    await h.hide(secret.id);
    await later(h, h.kept(h.main)!);
    await h.ask("Go on");
    expect(h.got().at(-1)).toContain("heron");
    // Not in the file: that outlives a switch to another one.
    expect(readFileSync(/is in (\/\S+chat-record\.md)/.exec(h.got().at(-1)!)![1], "utf8")).not.toContain("heron");
  });

  test("the chat's folder changed: the conversation is found under the old one, and goes on", async () => {
    const h = hub();
    await h.ask("Fix the importer");
    const old = h.session().sessionId as string;
    h.app.engine.endIdleNow(0);
    await Bun.sleep(80);
    mkdirSync(join(h.dir, "elsewhere"));
    await h.call("PATCH", `/api/rooms/${h.room.id}`, { cwd: join(h.dir, "elsewhere") });
    await h.ask("Now the exporter");
    expect(h.got().at(-1)).toBe("Now the exporter");
    expect(flag(h.starts().at(-1), "--resume")).toBe(old);
    expect(h.messages().at(-1)).toMatchObject({ authorKind: "agent", status: "done" });
    expect(notices(h)).toEqual([]);
  });
});

describe("duplicating a chat onto another Claude account", () => {
  /** The copy the routes made, and what its agent was started with and given. */
  const copyTo = async (h: ReturnType<typeof hub>, account: string, more: Record<string, unknown> = {}) => {
    const room = await h.call<{ id: string; cwd: string }>("POST", `/api/chats/${h.room.id}/duplicate`, { provider: "claude", account, model: OPUS, effort: null, helperModel: null, folder: "same", name: "Copy", ...more });
    const id = h.app.chats.member(room.id)!.id;
    return {
      room, id,
      session: () => h.app.store.getMemberSession(id),
      ask: async (text: string) => { h.app.engine.postHumanMessage(room.id, text, "iPhone"); await h.idle(); },
    };
  };
  const files = (home: string, session: string) => claudeTranscriptPath(session, join(home, "projects"));

  for (const folder of ["same", "new"] as const) {
    test(`its agent remembers everything there, in ${folder === "same" ? "this chat's folder" : "a new folder"}`, async () => {
      const h = hub();
      const work = await h.work();
      await h.ask("Fix the importer");
      const session = h.session().sessionId as string;
      const copy = await copyTo(h, work.id, { folder });
      expect(copy.session()).toMatchObject({ sessionId: session, forkDone: false });
      expect(copy.session().handoff).toBeUndefined();
      expect(files(work.home, session)).not.toBeNull();
      await copy.ask("Now the exporter");
      const start = h.starts().at(-1)!;
      expect(flag(start, "--resume")).toBe(session);
      expect(start).toContain("--fork-session");
      expect(start).toContain("--allow-account-switch");
      expect(made.at(-1)!.home).toBe(work.home);
      expect(h.got().at(-1)).toBe("Now the exporter");
      const own = copy.session().sessionId as string;
      expect(own).not.toBe(session);
      expect(lines<any>(files(work.home, own)!).map((e) => String(e.message?.content?.[0]?.text ?? "")).filter((t) => /porter$/.test(t))).toEqual(["Fix the importer", "Now the exporter"]); // eslint-disable-line @typescript-eslint/no-explicit-any
      // The copy of the transcript made for that is gone, and the original's is as it was.
      expect(files(work.home, session)).toBeNull();
      expect(h.holds(h.main)).toHaveLength(2);
    });
  }

  test("two copies before either says a word: both go on", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    const [a, b] = [await copyTo(h, work.id), await copyTo(h, work.id)];
    for (const c of [a, b]) {
      await c.ask("Go on");
      expect(h.got().at(-1)).toBe("Go on");
      expect(c.session()).toMatchObject({ forkDone: true });
    }
  });

  test("a chat that was just switched, and hasn't answered there yet", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    await h.switchTo(work.id);
    expect(h.session().moved).toBeDefined();
    for (const account of [work.id, "default"]) {
      const copy = await copyTo(h, account);
      expect(copy.session()).toMatchObject({ sessionId: h.session().sessionId, forkDone: false });
      await copy.ask(`On ${account}`);
      expect(h.got().at(-1)).toBe(`On ${account}`);
      expect(made.at(-1)!.home ?? h.main).toBe(account === "default" ? h.main : work.home);
    }
  });

  test("another model there doesn't get what's hidden; the same one does", async () => {
    const h = hub();
    const work = await h.work();
    const secret = await h.ask("The secret word is heron");
    await h.ask("Fix the importer");
    await h.hide(secret.id);
    const other = await copyTo(h, work.id, { model: SONNET });
    expect(other.session().sessionId).toBeUndefined();
    expect(String(other.session().handoff)).toContain("Fix the importer");
    expect(String(other.session().handoff)).not.toContain("heron");
    expect((await copyTo(h, work.id)).session()).toMatchObject({ forkDone: false });
  });

  test("someone went on by themselves in that conversation there: the copy reads this chat instead", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    await h.switchTo(work.id);
    await h.ask("Now the exporter");
    await h.switchTo("default");
    await h.ask("And the tests");
    // In a terminal, on the second account.
    const there = h.kept(work.home)!;
    appendFileSync(there, `${JSON.stringify({ type: "user", uuid: "in-a-terminal", parentUuid: null, message: { role: "user", content: [{ type: "text", text: "Something else" }] } })}\n`);
    const was = readFileSync(there, "utf8");
    const copy = await copyTo(h, work.id);
    expect(copy.session().sessionId).toBeUndefined();
    expect(String(copy.session().handoff)).toContain("And the tests");
    expect(readFileSync(there, "utf8")).toBe(was);
  });

  test("the disk is full: the copy reads this chat instead", async () => {
    const h = hub();
    const work = await h.work();
    await h.ask("Fix the importer");
    mkdirSync(join(work.home), { recursive: true });
    rmSync(join(work.home, "projects"), { recursive: true, force: true });
    writeFileSync(join(work.home, "projects"), "not a folder"); // nothing can be written there
    const copy = await copyTo(h, work.id);
    expect(copy.session().sessionId).toBeUndefined();
    expect(String(copy.session().handoff)).toContain("Fix the importer");
  });
});
