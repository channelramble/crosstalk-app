// A Codex helper agent that outlives the reply that started it (multi_agent_v2, Codex 0.160): when it finishes with no
// reply of the chat's running, its final answer is queued for the chat's next turn in the app-server's memory only
// (notify_parent_of_terminal_turn with trigger_turn false; the mailbox, core/src/session/input_queue.rs, is never written
// to the thread), and no turn starts. Ending that app-server (an idle end, a settings change replacing it) used to end a
// helper still working, or lose the answer: the next reply, on a fresh app-server, resumed the thread without it. Here the
// app-server is the fake (fixtures/fake-codex-app: HELPER_OUTLIVES), in a Codex home of its own: never the person's Codex
// or the Codex app's server, no sign-in, no paid request.

import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BackgroundTask, Member } from "@crosstalk/shared";
import { registerDriver } from "../src/agents";
import { CodexDriver } from "../src/agents/codex";
import type { ActivityInput, ApprovalRequest, DriverContext, TurnSink } from "../src/agents/driver";
import { App } from "../src/app";
import { endStarted } from "./standins";

setDefaultTimeout(30_000);
const FAKE = join(import.meta.dir, "fixtures", "fake-codex-app");
const ANSWER = "The tests pass: 412 of 412.";
const dirs: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanups.splice(0).reverse()) await f();
  await endStarted();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
afterAll(() => {
  // Back to what providers/all.ts registers.
  registerDriver("codex", (ctx) => {
    if (!ctx.bin) throw new Error("Codex isn't installed on the machine. Install it under Agents & sign-ins.");
    return new CodexDriver(ctx, ctx.bin);
  });
});

const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
};
async function until(cond: () => boolean, what: string, ms = 10_000) {
  for (const end = Date.now() + ms; !cond(); await Bun.sleep(10)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}
const lines = <T>(file: string): T[] => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : []);
type Rpc = { method?: string; params?: { input?: { text?: string }[] } };
/** What each turn/start sent Codex, in order. */
const turnTexts = (rpcLog: string) => lines<Rpc>(rpcLog).filter((m) => m.method === "turn/start").map((m) => m.params?.input?.[0]?.text ?? "");

/** The fake's knobs, in a folder of the test's own (a Codex home too: a chat never reaches the Codex app's server). */
function knobs(dir: string) {
  return { PATH: process.env.PATH ?? "", CODEX_HOME: join(dir, "codex-home"), FAKE_CODEX_RPC_LOG: join(dir, "rpc.jsonl"), FAKE_CODEX_MAILBOX_LOG: join(dir, "mailbox.jsonl"), FAKE_CODEX_HELPER_DONE: join(dir, "helper-done") };
}

/** The driver alone, with the hub's side played by the test. */
function driver(more: Record<string, string> = {}, chat: Partial<DriverContext> = {}) {
  const dir = temp("ct-codex-helpers-");
  const env = { ...knobs(dir), ...more };
  const reports: BackgroundTask[][] = [];
  const cards: string[] = [];
  /** Its steps and cards by the reply they came through, as its prompt. */
  const steps: (ActivityInput & { of: string })[] = [];
  const asked: string[] = [];
  /** Signs of life, by the reply they came through: the hub restarts an agent that gives none for 15 minutes. */
  const beats: string[] = [];
  const sink = (of: string) => ({ heartbeat: () => beats.push(of), text() {}, setText() {}, activity: (a: ActivityInput) => (steps.push({ of, ...a }), "a"), updateActivity() {}, approval: async (r: ApprovalRequest) => (cards.push(r.title), asked.push(of), "approve" as const), usage() {}, rateLimit() {}, status() {}, saveSession() {}, signal: new AbortController().signal }) as unknown as TurnSink;
  const ctx = {
    room: { id: "r1", name: "Release", cwd: dir, mode: "direct", leadMemberId: null, maxHops: 0, rounds: 1, parallel: false, createdAt: 0, updatedAt: 0, archived: false },
    member: { id: "m1", roomId: "r1", handle: "codex", provider: "codex", model: "gpt-test", role: "", permissionMode: "full", status: "idle", statusDetail: null, config: {}, createdAt: 0, position: 0 },
    session: {},
    mcp: { command: "true", args: [], env: {} },
    env,
    bin: FAKE,
    chat: { helper: null, notes: null },
    onTasks: (t: BackgroundTask[]) => reports.push(t),
    ...chat,
  } as unknown as DriverContext;
  const d = new CodexDriver(ctx, FAKE);
  cleanups.push(() => d.dispose());
  const turn = (prompt: string) => d.runTurn({ turnId: `t-${Math.random()}`, prompt, systemNote: null }, sink(prompt));
  return { d, env, reports, cards, steps, asked, beats, turn, helper: () => reports.at(-1)?.find((t) => t.id === "th-late"), finish: () => writeFileSync(env.FAKE_CODEX_HELPER_DONE, "") };
}

test("a helper that outlives its reply is background work until it finishes, and its app-server isn't ended under it", async () => {
  const h = driver();
  expect(await h.turn("Run the tests with a helper and tell me later. HELPER_OUTLIVES")).toEqual({ ok: true });
  // The reply is over; the helper still works. (Before, nothing said so: an idle end or a new setting ended it.)
  expect(h.helper()).toMatchObject({ kind: "local_agent", description: "Tests", status: "running", background: true });
  expect(h.d.canEndWhenIdle()).toBe(false);
  expect(h.d.carryNote()).toBeNull();
  h.finish();
  await until(() => h.helper()?.status === "completed", "the helper to finish");
  expect(h.d.canEndWhenIdle()).toBe(true);
  // Its answer waits for the chat's next turn, in this app-server only: said to any other that would take over.
  expect(h.d.carryNote()).toContain(ANSWER);
  // The next turn on the same app-server: Codex gives it the answer itself, so nothing more is said.
  expect(await h.turn("What did the tests say?")).toEqual({ ok: true });
  expect(lines<{ mail: { text: string }[] }>(h.env.FAKE_CODEX_MAILBOX_LOG).map((x) => x.mail.map((m) => m.text))).toEqual([[ANSWER]]);
  expect(turnTexts(h.env.FAKE_CODEX_RPC_LOG).at(-1)).not.toContain("helper agent of yours");
  expect(h.d.carryNote()).toBeNull();
});

test("a reply that waits for its helpers isn't taken for frozen while they work", async () => {
  const h = driver();
  const prompt = "Ask two helpers and wait for them. V2_MESSAGE_ROOT";
  expect(await h.turn(prompt)).toEqual({ ok: true });
  // While it waits, only the helpers' own threads say anything.
  expect(h.beats.length).toBeGreaterThan(2);
  expect(new Set(h.beats)).toEqual(new Set([prompt]));
});

test("an app-server that went before the next turn: that turn is told the helper's answer in words", async () => {
  const h = driver();
  await h.turn("Run the tests with a helper. HELPER_OUTLIVES");
  h.finish();
  await until(() => h.helper()?.status === "completed", "the helper to finish");
  // The app-server goes (it crashed, say): its mailbox with it.
  await (h.d as unknown as { rpc: { kill(): Promise<void> } }).rpc.kill();
  expect(await h.turn("What did the tests say?")).toEqual({ ok: true });
  const text = turnTexts(h.env.FAKE_CODEX_RPC_LOG).at(-1)!;
  expect(text).toStartWith("(Note from Crosstalk: a helper agent of yours finished while no reply of yours was running.");
  expect(text).toContain(`Tests:\n${ANSWER}`);
  expect(text).toEndWith("What did the tests say?");
  expect(lines(h.env.FAKE_CODEX_MAILBOX_LOG)).toEqual([]); // the new app-server had nothing of it
  expect(h.d.carryNote()).toBeNull();
});

test("a helper that finished before Codex had answered the reply's turn/start: the late answer to that doesn't take what the helper left", async () => {
  // The fake answers turn/start 150 ms late: the reply is over and the helper has finished by then. (Seen on Linux
  // without any delay: the answer and the helper's end were read in one go, and the helper's answer was dropped.)
  const h = driver({ FAKE_CODEX_TURN_DELAY: "150" });
  expect(await h.turn("Run the tests with a helper. HELPER_OUTLIVES")).toEqual({ ok: true });
  h.finish();
  await until(() => h.helper()?.status === "completed", "the helper to finish");
  expect(h.d.carryNote()).toContain(ANSWER);
  await until(() => lines<{ id?: number; method?: string }>(h.env.FAKE_CODEX_RPC_LOG).some((m) => m.method === "turn/start"), "the turn to be asked for");
  await Bun.sleep(300);
  // Still waiting for the chat's next turn: no turn has started since it was left.
  expect(h.d.carryNote()).toContain(ANSWER);
});

test("a helper whose end went unheard is found finished by reading its thread, so it never holds the chat for good", async () => {
  const was = CodexDriver.helperPollMs;
  CodexDriver.helperPollMs = 100;
  cleanups.push(() => void (CodexDriver.helperPollMs = was));
  const h = driver();
  await h.turn("Run the tests with a helper. HELPER_OUTLIVES");
  // As if the helper's turn/completed never reached the hub: the helper's thread says it's done.
  (h.d as unknown as { trackHelpers: (m: string, p: unknown) => void }).trackHelpers = () => {};
  h.finish();
  await until(() => h.helper()?.status === "completed", "the poll to find it finished", 3000);
  expect(h.d.canEndWhenIdle()).toBe(true);
  expect(h.d.carryNote()).toContain(ANSWER);
});

test("an earlier reply's helper given more work after Codex was started again is this reply's: it's listed while it works, and its command asks here", async () => {
  const { reports, cards, turn } = driver();
  expect(await turn("HELPER_MORE")).toEqual({ ok: true });
  expect(cards).toEqual(["npm test"]);
  expect(reports.map(([t]) => [t.description, t.status])).toEqual([["/root/tests", "running"], ["/root/tests", "completed"]]);
});

test("Auto-accept commands covers a helper that works on after its reply, which shows what it ran", async () => {
  const h = driver({ FAKE_CODEX_HELPER_RUNS: "npm test" }, { autoAcceptCommands: () => true });
  const first = "Run the tests with a helper. HELPER_OUTLIVES";
  await h.turn(first);
  h.finish();
  await until(() => h.helper()?.status === "completed", "the helper to finish");
  expect(h.d.carryNote()).toContain("Decision: accept");
  const ran = { kind: "command", title: "npm test", detail: "# Run by a helper, accepted automatically", status: "done" } as const;
  expect(h.steps).toEqual([{ of: first, ...ran }]);
  // Given more work by a later reply: its step is that one's.
  await h.turn("HELPER_MORE");
  expect(h.steps).toEqual([{ of: first, ...ran }, { of: "HELPER_MORE", ...ran }]);
  expect(h.cards).toEqual([]);
});

test("while another reply runs, a helper still asks through the one that started it", async () => {
  const h = driver({ FAKE_CODEX_HELPER_RUNS: "npm test" });
  const first = "Run the tests with a helper. HELPER_OUTLIVES";
  await h.turn(first);
  const second = h.turn("LONG_STEP: look at the docs");
  await until(() => h.steps.some((s) => s.of.startsWith("LONG_STEP")), "the long step");
  h.finish();
  await until(() => h.helper()?.status === "completed", "the helper to finish");
  expect([h.cards, h.asked]).toEqual([["npm test"], [first]]);
  await h.d.dispose();
  await second;
});

test("without it, a helper that works on after its reply asks, and goes on with the answer", async () => {
  const h = driver({ FAKE_CODEX_HELPER_RUNS: "npm test" });
  await h.turn("Run the tests with a helper. HELPER_OUTLIVES");
  h.finish();
  await until(() => h.helper()?.status === "completed", "the helper to finish");
  expect(h.cards).toEqual(["npm test"]);
  expect(h.d.carryNote()).toContain("Decision: accept");
});

test("with Can edit, a helper's edit in the chat's folder goes ahead too; one outside it asks, naming the file", async () => {
  for (const file of ["notes.md", "../notes.md"]) {
    const h = driver({ FAKE_CODEX_HELPER_EDITS: file });
    h.d.setPermissions("edits");
    await h.turn("Write it up with a helper. HELPER_OUTLIVES");
    h.finish();
    await until(() => h.helper()?.status === "completed", "the helper to finish");
    expect(h.d.carryNote()).toContain("Decision: accept");
    expect(h.cards).toEqual(file === "notes.md" ? [] : ["Edit ../notes.md"]);
  }
});

test("a helper given more work that runs on another model than the chat (picked before the chat's was changed) stops the reply", async () => {
  const { env, turn } = driver({ FAKE_CODEX_HELPER_MODEL: "gpt-mini" });
  expect((await turn("HELPER_MORE")).error).toBe("Codex gave more work to a helper agent from an earlier reply that runs on gpt-mini instead of gpt-test, so Crosstalk stopped this reply. Ask it to start a new helper for that.");
  await until(() => lines<{ method?: string; params?: { threadId?: string } }>(env.FAKE_CODEX_RPC_LOG).some((m) => m.method === "turn/interrupt" && m.params?.threadId === "th-late"), "the helper to be stopped");
});

test("in a chat: new settings wait for the helper, and once it's done the new app-server's first turn is told its answer", async () => {
  const dir = temp("ct-codex-helpers-hub-");
  const env = knobs(dir);
  const made: CodexDriver[] = [];
  registerDriver("codex", (ctx) => {
    const d = new CodexDriver({ ...ctx, env: { ...ctx.env, ...env } }, FAKE);
    made.push(d);
    return d;
  });
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  cleanups.push(() => app.shutdown());
  const chat = app.chats.create({ provider: "codex", name: "Release", cwd: join(dir, "project"), model: "gpt-test", permissionMode: "full" } as never);
  const member = app.store.listMembers(chat.id)[0];
  const now = (): Member => app.store.getMember(member.id)!;
  const notes = () => app.store.listMessages(chat.id).filter((m) => m.authorKind === "system").map((m) => m.text);
  const idle = async () => {
    await Bun.sleep(20);
    await app.engine.whenIdle();
    await Bun.sleep(20);
  };
  app.engine.postHumanMessage(chat.id, "Run the tests with a helper and tell me later. HELPER_OUTLIVES", "iPhone");
  await idle();
  await until(() => app.engine.tasksIn(chat.id)[member.id]?.some((t) => t.status === "running") ?? false, "the helper to be reported");
  expect(app.engine.busyWork()).toEqual([{ roomId: chat.id, memberId: member.id, why: "background" }]);
  // A new effort while the helper works: it waits for the helper (ending this app-server would end the helper).
  app.updateMember(member.id, { config: { ...now().config, effort: "high" } }, "iPhone");
  expect(now()).toMatchObject({ status: "working", statusDetail: "Finishing helpers before your new settings apply", held: { change: "settings", helpers: true } });
  writeFileSync(env.FAKE_CODEX_HELPER_DONE, "");
  await until(() => !now().held, "the change to apply");
  // The app-server that held the helper's answer is gone; what it held waits for the next turn, kept on the hub (a
  // restart keeps it too), so nothing holds a restart for it.
  expect(made).toHaveLength(1);
  expect(app.store.kvGet("carryNotes")).toContain(ANSWER);
  expect(app.engine.busyWork()).toEqual([]);
  app.engine.postHumanMessage(chat.id, "What did the tests say?", "iPhone");
  await idle();
  expect(made).toHaveLength(2);
  const text = turnTexts(env.FAKE_CODEX_RPC_LOG).at(-1)!;
  expect(text).toContain(ANSWER);
  expect(text).toContain("What did the tests say?");
  expect(lines(env.FAKE_CODEX_MAILBOX_LOG)).toEqual([]);
  expect(app.store.kvGet("carryNotes")).toBeNull();
  expect(notes().some((n) => n.includes("helper"))).toBe(false);
});

test("in a chat: a message while the helper works goes on its app-server at once, says when the new settings apply, and the helper is left working", async () => {
  // Helpers can work in the background while the person keeps iterating.
  const dir = temp("ct-codex-helpers-flow-");
  const env = knobs(dir);
  const made: CodexDriver[] = [];
  registerDriver("codex", (ctx) => {
    const d = new CodexDriver({ ...ctx, env: { ...ctx.env, ...env } }, FAKE);
    made.push(d);
    return d;
  });
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  cleanups.push(() => app.shutdown());
  const chat = app.chats.create({ provider: "codex", name: "Release", cwd: join(dir, "project"), model: "gpt-test", permissionMode: "full" } as never);
  const member = app.store.listMembers(chat.id)[0];
  const now = (): Member => app.store.getMember(member.id)!;
  const notes = () => app.store.listMessages(chat.id).filter((m) => m.authorKind === "system").map((m) => m.text);
  const replies = () => app.store.listMessages(chat.id).filter((m) => m.authorKind === "agent");
  const idle = async () => {
    await Bun.sleep(20);
    await app.engine.whenIdle();
    await Bun.sleep(20);
  };
  app.engine.postHumanMessage(chat.id, "Run the tests with a helper and tell me later. HELPER_OUTLIVES", "iPhone");
  await idle();
  await until(() => app.engine.tasksIn(chat.id)[member.id]?.some((t) => t.status === "running") ?? false, "the helper to be reported");
  app.updateMember(member.id, { config: { ...now().config, effort: "high" } }, "iPhone");
  expect(now().held).toEqual({ change: "settings", helpers: true });
  app.engine.postHumanMessage(chat.id, "While that runs, look at the docs", "iPhone");
  await idle();
  expect(replies()).toHaveLength(2);
  expect(made).toHaveLength(1);
  expect(notes()).toEqual(["Your new settings apply when Codex's helpers finish. Until then it answers with the settings it started with."]);
  expect(app.engine.tasksIn(chat.id)[member.id]?.some((t) => t.status === "running")).toBe(true);
  expect(now().held).toEqual({ change: "settings", helpers: true });
  // The helper finishes: the app-server goes, what it held goes to the next turn, on a new one.
  writeFileSync(env.FAKE_CODEX_HELPER_DONE, "");
  await until(() => !now().held, "the change to apply");
  app.engine.postHumanMessage(chat.id, "What did the tests say?", "iPhone");
  await idle();
  expect(made).toHaveLength(2);
  expect(turnTexts(env.FAKE_CODEX_RPC_LOG).at(-1)).toContain(ANSWER);
});

describe("what Codex may do, changed while a helper works on after its reply", () => {
  /** A chat on "Can edit" whose helper still works: it asks to run `npm test` once `finish` lets it. `stop`: you stopped its reply. */
  async function atWork(stop = false) {
    const dir = temp("ct-codex-may-");
    const env = { ...knobs(dir), FAKE_CODEX_HELPER_RUNS: "npm test" };
    const made: CodexDriver[] = [];
    registerDriver("codex", (ctx) => {
      const d = new CodexDriver({ ...ctx, env: { ...ctx.env, ...env } }, FAKE);
      made.push(d);
      return d;
    });
    const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
    cleanups.push(() => app.shutdown());
    const chat = app.chats.create({ provider: "codex", name: "Release", cwd: join(dir, "project"), model: "gpt-test", permissionMode: "edits" } as never);
    const member = app.store.listMembers(chat.id)[0];
    const say = async (text: string) => {
      app.engine.postHumanMessage(chat.id, text, "iPhone");
      await Bun.sleep(20);
      await app.engine.whenIdle();
      await Bun.sleep(20);
    };
    const helper = () => app.engine.tasksIn(chat.id)[member.id]?.[0]?.status;
    const started = say(`Run the tests with a helper and tell me later. HELPER_OUTLIVES${stop ? " LONG_STEP" : ""}`);
    await until(() => helper() === "running", "the helper to be reported");
    if (stop) await app.engine.stop(chat.id);
    await started;
    return {
      app,
      chat,
      made,
      say,
      helper,
      now: (): Member => app.store.getMember(member.id)!,
      change: (patch: Partial<Member>) => app.updateMember(member.id, { provider: "codex", expectedAccount: "default", ...patch }, "iPhone"),
      cards: () => app.store.listApprovals(chat.id),
      notes: () => app.store.listMessages(chat.id).filter((m) => m.authorKind === "system").map((m) => m.text),
      /** What the last reply was told it may do. */
      may: () => lines<{ method?: string; params?: { approvalPolicy?: string; sandboxPolicy?: { type: string } } }>(env.FAKE_CODEX_RPC_LOG).filter((m) => m.method === "turn/start").at(-1)?.params,
      finish: () => writeFileSync(env.FAKE_CODEX_HELPER_DONE, ""),
    };
  }

  test("Full access counts from the next reply, the helper works on, and Auto-accept commands answers what it still asks", async () => {
    const h = await atWork();
    h.change({ permissionMode: "full" });
    h.change({ autoAcceptCommands: true });
    // Nothing waits for the helper: the chat doesn't say it does.
    expect([h.now().status, h.now().held ?? null]).toEqual(["idle", null]);
    await h.say("While that runs, look at the docs");
    expect(h.may()).toMatchObject({ approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } });
    expect(h.helper()).toBe("running");
    h.finish();
    await until(() => h.helper() === "completed", "the helper to finish");
    expect(h.made[0].carryNote()).toContain("Decision: accept");
    expect(h.cards()).toEqual([]);
    expect(h.made).toHaveLength(1);
    expect(h.notes()).toEqual([]);
  });

  test("what a helper runs without asking is at once a step of the reply that started it, and the chat doesn't look busy for it", async () => {
    const h = await atWork();
    h.change({ permissionMode: "full" });
    h.change({ autoAcceptCommands: true });
    h.finish();
    await until(() => h.helper() === "completed", "the helper to finish");
    const { turnId } = h.app.store.listMessages(h.chat.id).find((m) => m.authorKind === "agent")!;
    expect(h.app.store.listActivities(h.chat.id, [turnId!]).map((a) => [a.title, a.detail])).toContainEqual(["npm test", "# Run by a helper, accepted automatically"]);
    expect(h.cards()).toEqual([]);
    expect(h.now().status).toBe("idle");
  });

  test("less than before waits for the helper, whatever the replies meanwhile were allowed", async () => {
    const h = await atWork();
    h.change({ permissionMode: "full" });
    await h.say("While that runs, look at the docs");
    h.change({ permissionMode: "auto" });
    expect(h.now().held).toEqual({ change: "permissions", helpers: true });
  });

  test("a new effort still waits for the helper; Full access picked with it doesn't", async () => {
    const h = await atWork();
    h.change({ config: { ...h.now().config, effort: "high" } });
    h.change({ permissionMode: "full" });
    expect(h.now().held).toEqual({ change: "settings", helpers: true });
    await h.say("While that runs, look at the docs");
    expect(h.may()).toMatchObject({ approvalPolicy: "never" });
    expect(h.now().held).toEqual({ change: "settings", helpers: true });
  });

  test("a helper's card closes when its Codex stops, or is ended with its helpers", async () => {
    for (const end of ["it stops", "Stop helpers"]) {
      const h = await atWork();
      h.finish();
      await until(() => h.cards().length === 1, "the card");
      if (end === "it stops") process.kill(h.made[0].pids()[0], "SIGKILL");
      else await h.app.engine.stopHelpers(h.chat.id);
      await until(() => h.cards()[0].status === "expired", "the card to close");
      expect(h.helper()).toBe("stopped");
    }
  });

  test("a helper's card stays when the reply it came up in ends, and what you always allow on it isn't asked again", async () => {
    const h = await atWork();
    h.app.engine.postHumanMessage(h.chat.id, "LONG_STEP: look at the docs", "iPhone");
    await until(() => h.app.store.listActivities(h.chat.id, h.app.engine.runningTurns(h.chat.id).map((t) => t.id)).some((a) => a.kind === "command" && a.status === "running"), "the long step");
    h.finish();
    await until(() => h.cards().length === 1, "the card");
    expect(h.now().status).toBe("approval");
    await h.app.engine.stop(h.chat.id);
    await h.app.engine.whenIdle();
    const [card] = h.cards();
    expect(card).toMatchObject({ title: "npm test", status: "pending", always: "Always allow this exact command", turnId: h.app.store.listMessages(h.chat.id).findLast((m) => m.authorKind === "agent")!.turnId });
    h.app.engine.decideApproval(card.id, "approve_always", "iPhone");
    await until(() => h.helper() === "completed", "the helper to finish");
    expect(h.made[0].carryNote()).toContain("Decision: accept");
    await h.say("HELPER_MORE");
    expect(h.app.store.listMessages(h.chat.id).at(-1)?.text).toContain("Decision: accept");
    expect(h.cards()).toHaveLength(1);
  });

  test("a helper that asks when no reply runs has a card in the chat, on the reply that started it, and goes on once it's answered: also after you stopped that reply", async () => {
    for (const stop of [false, true]) {
      const h = await atWork(stop);
      h.finish();
      await until(() => h.cards().length === 1, "the card");
      const [card] = h.cards();
      expect(card).toMatchObject({ kind: "command", title: "npm test", status: "pending", turnId: h.app.store.listMessages(h.chat.id).find((m) => m.authorKind === "agent")!.turnId });
      h.app.engine.decideApproval(card.id, "approve", "iPhone");
      await until(() => h.helper() === "completed", "the helper to finish");
      expect(h.made[0].carryNote()).toContain("Decision: accept");
      expect(h.now().status).toBe("idle");
    }
  });
});

describe("a message that goes into Codex's reply by itself while its helper works", () => {
  const MESSAGE = "ALSO delete the old build folder";
  /** A chat whose helper works and whose reply is on a long step: what a message meets while helpers work. `more`: the fake's knobs. */
  async function atWork(more: Record<string, string> = {}, permissionMode = "full") {
    const dir = temp("ct-codex-flow-");
    const env = { ...knobs(dir), ...more };
    const made: CodexDriver[] = [];
    registerDriver("codex", (ctx) => {
      const d = new CodexDriver({ ...ctx, env: { ...ctx.env, ...env } }, FAKE);
      made.push(d);
      return d;
    });
    const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
    cleanups.push(() => app.shutdown());
    const chat = app.chats.create({ provider: "codex", name: "Release", cwd: join(dir, "project"), model: "gpt-test", permissionMode } as never);
    const member = app.store.listMembers(chat.id)[0];
    const idle = async () => {
      await Bun.sleep(20);
      await app.engine.whenIdle();
      await Bun.sleep(20);
    };
    const rpc = (method: string) => lines<Rpc>(env.FAKE_CODEX_RPC_LOG).filter((m) => m.method === method);
    const helperStatus = () => app.engine.tasksIn(chat.id)[member.id]?.[0]?.status;
    app.engine.postHumanMessage(chat.id, "Run the tests with a helper and tell me later. HELPER_OUTLIVES", "iPhone");
    await idle();
    await until(() => helperStatus() === "running", "the helper to be reported");
    app.engine.postHumanMessage(chat.id, "LONG_STEP: run the long check", "iPhone");
    await until(() => app.store.listActivities(chat.id, app.engine.runningTurns(chat.id).map((t) => t.id)).some((a) => a.kind === "command" && a.status === "running"), "the long step");
    return {
      app,
      chat,
      member,
      env,
      made,
      idle,
      rpc,
      helperStatus,
      now: (): Member => app.store.getMember(member.id)!,
      notes: () => app.store.listMessages(chat.id).filter((m) => m.authorKind === "system").map((m) => m.text),
      say: (text: string) => app.engine.postHumanMessage(chat.id, text, "iPhone"),
      /** The message goes in with no tap: Codex has it by turn/steer, and the turn that waited for it is dropped. */
      goesIn: async () => {
        const yours = app.engine.postHumanMessage(chat.id, MESSAGE, "iPhone");
        await until(() => rpc("turn/steer").length === 1 && app.engine.queuedTurns(chat.id).length === 0, "the message to go in");
        return yours;
      },
      turnStarts: () => turnTexts(env.FAKE_CODEX_RPC_LOG).filter((t) => t.includes(MESSAGE)),
    };
  }

  test("it goes in with no tap, is read in that turn, and starts no turn of its own", async () => {
    const h = await atWork();
    const yours = await h.goesIn();
    const reply = h.app.engine.runningTurns(h.chat.id)[0];
    expect(h.app.engine.liveTurn(h.app.store.getTurn(reply.id)!).unread).toEqual([yours.id]);
    expect(h.turnStarts()).toEqual([]);
    expect(h.rpc("turn/steer")[0].params?.input?.[0]?.text).toBe(MESSAGE);
    expect(h.helperStatus()).toBe("running");
    await h.app.engine.stop(h.chat.id);
    await h.idle();
  });

  test("Full access picked meanwhile waits for that reply only, not for the helper, and the chat says so", async () => {
    const h = await atWork({}, "auto");
    h.app.updateMember(h.member.id, { permissionMode: "full" }, "iPhone");
    expect(h.now().held).toEqual({ change: "settings", helpers: false });
    await h.goesIn();
    await until(() => h.notes().length > 0, "the chat to say so");
    expect(h.notes()).toEqual(["Answering now with the settings Codex started with. Your changes apply from its next reply."]);
    await h.app.engine.stop(h.chat.id);
    await h.idle();
    expect([h.helperStatus(), h.now().held ?? null, h.made.length]).toEqual(["running", null, 1]);
  });

  test("Stop after it went in: the turn drops it, so it's unread again, nothing starts, and Try again delivers it once", async () => {
    const h = await atWork();
    const yours = await h.goesIn();
    await h.app.engine.stop(h.chat.id);
    await h.idle();
    // (Before: read as far as anyone could tell, with no "Not answered" under it, and Try again refused.)
    expect(h.now().readSeq).toBeLessThan(yours.seq);
    expect(h.turnStarts()).toEqual([]);
    expect(h.app.store.listTurns(h.chat.id).at(-1)?.status).toBe("stopped");
    h.app.engine.retry(h.chat.id);
    await h.idle();
    expect(h.turnStarts()).toHaveLength(1);
    expect(h.now().readSeq).toBeGreaterThanOrEqual(yours.seq);
    expect(h.app.store.listMessages(h.chat.id).filter((m) => m.authorKind === "agent").at(-1)?.text).toBe("Done.");
    // Nothing was asked of a new app-server, and the helper works on.
    expect(h.made).toHaveLength(1);
    expect(h.rpc("thread/resume")).toEqual([]);
    expect(h.helperStatus()).toBe("running");
  });

  test("Stop and answer my message: answered next, on the same app-server, with the helper working on", async () => {
    const h = await atWork();
    await h.goesIn();
    await h.app.engine.stop(h.chat.id, undefined, { keepWaiting: true });
    await h.idle();
    expect(h.turnStarts()).toHaveLength(1);
    expect(h.made).toHaveLength(1);
    expect(h.rpc("thread/resume")).toEqual([]);
    expect(h.helperStatus()).toBe("running");
  });

  test("a message Codex took in just as it stopped is read: it isn't given back or sent again", async () => {
    const h = await atWork({ FAKE_CODEX_TAKE_ON_INTERRUPT: "1" });
    const yours = await h.goesIn();
    await h.app.engine.stop(h.chat.id);
    await h.idle();
    expect(h.now().readSeq).toBeGreaterThanOrEqual(yours.seq);
    expect(() => h.app.engine.retry(h.chat.id)).toThrow();
    expect(h.turnStarts()).toEqual([]);
  });

  test("a turn that fails after it went in drops it too: unread, and Try again delivers it", async () => {
    const h = await atWork({ FAKE_CODEX_FAIL_ON_STEER: "1" });
    const yours = await h.goesIn();
    await h.idle();
    expect(h.now().status).toBe("error");
    expect(h.now().readSeq).toBeLessThan(yours.seq);
    h.app.engine.retry(h.chat.id);
    await h.idle();
    expect(h.turnStarts()).toHaveLength(1);
  });

  test("a message sent as the stopped turn winds down waits for that turn: the app-server, and the helper in it, stay", async () => {
    const h = await atWork({ FAKE_CODEX_STOP_MS: "400" });
    const stopping = h.app.engine.stop(h.chat.id);
    h.say(MESSAGE);
    await stopping;
    await h.idle();
    expect(h.turnStarts()).toHaveLength(1);
    expect(h.made).toHaveLength(1);
    expect(h.rpc("thread/resume")).toEqual([]);
    expect(h.helperStatus()).toBe("running");
    expect(h.notes()).toEqual([]);
  });
});

test("a stopped turn whose app-server never ends it: that goes after the grace time, the helper is listed as stopped, the chat says it's lost, once, and a fresh app-server answers", async () => {
  const dir = temp("ct-codex-stuck-");
  const env = { ...knobs(dir), FAKE_CODEX_STUCK_INTERRUPT: "1" };
  registerDriver("codex", (ctx) => new CodexDriver({ ...ctx, env: { ...ctx.env, ...env } }, FAKE));
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  cleanups.push(() => app.shutdown());
  const chat = app.chats.create({ provider: "codex", name: "Release", cwd: join(dir, "project"), model: "gpt-test", permissionMode: "full" } as never);
  const member = app.store.listMembers(chat.id)[0];
  const helperStatus = () => app.engine.tasksIn(chat.id)[member.id]?.[0]?.status;
  app.engine.postHumanMessage(chat.id, "Run the tests with a helper and tell me later. HELPER_OUTLIVES", "iPhone");
  await app.engine.whenIdle();
  await until(() => helperStatus() === "running", "the helper to be reported");
  app.engine.postHumanMessage(chat.id, "LONG_STEP: run the long check", "iPhone");
  await until(() => app.store.listActivities(chat.id, app.engine.runningTurns(chat.id).map((t) => t.id)).some((a) => a.kind === "command" && a.status === "running"), "the long step");
  const stopping = app.engine.stop(chat.id);
  app.engine.postHumanMessage(chat.id, "Do this instead", "iPhone");
  await stopping;
  await until(() => helperStatus() === "stopped", "the helper to be listed as stopped", 8000);
  await until(() => turnTexts(env.FAKE_CODEX_RPC_LOG).some((t) => t.includes("Do this instead")), "a fresh app-server to answer", 8000);
  await app.engine.whenIdle();
  expect(lines<Rpc>(env.FAKE_CODEX_RPC_LOG).filter((m) => m.method === "thread/resume")).toHaveLength(1);
  expect(app.store.listMessages(chat.id).filter((m) => m.authorKind === "system").map((m) => m.text)).toEqual(['Codex\'s process ended. It was running the helper "Tests" in the background. That ended with the old process, so what it was doing is lost: ask again if you still need it.']);
  expect(app.engine.busyWork()).toEqual([]);
});

test("an app-server that goes with a helper at work: it's listed as stopped, the chat says it's lost, and a change held for it applies", async () => {
  const dir = temp("ct-codex-helpers-gone-");
  const env = knobs(dir);
  const made: CodexDriver[] = [];
  registerDriver("codex", (ctx) => {
    const d = new CodexDriver({ ...ctx, env: { ...ctx.env, ...env } }, FAKE);
    made.push(d);
    return d;
  });
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  cleanups.push(() => app.shutdown());
  const chat = app.chats.create({ provider: "codex", name: "Release", cwd: join(dir, "project"), model: "gpt-test", permissionMode: "full" } as never);
  const member = app.store.listMembers(chat.id)[0];
  const now = (): Member => app.store.getMember(member.id)!;
  app.engine.postHumanMessage(chat.id, "Run the tests with a helper and tell me later. HELPER_OUTLIVES", "iPhone");
  await app.engine.whenIdle();
  await until(() => app.engine.tasksIn(chat.id)[member.id]?.some((t) => t.status === "running") ?? false, "the helper to be reported");
  app.updateMember(member.id, { config: { ...now().config, effort: "high" } }, "iPhone");
  expect(now().held).toEqual({ change: "settings", helpers: true });
  await (made[0] as unknown as { rpc: { kill(): Promise<void> } }).rpc.kill();
  await until(() => !now().held, "the change to apply");
  const said = app.store.listMessages(chat.id).filter((m) => m.authorKind === "system").map((m) => m.text);
  expect(said).toEqual(['Codex\'s process ended. It was running the helper "Tests" in the background. That ended with the old process, so what it was doing is lost: ask again if you still need it.']);
  expect(now()).toMatchObject({ status: "idle", statusDetail: null });
  expect(app.engine.busyWork()).toEqual([]);
});

test("a hub stopping takes what an app-server held for the chat's next turn, for the next hub to say", async () => {
  const dir = temp("ct-codex-helpers-stop-");
  const env = knobs(dir);
  registerDriver("codex", (ctx) => new CodexDriver({ ...ctx, env: { ...ctx.env, ...env } }, FAKE));
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  let closed = false;
  cleanups.push(() => (closed ? undefined : app.shutdown()));
  const chat = app.chats.create({ provider: "codex", name: "Release", cwd: join(dir, "project"), model: "gpt-test", permissionMode: "full" } as never);
  const member = app.store.listMembers(chat.id)[0];
  app.engine.postHumanMessage(chat.id, "Run the tests with a helper and tell me later. HELPER_OUTLIVES", "iPhone");
  await app.engine.whenIdle();
  writeFileSync(env.FAKE_CODEX_HELPER_DONE, "");
  await until(() => app.engine.tasksIn(chat.id)[member.id]?.some((t) => t.status === "completed") ?? false, "the helper to finish");
  expect(app.store.kvGet("carryNotes")).toBeNull();
  await app.engine.shutdown();
  // With the reply that started the helper, which its answer belongs to.
  const [kept] = JSON.parse(app.store.kvGet("carryNotes")!)[member.id];
  expect(kept.text).toContain(ANSWER);
  expect(kept.of).toEqual([app.store.listMessages(chat.id).find((m) => m.authorKind === "agent")!.turnId]);
  await app.shutdown();
  closed = true;
});

test("two helpers' answers that wait together are kept apart, each with the reply that started its helper", async () => {
  const dir = temp("ct-codex-helpers-apart-");
  const env = knobs(dir);
  const made: CodexDriver[] = [];
  registerDriver("codex", (ctx) => {
    const d = new CodexDriver({ ...ctx, env: { ...ctx.env, ...env } }, FAKE);
    made.push(d);
    return d;
  });
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  cleanups.push(() => app.shutdown());
  const chat = app.chats.create({ provider: "codex", name: "Release", cwd: join(dir, "project"), model: "gpt-test", permissionMode: "full" } as never);
  const member = app.store.listMembers(chat.id)[0];
  const heard = (method: string, p: unknown) => (made[0] as unknown as { trackHelpers(m: string, p: unknown): void }).trackHelpers(method, p);
  const replies: string[] = [];
  for (const name of ["Importer", "Docs"]) {
    app.engine.postHumanMessage(chat.id, `Check the ${name} with a helper`, "iPhone");
    await app.engine.whenIdle();
    replies.push(app.store.listMessages(chat.id).findLast((m) => m.authorKind === "agent")!.turnId!);
    heard("thread/started", { thread: { id: name, agentNickname: name, parentThreadId: app.store.getMemberSession(member.id).threadId } });
    await Bun.sleep(5);
  }
  for (const name of ["Importer", "Docs"]) {
    heard("item/completed", { threadId: name, item: { type: "agentMessage", text: `${name} works.` } });
    heard("turn/completed", { threadId: name, turn: { status: "completed" } });
  }
  await app.engine.shutdown();
  const kept: { text: string; of: string[] }[] = JSON.parse(app.store.kvGet("carryNotes")!)[member.id];
  expect(kept.map((n) => [n.text.match(/\w+ works\./g), n.of])).toEqual([[["Importer works."], [replies[0]]], [["Docs works."], [replies[1]]]]);
});
