// Switching a chat to another agent in the same chat, end to end, on the stand-ins for Claude Code and Codex.
import { afterAll, afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SwitchResult } from "@crosstalk/shared";
import { registerDriver } from "../src/agents";
import { ClaudeDriver } from "../src/agents/claude";
import { CodexDriver } from "../src/agents/codex";
import type { DriverContext } from "../src/agents/driver";
import { App } from "../src/app";
import { claudeProjectDirName } from "../src/local-sessions";
import { buildRoutes } from "../src/server";
import { endStarted } from "./standins";

setDefaultTimeout(30_000);
const FIX = join(import.meta.dir, "fixtures");
const KNOBS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "FAKE_CLAUDE_ARGS_OUT", "FAKE_CLAUDE_INPUT_OUT", "FAKE_CLAUDE_RUN_LIMITS", "FAKE_CODEX_RPC_LOG"];
const saved = KNOBS.map((k) => [k, process.env[k]] as const);
const inUse = ClaudeDriver.sessionsInUse;
const cleanups: (() => Promise<void> | void)[] = [];
/** The account folder and session each driver was made with: the fakes log neither. */
const made: { provider: string; home?: string; session: Record<string, unknown> }[] = [];
const noted = (ctx: DriverContext, key: string) => made.push({ provider: ctx.member.provider, home: ctx.env[key], session: { ...ctx.session } });
const lines = <T>(f: string): T[] => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : []);
/** The one session the stand-in for Claude Code ever starts. */
const SESSION = "11111111-2222-3333-4444-555555555555";
const flag = (args: string[] | undefined, name: string) => (args?.includes(name) ? args[args.indexOf(name) + 1] : null);

beforeEach(() => {
  made.length = 0;
  registerDriver("claude", (ctx) => (noted(ctx, "CLAUDE_CONFIG_DIR"), new ClaudeDriver(ctx, ctx.bin)));
  registerDriver("codex", (ctx) => (noted(ctx, "CODEX_HOME"), new CodexDriver(ctx, ctx.bin)));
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
  registerDriver("claude", (ctx) => {
    if (!ctx.bin) throw new Error("Claude Code isn't installed on the machine. Install it under Agents & sign-ins.");
    return new ClaudeDriver(ctx, ctx.bin);
  });
  registerDriver("codex", (ctx) => {
    if (!ctx.bin) throw new Error("Codex isn't installed on the machine. Install it under Agents & sign-ins.");
    return new CodexDriver(ctx, ctx.bin);
  });
});

function hub(knobs: Record<string, string> = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ct-takeover-")));
  const f = { args: join(dir, "args.jsonl"), inputs: join(dir, "inputs.jsonl"), rpc: join(dir, "rpc.jsonl") };
  // In process.env, not only the driver's: after a Codex reply the hub starts a Codex of its own (S/chats.ts:362-365, :543).
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: join(dir, "claude"), CODEX_HOME: join(dir, "codex-home"), FAKE_CLAUDE_ARGS_OUT: f.args, FAKE_CLAUDE_INPUT_OUT: f.inputs, FAKE_CODEX_RPC_LOG: f.rpc }, knobs);
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  app.providers.which = (p) => (p === "claude" ? join(FIX, "fake-claude") : p === "codex" ? join(FIX, "fake-codex-app") : null);
  // A model list request starts the fake Claude too (S/providers/claude.ts:37-40), shifting starts() and RUN_LIMITS.
  app.providers.models = async (provider) => ({ provider, live: true, error: null, models: [] });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => app.shutdown());
  const chat = app.chats.create({ provider: "claude", name: "Importer", cwd: join(dir, "project"), permissionMode: "full" });
  const id = app.chats.member(chat.id)!.id;
  return {
    app, chat, id,
    now: () => app.store.getMember(id)!,
    say: (text: string) => app.engine.postHumanMessage(chat.id, text, "iPhone"),
    idle: async () => { await Bun.sleep(20); await app.engine.whenIdle(); await Bun.sleep(20); },
    switchTo: async (provider: "claude" | "codex", more: { account?: string; carryOn?: boolean } = {}) => {
      const url = new URL(`http://hub/api/members/${id}/switch`);
      const route = buildRoutes(app).find((r) => r.method === "POST" && r.pattern.test(url.pathname))!;
      const body = { provider, account: "default", model: null, effort: null, ...more };
      return (await route.handler({ req: new Request(url.href, { method: "POST" }), url, params: { id }, device: { id: "dev", name: "iPhone" } as never, body: async () => body })) as SwitchResult;
    },
    /** Claude Code's transcript of a session, which the stand-in doesn't write: without it the hub starts a new session. */
    transcript: (session = SESSION, home = join(dir, "claude")) => {
      const at = join(home, "projects", claudeProjectDirName(chat.cwd));
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, `${session}.jsonl`), `${JSON.stringify({ type: "user", message: { role: "user", content: "hi" }, sessionId: session })}\n`);
    },
    starts: () => lines<string[]>(f.args),
    claudeGot: () => lines<string>(f.inputs),
    codexGot: () => lines<any>(f.rpc).filter((r) => r.method === "turn/start").map((r) => String(r.params.input[0].text)),
    replies: () => app.store.listMessages(chat.id).filter((m) => m.authorKind === "agent").map((m) => m.text),
  };
}

test("Claude Code to Codex and back, in one chat", async () => {
  const h = hub();
  h.say("Fix the importer");
  await h.idle();
  h.transcript();
  const [turn] = h.app.store.listTurns(h.chat.id);
  expect(h.app.store.listActivities(h.chat.id, [turn.id]).map((a) => [a.kind, a.title])).toEqual([["command", "ls -la"]]);
  await h.switchTo("codex");
  expect([h.now().id, h.now().provider, h.app.store.getRoom(h.chat.id)!.chat!.provider]).toEqual([h.id, "codex", "codex"]);
  h.say("Carry on");
  await h.idle();
  const [text] = h.codexGot();
  expect(text).toContain("Fix the importer");
  expect(text).toContain("ls -la"); // the step
  expect(text).toEndWith("\n\n---\n\nCarry on");
  expect(h.replies().at(-1)).toBe("Done.");
  // The Turn type has no provider; the column is stamped as each turn is made.
  expect(h.app.store.db.query("SELECT provider FROM turns WHERE room_id = ? ORDER BY created_at, rowid").all(h.chat.id)).toEqual([{ provider: "claude" }, { provider: "codex" }]);
  await h.switchTo("claude");
  h.say("And the docs?");
  await h.idle();
  expect(flag(h.starts()[1], "--resume")).toBe(SESSION);
  expect(h.claudeGot()[1]).toContain("Carry on"); // what happened meanwhile
  expect(h.claudeGot()[1]).toEndWith("\n\n---\n\nAnd the docs?");
});

test("out of messages in the middle of a job: Codex carries on at once", async () => {
  const h = hub({ FAKE_CLAUDE_RUN_LIMITS: "1" });
  h.say("Fix the importer");
  await h.idle();
  expect(h.now().status).toBe("waiting");
  await h.switchTo("codex", { carryOn: true });
  await h.idle();
  expect(h.app.engine.limitWaiting(h.chat.id)).toBeNull();
  expect(h.codexGot()).toHaveLength(1);
  expect(h.codexGot()[0]).toContain("Fix the importer");
});
