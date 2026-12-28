// The jobs Claude Duet takes: the person's messages in chats whose agent it is. A reply that starts there offers its job
// here and waits; Duet, working on Claude's side, asks for the next one through the connector (next_job) and holds on for
// a while when there is none.

import { logger } from "../util/log";
import type { WebAnswer, WebCall } from "./mcpHttp";

const log = logger("duet");

export interface Job {
  readonly id: string;
  /** The chat it's from. */
  readonly room: string;
  /** What Duet is told as it takes it. */
  brief(): string;
  /** Duet has it. */
  taken(): void;
  /** When Duet was last heard on it (0: not since it took it). */
  heardAt(): number;
  /** One of its tools, called for this job. */
  call(name: string, args: Record<string, unknown>, call: WebCall): Promise<WebAnswer>;
  /** Its reply ends here, with why. */
  close(why: string): void;
}

export interface JobsOptions {
  /** How long one next_job is held when nothing is there: under Claude's limit for one call (240 seconds). */
  holdMs?: number;
  /** How long after the last job Duet is asked to keep listening. */
  listenMs?: number;
  now?: () => number;
  /** Duet started or stopped listening, or took a job. */
  changed?: () => void;
}

export const HOLD_MS = 180_000;
/** A job Duet took and did nothing with for this long is given out again: its answer may never have got there. */
const SILENT_MS = 4 * 60_000;
/** Jobs that are over are remembered, so a late call hears why nothing happens. */
const REMEMBERED = 50;

export class Jobs {
  private waiting: Job[] = [];
  private working = new Map<string, { job: Job; since: number }>();
  private over = new Map<string, string>();
  /** next_job calls being held, oldest first. */
  private listeners: ((job: Job) => boolean)[] = [];
  /** When a job last came or ended, or Duet first asked: what "keep listening" counts from. */
  private busyAt = 0;
  /** When Duet last called at all. */
  lastHeard = 0;

  constructor(private o: JobsOptions = {}) {}

  private now() {
    return this.o.now?.() ?? Date.now();
  }

  /** Duet is there: it holds a next_job open. */
  get listening(): boolean {
    return this.listeners.length > 0;
  }

  get counts() {
    return { waiting: this.waiting.length, working: this.working.size };
  }

  /** Whether all that goes on in a chat is a message nobody has taken yet. */
  onlyWaitsIn(room: string): boolean {
    return this.waiting.some((j) => j.room === room);
  }

  /** The way to Duet closed: every reply that counted on it ends. */
  closeAll(why: string) {
    for (const j of [...this.waiting, ...[...this.working.values()].map((w) => w.job)]) j.close(why);
    this.busyAt = 0;
  }

  /** `first`: before the ones that wait already (one that's given out again). */
  offer(job: Job, first = false) {
    this.busyAt = this.now();
    while (this.listeners.length) if (this.listeners.shift()!(job)) return;
    this.waiting[first ? "unshift" : "push"](job);
    this.o.changed?.();
  }

  /** The job is over (finished, stopped, or its reply ended another way): `why` answers a call that comes after. */
  end(job: Job, why: string) {
    this.waiting = this.waiting.filter((j) => j !== job);
    if (this.working.delete(job.id)) this.busyAt = this.now();
    this.over.set(job.id, why);
    if (this.over.size > REMEMBERED) this.over.delete(this.over.keys().next().value!);
    this.o.changed?.();
  }

  private take(job: Job, call: WebCall): WebAnswer {
    this.working.set(job.id, { job, since: this.now() });
    job.taken();
    // The line broke before Duet had it: it's the next one's again.
    call.lost?.(() => {
      if (!this.working.has(job.id) || job.heardAt()) return;
      log.info(`${job.id}: Duet was gone before it had the job`);
      this.working.delete(job.id);
      this.offer(job, true);
    });
    this.o.changed?.();
    const more = this.waiting.length;
    return { text: job.brief() + (more ? `\n\n(${more === 1 ? "1 more job is" : `${more} more jobs are`} waiting after this one.)` : "") };
  }

  async next(call: WebCall): Promise<WebAnswer> {
    const now = this.now();
    this.lastHeard = now;
    // One it took and never did anything with: its brief may never have got there.
    const silent = [...this.working.values()].find((w) => !w.job.heardAt() && now - w.since > SILENT_MS);
    const job = this.waiting.shift() ?? silent?.job;
    if (job) return this.take(job, call);
    if (!this.busyAt) this.busyAt = now;
    const got = await new Promise<Job | null>((resolve) => {
      const done = (j: Job | null) => {
        clearTimeout(timer);
        call.signal.removeEventListener("abort", left);
        this.listeners = this.listeners.filter((l) => l !== listener);
        this.o.changed?.();
        resolve(j);
      };
      const listener = (j: Job) => {
        if (call.signal.aborted) return false;
        done(j);
        return true;
      };
      const left = () => done(null);
      const timer = setTimeout(left, this.o.holdMs ?? HOLD_MS);
      call.signal.addEventListener("abort", left, { once: true });
      this.listeners.push(listener);
      this.o.changed?.();
    });
    if (got) return this.take(got, call);
    const busy = this.working.size;
    if (this.now() - this.busyAt < (this.o.listenMs ?? 20 * 60_000)) return { text: `No new job yet${busy ? `, and ${busy === 1 ? "one is" : `${busy} are`} still being worked on` : ""}, but the owner may be writing one. Call next_job again now: it goes on waiting.` };
    this.busyAt = 0;
    return { text: "No more jobs for now. Stop here, and don't call next_job again until the owner asks you to." };
  }

  /** A call of one of the other tools. */
  async call(name: string, args: Record<string, unknown>, call: WebCall): Promise<WebAnswer> {
    this.lastHeard = this.now();
    const id = String(args.job ?? "").trim();
    const w = this.working.get(id);
    if (w) return w.job.call(name, args, call);
    // Given out again meanwhile (it was silent), and now the first one is heard after all.
    const back = this.waiting.find((j) => j.id === id);
    if (back) {
      this.waiting = this.waiting.filter((j) => j !== back);
      this.working.set(id, { job: back, since: this.now() });
      back.taken();
      return back.call(name, args, call);
    }
    return { text: `${this.over.get(id) ?? (id ? `There's no job ${id}.` : "Say which job this is for (job).")} Call next_job for the next one.`, error: true };
  }
}
