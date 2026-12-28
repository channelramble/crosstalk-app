// Claude Duet as the agent of a chat. It isn't a program on this machine: each reply is a job it takes through Crosstalk's
// connector and answers from Claude's side (turn.ts). It keeps no conversation here, so every job says what the chat so far
// was, and a chat can go back to an earlier message with nothing to undo.

import { DUET_WAITING, DUET_WAKE } from "@crosstalk/shared";
import { projectNotes, OwnTools, asks, type BuiltinAllowed } from "../agents/ownTools";
import type { AgentDriver, DriverContext, TurnInput, TurnResult, TurnSink } from "../agents/driver";
import type { Jobs } from "./jobs";
import { DuetTurn } from "./turn";

/** How long a message waits for Duet to take it. */
const WAIT_MS = 12 * 3600_000;
/** How often a reply that waits for Duet says it's alive (the engine ends a silent one after 15 minutes). */
const BEAT_MS = 60_000;
export interface DuetDeps {
  jobs: Jobs;
  machine(): string;
  /** Why Duet can't be reached now, in words with the way on; null when it can. */
  unreachable(): string | null;
  waitMs?: number;
  holdMs?: number;
}

export class DuetDriver implements AgentDriver {
  readonly provider = "duet" as const;
  private turn: DuetTurn | null = null;
  private tools: OwnTools;
  private kept: Record<string, unknown>;
  private left: string[] = [];

  constructor(
    private readonly ctx: DriverContext,
    private readonly deps: DuetDeps,
  ) {
    this.kept = ctx.session;
    this.tools = new OwnTools({
      cwd: ctx.room.cwd,
      env: ctx.env,
      agent: "duet",
      asksFetch: (url) => asks(ctx.member.permissionMode, "fetch", this.allowed(), url),
    });
  }

  /** What "Always allow" allowed in this chat, as it is now (the chat's settings can take it back). */
  private allowed(): BuiltinAllowed {
    const kept = (this.ctx.latestSession?.() ?? this.kept).builtinAllowed;
    return kept && typeof kept === "object" ? (kept as BuiltinAllowed) : {};
  }

  private remember(add: BuiltinAllowed, sink: TurnSink) {
    const now = this.allowed();
    const kept: BuiltinAllowed = { ...now, ...add };
    for (const k of ["tools", "commands", "hosts"] as const) if (add[k]) kept[k] = [...new Set([...(now[k] ?? []), ...add[k]])].slice(-100);
    this.kept = { ...this.kept, builtinAllowed: kept };
    sink.saveSession({ builtinAllowed: kept });
  }

  async runTurn(input: TurnInput, sink: TurnSink): Promise<TurnResult> {
    const why = this.deps.unreachable();
    if (why) return { ok: false, error: why };
    const { room, member, chat } = this.ctx;
    // What the chat was so far: Duet may take this in a new conversation of its own.
    const told = input.forNew ? await input.forNew() : input.systemNote;
    if (sink.signal.aborted) return { ok: false, error: "stopped" };
    const turn = new DuetTurn({
      jobs: this.deps.jobs,
      tools: this.tools,
      sink,
      brief: { room: room.id, chat: room.name, machine: this.deps.machine(), cwd: room.cwd, mode: member.permissionMode, prompt: input.prompt, told, notes: chat?.notes ?? null, project: projectNotes(room.cwd) },
      allowed: () => this.allowed(),
      remember: (add) => this.remember(add, sink),
      readable: chat?.readable,
      holdMs: this.deps.holdMs,
    });
    this.turn = turn;
    this.left = [];
    const stop = () => turn.end({ ok: false, error: "stopped" }, "The owner stopped this job.");
    sink.signal.addEventListener("abort", stop, { once: true });
    sink.status(DUET_WAITING, "queued");
    const beat = setInterval(() => !turn.isTaken && sink.heartbeat?.(), BEAT_MS);
    const tooLong = setTimeout(() => !turn.isTaken && turn.end({ ok: false, error: `Claude Duet didn't take this up. Open Duet, tell it “${DUET_WAKE}”, then tap Try again.` }, "This job waited too long and is over."), this.deps.waitMs ?? WAIT_MS);
    this.deps.jobs.offer(turn);
    try {
      return await turn.done;
    } finally {
      clearInterval(beat);
      clearTimeout(tooLong);
      sink.signal.removeEventListener("abort", stop);
      this.left = turn.unread();
      if (this.turn === turn) this.turn = null;
    }
  }

  async steer(text: string, messageIds?: string[]): Promise<boolean> {
    return this.turn?.steer(text, messageIds ?? []) ?? false;
  }

  takeUnread(): string[] {
    return this.left.splice(0);
  }

  pids(): number[] {
    return this.tools.pids();
  }

  canEndWhenIdle(): boolean {
    return !this.turn;
  }

  /** Nothing of the chat is kept here: the next job is told the chat as it is then. */
  async rewind(messageId: string): Promise<string[]> {
    return [messageId];
  }

  async interrupt(): Promise<void> {
    const turn = this.turn;
    if (!turn) return;
    turn.end({ ok: false, error: "stopped" }, "The owner stopped this job.");
    await Promise.race([turn.done, Bun.sleep(3500)]);
  }

  async dispose(): Promise<void> {
    this.turn?.end({ ok: false, error: "stopped" }, "Crosstalk is restarting, or this chat's settings changed: the job comes again.");
  }
}
