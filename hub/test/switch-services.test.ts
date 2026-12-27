// Switching a one-agent chat to other accounts, AI services and agents, end to end on their stand-ins: a second account, an
// API key, a model server of your own, Crosstalk's own agent and OpenCode. What goes along, what doesn't, and what's kept.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HideResult, Member, ServiceAgent, SwitchPlan, SwitchResult } from "@crosstalk/shared";
import { registerDriver } from "../src/agents";
import { BuiltinDriver } from "../src/agents/builtin";
import { ClaudeDriver } from "../src/agents/claude";
import { CodexDriver } from "../src/agents/codex";
import type { DriverContext } from "../src/agents/driver";
import { OpenCodeDriver } from "../src/agents/opencode";
import { App } from "../src/app";
import { registerProvider } from "../src/providers";
import { claudeProvider } from "../src/providers/claude";
import type { NewChat } from "../src/chats";
import { claudeProjectDirName } from "../src/local-sessions";
import { buildRoutes } from "../src/server";
import { recordPath } from "../src/takeoverRecord";
import { fakeRefuseless, type RefuselessReply } from "./fixtures/fake-refuseless";
import { endStarted } from "./standins";

setDefaultTimeout(30_000);
const FIX = join(import.meta.dir, "fixtures");
const KNOBS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "FAKE_CLAUDE_ARGS_OUT", "FAKE_CLAUDE_INPUT_OUT", "FAKE_CLAUDE_RUN_LIMITS", "FAKE_CODEX_RPC_LOG", "FAKE_OC_SCRIPT", "FAKE_OC_LOG"];
const saved = KNOBS.map((k) => [k, process.env[k]] as const);
const inUse = ClaudeDriver.sessionsInUse;
const cleanups: (() => Promise<void> | void)[] = [];
/** What each driver was made with: the stand-ins log neither the account nor what's kept of the conversation. */
const made: { provider: string; env: Record<string, string>; session: Record<string, unknown>; readable: string[] }[] = [];
const noted = (ctx: DriverContext) => made.push({ provider: ctx.member.provider, env: ctx.env, session: { ...ctx.session }, readable: ctx.chat?.readable ?? [] });
const lines = <T>(f: string): T[] => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : []);
/** The one session the stand-in for Claude Code ever starts. */
const SESSION = "11111111-2222-3333-4444-555555555555";
const flag = (args: string[] | undefined, name: string) => (args?.includes(name) ? args[args.indexOf(name) + 1] : null);
const KEY = "abl_test_key_0001";
const MODEL = "deepseek-v4.1-flash-abliterated";


beforeEach(() => {
  made.length = 0;
  registerDriver("claude", (ctx) => (noted(ctx), new ClaudeDriver(ctx, ctx.bin)));
  registerDriver("codex", (ctx) => (noted(ctx), new CodexDriver(ctx, ctx.bin)));
  registerDriver("builtin", (ctx) => (noted(ctx), new BuiltinDriver(ctx, { browserUrl: async () => null })));
  registerDriver("opencode", (ctx) => (noted(ctx), new OpenCodeDriver(ctx, ctx.bin, { browserUrl: async () => null, settleMs: 0 })));
  ClaudeDriver.sessionsInUse = () => new Set();
});
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  ClaudeDriver.sessionsInUse = inUse;
  for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  await endStarted();
});
afterAll(() => {
  // Back to what providers/all.ts registers.
  const need = (ctx: DriverContext, name: string) => {
    if (!ctx.bin) throw new Error(`${name} isn't installed on this machine. Install it under Agents & sign-ins.`);
    return ctx.bin;
  };
  registerDriver("claude", (ctx) => new ClaudeDriver(ctx, need(ctx, "Claude Code")));
  registerDriver("codex", (ctx) => new CodexDriver(ctx, need(ctx, "Codex")));
  registerDriver("builtin", (ctx) => new BuiltinDriver(ctx));
  registerDriver("opencode", (ctx) => new OpenCodeDriver(ctx, need(ctx, "OpenCode")));
});

function hub(knobs: Record<string, string> = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ct-switch-to-")));
  const at = (name: string) => join(dir, name);
  const home = { claude: at("claude"), codex: at("codex-home") };
  const said = { u: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OpenCode looked at it." } } };
  writeFileSync(at("oc.json"), JSON.stringify({ prompts: [[said], [said], [said], [said]] }));
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: home.claude, CODEX_HOME: home.codex, FAKE_CLAUDE_ARGS_OUT: at("args.jsonl"), FAKE_CLAUDE_INPUT_OUT: at("inputs.jsonl"), FAKE_CODEX_RPC_LOG: at("rpc.jsonl"), FAKE_OC_SCRIPT: at("oc.json"), FAKE_OC_LOG: at("oc.jsonl") }, knobs);
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  const bins: Record<string, string> = { claude: join(FIX, "fake-claude"), codex: join(FIX, "fake-codex-app"), opencode: join(FIX, "fake-opencode-acp") };
  app.providers.which = (p) => bins[p] ?? null;
  // A model list request starts the fake Claude too, shifting starts() and FAKE_CLAUDE_RUN_LIMITS.
  app.providers.models = async (provider) => ({ provider, live: true, error: null, models: [] });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => app.shutdown());
  const routes = buildRoutes(app);
  /** One request to the hub's API, as the app on the phone makes it. */
  const call = async <T>(method: string, path: string, body: unknown = {}): Promise<T> => {
    const url = new URL(path, "http://hub");
    const r = routes.find((x) => x.method === method && x.pattern.test(url.pathname))!;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, r.pattern.exec(url.pathname)![i + 1]]));
    return (await r.handler({ req: new Request(url.href, { method }), url, params, device: { id: "dev", name: "iPhone" } as never, body: async () => body })) as T;
  };
  const idle = async () => { await Bun.sleep(20); await app.engine.whenIdle(); await Bun.sleep(20); };
  const rpc = () => lines<any>(at("rpc.jsonl")); // eslint-disable-line @typescript-eslint/no-explicit-any
  const oc = () => lines<any>(at("oc.jsonl")); // eslint-disable-line @typescript-eslint/no-explicit-any
  return {
    app, dir, home, call, idle,
    claude: { starts: () => lines<string[]>(at("args.jsonl")), got: () => lines<string>(at("inputs.jsonl")) },
    codex: { calls: (method: string) => rpc().filter((r) => r.method === method).map((r) => r.params), got: () => rpc().filter((r) => r.method === "turn/start").map((r) => String(r.params.input[0].text)) },
    opencode: { calls: (method: string) => oc().filter((r) => r.method === method).map((r) => r.params), got: () => oc().filter((r) => r.method === "session/prompt").map((r) => String(r.params.prompt[0].text)) },
    /** An AI service as an account of Crosstalk's own agent or OpenCode; `chats`: each request it got. */
    service: (provider: "builtin" | "opencode", replies: RefuselessReply[] = [], label = "Refuseless") => {
      const fake = fakeRefuseless({ key: KEY, replies });
      cleanups.push(() => void fake.stop());
      const { id } = app.providers.setEndpointAccount(provider, { label, baseUrl: fake.base, apiKey: KEY, models: [MODEL], contextWindow: 1_048_576, protocol: "chat" });
      return { id, chats: fake.state.chats };
    },
    /** A chat with one agent, and what the person does in it. */
    chat: (start: Partial<NewChat> = {}) => {
      const room = app.chats.create({ provider: "claude", name: "Importer", cwd: at("project"), permissionMode: "full", ...start });
      const { id } = app.chats.member(room.id)!;
      const now = () => app.store.getMember(id)!;
      const texts = (kind: string) => app.store.listMessages(room.id).filter((m) => m.authorKind === kind).map((m) => m.text);
      const chat = {
        room, id, now,
        session: () => app.store.getMemberSession(id),
        parked: () => app.store.parkedSessions(id),
        say: (text: string) => app.engine.postHumanMessage(room.id, text, "iPhone"),
        /** Sends a message and waits for the answer. */
        ask: async (text: string) => {
          const m = chat.say(text);
          await idle();
          return m;
        },
        switchTo: (provider: ServiceAgent, more: { account?: string; model?: string | null; effort?: string | null; carryOn?: boolean; stop?: boolean } = {}) => call<SwitchResult>("POST", `/api/members/${id}/switch`, { provider, account: "default", model: null, effort: null, ...more }),
        plan: (provider: ServiceAgent, more: Record<string, string> = {}) => call<SwitchPlan>("GET", `/api/members/${id}/switch?${new URLSearchParams({ provider, account: "default", ...more })}`),
        patch: (body: Record<string, unknown>) => call<Member>("PATCH", `/api/members/${id}`, body),
        hide: (messageId: string, hidden = true) => call<HideResult>("POST", `/api/messages/${messageId}/hide`, { hidden }),
        /** Crosstalk's own lines in the chat. */
        said: () => texts("system"),
        replies: () => texts("agent"),
        /** Claude Code's transcript of its session here, which the stand-in doesn't write: without it the hub starts a new one. */
        transcript: (home: string, session = SESSION) => {
          const dir = join(home, "projects", claudeProjectDirName(room.cwd));
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, `${session}.jsonl`), `${JSON.stringify({ type: "user", message: { role: "user", content: "hi" }, sessionId: session })}\n`);
        },
      };
      return chat;
    },
  };
}

describe("another account of the same agent", () => {
  test("a second Claude account and back: one conversation, in the folder of whoever answers", async () => {
    const h = hub();
    const work = h.app.providers.addAccount("claude", "Work").id;
    const workHome = h.app.providers.accountDir("claude", work);
    registerProvider(claudeProvider);
    expect(h.app.providers.account("claude", work).signedIn).toBe(false);
    expect((await h.app.providers.refreshAccount("claude", work)).signedIn).toBe(true);
    const c = h.chat();
    await c.ask("Fix the importer");
    c.transcript(h.home.claude);
    await c.switchTo("claude", { account: work });
    expect(c.said()[0]).toContain("to Claude Code (Work)");
    await c.ask("Now the exporter");
    expect(h.claude.got()[1]).toBe("Now the exporter");
    expect(flag(h.claude.starts()[1], "--resume")).toBe(SESSION);
    expect(made[1].env.CLAUDE_CONFIG_DIR).toBe(workHome);
    expect(await c.plan("claude")).toMatchObject({ same: true, back: false, rereads: "plan" });
    await c.switchTo("claude");
    await c.ask("And the docs?");
    expect(flag(h.claude.starts()[2], "--resume")).toBe(SESSION);
    expect(h.claude.got()[2]).toBe("And the docs?");
    expect(made[2].env.CLAUDE_CONFIG_DIR).toBe(h.home.claude);
  });

  test("with nothing to go on in there, the second account is told the chat, and each goes back to its own conversation", async () => {
    const h = hub();
    const work = h.app.providers.addAccount("claude", "Work").id;
    registerProvider(claudeProvider);
    await h.app.providers.refreshAccount("claude", work);
    const c = h.chat();
    await c.ask("Fix the importer"); // its transcript isn't there (the stand-in writes none)
    await c.switchTo("claude", { account: work });
    await c.ask("Now the exporter");
    expect(h.claude.got()[1]).toContain("Fix the importer");
    expect(flag(h.claude.starts()[1], "--resume")).toBeNull();
    expect(made[1].readable).toContain(join(recordPath(c.id), ".."));
    c.transcript(h.home.claude);
    expect((await c.plan("claude")).back).toBe(true);
    await c.switchTo("claude");
    await c.ask("And the docs?");
    expect(flag(h.claude.starts()[2], "--resume")).toBe(SESSION);
    expect(h.claude.got()[2]).toContain("Now the exporter");
    expect(h.claude.got()[2]).not.toContain("Fix the importer");
  });
});

for (const provider of ["builtin", "opencode"] as const) {
  test(`switching to a service with ${provider} sends visible context and leaves hidden text behind`, async () => {
    const h = hub();
    const service = h.service(provider);
    const c = h.chat();
    const hidden = await c.ask("Private project notes");
    await c.hide(hidden.id);
    await c.ask("Fix the visible counter");
    const account = service.id;
    const plan = await c.plan(provider, { account, model: MODEL });
    expect(plan.hidden).toBe(2);
    await c.switchTo(provider, { account, model: MODEL });
    await c.ask("Add a test too");
    expect(c.now().provider).toBe(provider);
    const got = provider === "builtin" ? JSON.stringify(service.chats) : h.opencode.got().join(" ");
    expect(got).toContain("Fix the visible counter");
    expect(got).toContain("Add a test too");
    expect(got).not.toContain("Private project notes");
    expect(readFileSync(recordPath(c.id), "utf8")).not.toContain("Private project notes");
    expect(c.replies().at(-1)).toContain(provider === "builtin" ? "Done." : "OpenCode looked at it.");
    await c.switchTo("codex");
    await c.ask("Review that test");
    expect(h.codex.got()[0]).toContain("Fix the visible counter");
    expect(h.codex.got()[0]).not.toContain("Private project notes");
  });
}
