import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Member, Room } from "@crosstalk/shared";
import type { TurnSink } from "../src/agents/driver";
import { CodexDriver } from "../src/agents/codex";

/**
 * What a Codex chat is set to (what Codex may do, the model, the effort) goes with every reply: a thread runs on as its
 * last turn left it, and that can have been one of the Codex app's, on settings of its own.
 */
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const EDITS = { approvalPolicy: "untrusted", sandboxPolicy: { type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } };
const FULL = { approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } };
const MODELS = [
  { id: "gpt-sol", model: "gpt-sol", isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: ["low", "high", "ultra"].map((reasoningEffort) => ({ reasoningEffort, description: "" })) },
  { id: "gpt-luna", model: "gpt-luna", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"].map((reasoningEffort) => ({ reasoningEffort, description: "" })) },
];

/**
 * The Codex app's server, as Codex 0.169 runs it while the Codex app has the chat's thread open: the thread (`runs`) goes
 * on as its last turn left it, a resume's settings are ignored (the answer says what the thread has), and what a turn
 * names counts from that turn on. A message with RUN runs a command, which asks first when the thread's settings say so;
 * one with HELP starts a helper, which runs on the thread's model and effort.
 * `own`: the person's own Codex settings (config.toml). `named`: what each turn said of the settings. `says`: a message
 * said in the Codex app, which brings settings of its own. `allows`: the one approval policy a company's rules leave (and
 * no Full access): a turn that names another is refused.
 */
function codexApp(left: Json = {}, own: Json = {}) {
  const home = mkdtempSync("/tmp/ct-cs-"); // a socket's path has to be short
  dirs.push(home);
  mkdirSync(join(home, "app-server-control"), { recursive: true });
  const runs: Json = { ...EDITS, approvalsReviewer: "user", model: "gpt-sol", effort: null, ...left };
  const named: Json[] = [];
  const asks = new Map<number, () => void>();
  let ws: { send: (s: string) => unknown } | null = null;
  let n = 0;
  const send = (o: object) => void ws?.send(JSON.stringify({ jsonrpc: "2.0", ...o }));
  const change = (to: Json) => {
    Object.assign(runs, to);
    send({ method: "thread/settings/updated", params: { threadId: "th-app", threadSettings: runs } });
  };
  const answer = () => ({ thread: { id: "th-app" }, model: runs.model, reasoningEffort: runs.effort, approvalPolicy: runs.approvalPolicy, sandbox: runs.sandboxPolicy, approvalsReviewer: runs.approvalsReviewer });
  const app = { home, runs, named, allows: null as string | null, says: async (to: Json) => (change(to), Bun.sleep(20)), stop: () => server.stop(true) };
  const server = Bun.serve({
    unix: join(home, "app-server-control", "app-server-control.sock"),
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no", { status: 400 })),
    websocket: {
      open: (w) => void (ws = w),
      message(_, raw) {
        const m = JSON.parse(String(raw));
        if (!m.method) return asks.get(m.id)?.();
        switch (m.method) {
          case "initialize":
            return send({ id: m.id, result: { userAgent: "crosstalk/0.169.0 (Mac OS 27.0.1; arm64) unknown (crosstalk; 0.1.0)" } });
          case "config/read":
            return send({ id: m.id, result: { config: own } });
          case "model/list":
            return send({ id: m.id, result: { data: MODELS } });
          case "thread/resume":
            return send({ id: m.id, result: answer() });
          case "thread/read":
            return send({ id: m.id, result: { thread: { id: m.params.threadId, model: runs.model, reasoningEffort: runs.effort, turns: [] } } });
          case "turn/start": {
            const { approvalPolicy, sandboxPolicy, approvalsReviewer, model, effort } = m.params;
            if (app.allows && ((approvalPolicy ?? app.allows) !== app.allows || sandboxPolicy?.type === "dangerFullAccess")) return send({ id: m.id, error: { code: -32600, message: `\`${approvalPolicy}\` is not in the allowed set [${app.allows}]` } });
            const says = Object.fromEntries(Object.entries({ approvalPolicy, sandboxPolicy, approvalsReviewer, model, effort }).filter(([, v]) => v !== undefined));
            named.push(says);
            change(says);
            const at = { threadId: "th-app", turnId: `tu-${++n}` };
            const end = () => send({ method: "turn/completed", params: { threadId: at.threadId, turn: { id: at.turnId, status: "completed" } } });
            send({ id: m.id, result: { turn: { id: at.turnId } } });
            if (String(m.params.input[0].text).includes("HELP")) send({ method: "item/completed", params: { ...at, item: { type: "subAgentActivity", id: `help-${n}`, kind: "started", agentThreadId: `th-helper-${n}`, agentPath: "/root/tests", model: runs.model, reasoningEffort: runs.effort } } });
            const careful = runs.approvalPolicy === "untrusted" || (runs.approvalPolicy !== "never" && runs.sandboxPolicy.type === "readOnly");
            if (!String(m.params.input[0].text).includes("RUN") || !careful || runs.approvalsReviewer !== "user") return end();
            asks.set(++n, end);
            return send({ id: n, method: "item/commandExecution/requestApproval", params: { ...at, itemId: "cmd-1", kind: "command", command: "touch notes.txt", cwd: "/tmp" } });
          }
          default:
            if (m.id !== undefined) send({ id: m.id, result: {} });
        }
      },
    },
  });
  return app;
}

/** A chat on that thread, which it has replied in before. `cards`: the approvals it showed. */
function chat(app: ReturnType<typeof codexApp>, member: Partial<Member>, session: Record<string, unknown> = { model: "gpt-sol" }) {
  const cwd = mkdtempSync(join(tmpdir(), "ct-cs-"));
  dirs.push(cwd);
  const room: Room = { id: "r1", name: "Chat", cwd, mode: "direct", leadMemberId: null, maxHops: 0, rounds: 1, parallel: false, createdAt: 0, updatedAt: 0, archived: false };
  const me: Member = { id: "m1", roomId: "r1", handle: "codex", provider: "codex", model: null, role: "", permissionMode: "ask", status: "idle", statusDetail: null, config: {}, createdAt: 0, position: 0, ...member };
  const cards: string[] = [];
  const d = new CodexDriver({ room, member: me, session: { threadId: "th-app", ownTurns: ["tu-0"], ...session }, mcp: { command: "true", args: [], env: {} }, env: { PATH: process.env.PATH ?? "", CODEX_HOME: app.home }, bin: "", chat: { helper: null, notes: null } }, "/nonexistent/codex");
  const saved: Record<string, unknown> = {};
  const sink: TurnSink = { signal: new AbortController().signal, text: () => {}, setText: () => {}, activity: () => "a", updateActivity: () => {}, approval: async (r) => (cards.push(r.title), "approve"), usage: () => {}, rateLimit: () => {}, status: () => {}, saveSession: (p) => Object.assign(saved, p) };
  const says = (prompt: string) => d.runTurn({ turnId: "t1", prompt, systemNote: null }, sink);
  return { d, cards, saved, says, done: async () => (await d.dispose(), app.stop()) };
}

describe("what a Codex chat is set to goes with every reply", () => {
  test("Full access asks nothing on a thread the Codex app's server has at another setting", async () => {
    const app = codexApp(EDITS);
    const c = chat(app, { permissionMode: "full" });
    try {
      expect(await c.says("RUN")).toEqual({ ok: true });
      expect(c.cards).toEqual([]);
      expect(app.runs).toMatchObject(FULL);
    } finally { await c.done(); }
  });

  test("Read-only asks before a command on a thread that was left on Full access, or with a reviewer of Codex's answering", async () => {
    for (const left of [FULL, { approvalPolicy: "on-request", sandboxPolicy: { type: "readOnly", networkAccess: true }, approvalsReviewer: "auto_review" }]) {
      const app = codexApp(left);
      const c = chat(app, { permissionMode: "ask" });
      try {
        expect(await c.says("RUN")).toEqual({ ok: true });
        expect(c.cards).toEqual(["touch notes.txt"]);
        expect(app.runs.sandboxPolicy).toEqual({ type: "readOnly" });
      } finally { await c.done(); }
    }
  });

  test("a message said in the Codex app brings that app's settings: the next reply here is on the chat's own again", async () => {
    const app = codexApp();
    const c = chat(app, { permissionMode: "full" });
    try {
      expect(await c.says("RUN")).toEqual({ ok: true });
      await app.says({ approvalPolicy: "on-request", sandboxPolicy: { type: "readOnly", networkAccess: false }, model: "gpt-luna", effort: "high" });
      expect(await c.says("RUN")).toEqual({ ok: true });
      expect(c.cards).toEqual([]);
      expect(app.runs).toMatchObject({ ...FULL, model: "gpt-sol", effort: "low" });
    } finally { await c.done(); }
  });

  test("the person's own network access and left-out folders stay: a sandbox is named only when the thread has another, and brings them along", async () => {
    const own = { sandbox_workspace_write: { network_access: true, exclude_slash_tmp: true } };
    const app = codexApp({ approvalPolicy: "on-request", sandboxPolicy: { ...EDITS.sandboxPolicy, networkAccess: true, excludeSlashTmp: true } }, own);
    const c = chat(app, { permissionMode: "auto" });
    try {
      expect(await c.says("hello")).toEqual({ ok: true });
      expect(app.named[0]).toEqual({ approvalPolicy: "on-request", model: "gpt-sol", effort: "low" });
      // In its ordinary mode the Codex app names a sandbox of the same kind with every message, without what's theirs.
      for (const left of [FULL, { approvalPolicy: "on-request", sandboxPolicy: EDITS.sandboxPolicy }]) {
        await app.says(left);
        expect(await c.says("hello")).toEqual({ ok: true });
        expect(app.named.at(-1)).toEqual({ approvalPolicy: "on-request", sandboxPolicy: { type: "workspaceWrite", networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: true }, model: "gpt-sol", effort: "low" });
      }
    } finally { await c.done(); }
  });

  test("network access a thread has though config/read doesn't say so (a project's own, read before Codex trusted its folder) stays", async () => {
    const app = codexApp({ approvalPolicy: "on-request", sandboxPolicy: { ...EDITS.sandboxPolicy, networkAccess: true } });
    const c = chat(app, { permissionMode: "auto" });
    try {
      expect(await c.says("hello")).toEqual({ ok: true });
      expect(app.runs.sandboxPolicy.networkAccess).toBe(true);
    } finally { await c.done(); }
  });

  test("Default is Codex's default again after a picked model and effort, or the one in the person's own Codex settings", async () => {
    for (const [own, model, effort] of [[{}, "gpt-sol", "low"], [{ model: "gpt-luna", model_reasoning_effort: "high" }, "gpt-luna", "high"], [{ model: "gpt-luna", model_reasoning_effort: "ultra" }, "gpt-luna", "medium"]] as const) {
      const app = codexApp({ model: "gpt-test", effort: "ultra" }, own);
      const c = chat(app, {}, { modelRequested: "gpt-test", effort: "ultra" });
      try {
        expect(await c.says("hello")).toEqual({ ok: true });
        expect(app.runs).toMatchObject({ model, effort });
        expect(c.saved).toMatchObject({ model, effort });
      } finally { await c.done(); }
    }
  });

  test("a helper after a message said at High in the Codex app runs on this chat's level again, so the reply isn't stopped for it", async () => {
    const app = codexApp();
    const c = chat(app, {});
    try {
      expect(await c.says("hello")).toEqual({ ok: true });
      await app.says({ effort: "high" });
      expect(await c.says("HELP")).toEqual({ ok: true });
      expect(app.runs.effort).toBe("low");
    } finally { await c.done(); }
  });

  test("where a company rules out what a chat is set to, the reply goes on with what Codex may do there, in the chat's own sandbox or a tighter one", async () => {
    for (const [permissionMode, left] of [["full", EDITS.sandboxPolicy], ["edits", EDITS.sandboxPolicy], ["edits", { type: "readOnly", networkAccess: false }]] as const) {
      const app = codexApp({ approvalPolicy: "on-request", sandboxPolicy: left });
      app.allows = "on-request";
      const c = chat(app, { permissionMode });
      try {
        expect(await c.says("hello")).toEqual({ ok: true });
        expect(app.runs).toMatchObject({ approvalPolicy: "on-request", sandboxPolicy: { type: "workspaceWrite" } });
      } finally { await c.done(); }
    }
  });
});
