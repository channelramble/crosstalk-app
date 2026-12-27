// Same chat across agents. The in-process stand-ins let a test pause a switch or fail before a prompt is taken.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DriverContext, TurnInput, TurnResult, TurnSink } from "../src/agents/driver";
import { App } from "../src/app";
import type { EngineDeps } from "../src/engine/engine";
import { hideMessage } from "../src/hide";
import { endStarted } from "./standins";

const cleanup: (() => Promise<void>)[] = [];
export async function closeHubs() {
  for (const f of cleanup.splice(0)) await f();
  await endStarted();
}

type Reply = (sink: TurnSink, input: TurnInput) => TurnResult | Promise<TurnResult>;
const ok: Reply = (sink) => {
  sink.taken?.();
  return { ok: true, text: "Done." };
};

export function setup() {
  const dir = mkdtempSync(join(tmpdir(), "ct-switch-life-"));
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  cleanup.push(async () => {
    for (const m of app.store.listMembers()) app.switches.records.drop(m.id);
    await app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const { engine, store, switches } = app;
  const deps = (engine as unknown as { deps: EngineDeps }).deps;
  const calls: { ctx: DriverContext; input: TurnInput; sink: TurnSink }[] = [];
  const replies: Reply[] = [];
  /** `rewind`: the agents started from then on can go back to before a message; without it they start again. */
  const knobs: { interrupt: () => Promise<void>; dispose: () => Promise<void>; rewind?: (messageId: string) => Promise<string[]> } = { interrupt: async () => {}, dispose: async () => {} };
  deps.createDriver = (ctx) => ({
    provider: ctx.member.provider,
    runTurn: async (input, sink) => {
      calls.push({ ctx, input, sink });
      if (ctx.member.provider === "codex") sink.saveSession({ threadId: "thread-" + calls.length });
      return (replies.shift() ?? ok)(sink, input);
    },
    interrupt: () => knobs.interrupt(),
    dispose: () => knobs.dispose(),
    rewind: knobs.rewind,
  });
  deps.afterTurn = undefined;
  deps.turnStarting = undefined;
  deps.turnNotice = () => null;
  app.providers.which = () => null;
  app.providers.agentEnv = () => ({ CODEX_HOME: dir, CLAUDE_CONFIG_DIR: dir });
  app.providers.modelInfo = async () => null;
  app.chats.sync = async () => 0;
  const room = app.chats.create({ provider: "codex", model: "gpt-a", cwd: dir });
  const id = store.listMembers(room.id)[0].id;
  const say = (text: string) => engine.postHumanMessage(room.id, text, "Phone");
  const ask = async (text: string) => {
    const m = say(text);
    await engine.whenIdle();
    return m;
  };
  return {
    app, engine, store, room, id, calls, replies, knobs, say, ask,
    plan: (provider = "claude", model: string | null = null) => switches.plan(id, { provider, model }),
    change: (provider = "claude", opts: { account?: string; model?: string; carryOn?: boolean; stop?: boolean } = {}) => switches.switch(id, { provider, ...opts }),
    session: () => store.getMemberSession(id),
    hide: (messageId: string) => hideMessage(app, messageId, { hidden: true }),
  };
}
