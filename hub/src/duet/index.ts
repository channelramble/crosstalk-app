// Claude Duet in Crosstalk (Settings → Accounts → Claude Duet): the connector it reaches this machine through, and what
// the person sets it up with.
//
// Duet works on Claude's side. What it can reach here is one small server of tools (tools.ts), and all they do is take
// jobs: what the person wrote to it in their own chats (jobs.ts, turn.ts). The server listens on this machine alone; the
// way in from the internet is a program of its own (door.ts) that the person opens by letting it into their Tailscale
// network. Every call carries a key, and has to come from one of the addresses Claude calls from.

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { settingsPath, type DuetStatus } from "@crosstalk/shared";
import { HUB_VERSION } from "../config";
import { Door, doorName, type DoorOptions } from "../door";
import { logger } from "../util/log";
import { DuetDriver } from "./driver";
import { Jobs, type JobsOptions } from "./jobs";
import { answerMcp, bearer, sameKey } from "./mcpHttp";
import { DUET_INSTRUCTIONS, DUET_TOOLS } from "./tools";
import type { DriverContext } from "../agents/driver";

const log = logger("duet");

const PATH = "/mcp";
/** The key can be read again for a while after Claude first used it (the connector may have to be added once more). */
const KEY_STAYS_MS = 60 * 60_000;
/** How often "Claude last used it" is written down. */
const NOTE_USE_MS = 60_000;

/**
 * Where Claude's calls to connectors come from (https://platform.claude.com/docs/en/api/ip-addresses, outbound). Everyone
 * who uses Claude shares them, so this is no proof of who calls: the key is. It keeps out whoever only found the address,
 * and a key that got out is no use from anywhere else.
 */
const CLAUDE_FROM: [string, number][] = [["160.79.104.0", 21], ["153.61.216.0", 21]];

const asNumber = (ip: string): number | null => {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)?.slice(1).map(Number);
  return parts && parts.every((n) => n < 256) ? parts.reduce((all, n) => all * 256 + n, 0) : null;
};
export function isClaudes(ip: string): boolean {
  const n = asNumber(ip);
  return n !== null && CLAUDE_FROM.some(([net, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(asNumber(net)! / 2 ** (32 - bits)));
}

/** What the entrance's folder keeps of the connector: its device's name, and the key, as itself while it's needed for setting up, then only its hash. */
interface Kept {
  name: string;
  key?: string;
  hash?: string;
  /** When Claude last used the connector with this key. */
  usedAt?: number;
  /** When it first did. */
  firstAt?: number;
  /** When Duet last took a message with it. */
  workedAt?: number;
}

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");
const newKey = () => `ct_${randomBytes(32).toString("base64url")}`;
const nothing = () => new Response(null, { status: 404 });

export interface DuetDeps {
  /** Where the entrance keeps its identity, and this the key. */
  dir: string;
  kvGet(key: string): string | null;
  kvSet(key: string, value: string): void;
  machine(): string;
  /** Duet's account is there while the connector is on (providers/index.ts keepDuet). */
  account(on: boolean): void;
  changed(status: DuetStatus): void;
  /** Tests: the entrance's program and where it asks, and the times. */
  door?: Partial<DoorOptions>;
  jobs?: JobsOptions;
  holdMs?: number;
  waitMs?: number;
}

export class Duet {
  readonly jobs: Jobs;
  private door: Door | null = null;
  private server: ReturnType<typeof Bun.serve> | null = null;
  private kept: Kept | null = null;
  private notedAt = 0;
  private workNotedAt = 0;
  /** Someone had the right key and called from an address that isn't Claude's. */
  private stranger: { ip: string; at: number } | null = null;
  private telling: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly d: DuetDeps) {
    this.jobs = new Jobs({
      ...d.jobs,
      changed: () => {
        if (this.jobs.counts.working) this.worked();
        this.tell();
      },
    });
  }

  get on(): boolean {
    try {
      return (JSON.parse(this.d.kvGet("duet") ?? "{}") as { on?: unknown }).on === true;
    } catch {
      return false;
    }
  }

  /** Where its listener is on this machine; null while it's off. */
  get port(): number | null {
    return this.server?.port ?? null;
  }

  // ------------------------------------------------------------------------------------------- the switch

  /** With the hub: open again if it was. */
  start() {
    if (this.on) this.open();
  }

  async turn(on: boolean): Promise<DuetStatus> {
    if (on !== this.on) {
      this.d.kvSet("duet", JSON.stringify({ on }));
      log.info(`the connector is ${on ? "on" : "off"}`);
    }
    if (on) this.open();
    else await this.close("Claude Duet's connector was switched off.");
    this.d.account(on);
    this.tell();
    return this.status();
  }

  private open() {
    if (this.server) return;
    const kept = this.load();
    if (!kept.key && !kept.hash) this.keep({ name: kept.name, key: newKey() });
    this.server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      // A call is held for minutes, with a sign of life every few seconds.
      idleTimeout: 0,
      maxRequestBodySize: 24 * 1024 * 1024,
      development: false,
      fetch: (req) => this.take(req),
      error: () => new Response(null, { status: 500 }),
    });
    const port = this.server.port!;
    this.door = this.newDoor(() => port);
    this.door.start();
  }

  private newDoor(port: () => number): Door {
    return new Door({ dir: this.d.dir, name: this.load().name, port, paths: [PATH], changed: () => this.tell(), ...this.d.door });
  }

  private async close(why: string) {
    const { door, server } = this;
    this.door = this.server = null;
    this.jobs.closeAll(why);
    void server?.stop(true);
    await door?.stop();
  }

  /** The hub ends: what Duet works on is picked up at the next start. */
  async shutdown() {
    if (this.telling) clearTimeout(this.telling);
    this.telling = null;
    const { door, server } = this;
    this.door = this.server = null;
    void server?.stop(true);
    await door?.stop();
  }

  /** Off, and its device out of the person's Tailscale network, its key forgotten: setting it up again starts from nothing. */
  async forget(): Promise<DuetStatus> {
    const door = this.door ?? this.newDoor(() => 0);
    await door.signOut();
    await this.turn(false);
    this.keep({ name: doorName() });
    this.stranger = null;
    this.tell();
    return this.status();
  }

  // ------------------------------------------------------------------------------------------- its key

  private get file() {
    return join(this.d.dir, "crosstalk.json");
  }

  private load(): Kept {
    if (this.kept) return this.kept;
    try {
      const k = JSON.parse(readFileSync(this.file, "utf8")) as Kept;
      if (typeof k.name === "string" && /^[a-z0-9-]{3,40}$/.test(k.name)) return (this.kept = k);
    } catch {
      // None yet.
    }
    return (this.kept = { name: doorName() });
  }

  private keep(k: Kept) {
    this.kept = k;
    mkdirSync(this.d.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.d.dir, 0o700);
    writeFileSync(`${this.file}.tmp`, JSON.stringify(k), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** The key itself, while it can still be read; null once Claude has it. */
  key(): string | null {
    const k = this.load();
    if (k.key && k.firstAt && Date.now() - k.firstAt > KEY_STAYS_MS) this.keep({ ...k, key: undefined, hash: hashOf(k.key) });
    return this.kept!.key ?? null;
  }

  /** Another key: the connector in Claude stops working until it's added again with this one. */
  renew(): string {
    const key = newKey();
    this.keep({ name: this.load().name, key });
    this.stranger = null;
    log.info("a new key");
    this.tell();
    return key;
  }

  private allowed(key: string): boolean {
    const k = this.load();
    return k.key ? sameKey(key, k.key) : !!k.hash && sameKey(hashOf(key), k.hash);
  }

  private used() {
    const now = Date.now();
    const k = this.load();
    if (k.firstAt && now - this.notedAt < NOTE_USE_MS) return;
    this.notedAt = now;
    if (!k.firstAt) log.info("Claude used the connector for the first time");
    this.keep({ ...k, firstAt: k.firstAt ?? now, usedAt: now });
    this.key();
    this.tell();
  }

  /** Duet is at a message: from then on it's set up, start to finish. */
  private worked() {
    const now = Date.now();
    const k = this.load();
    if (k.workedAt && now - this.workNotedAt < NOTE_USE_MS) return;
    this.workNotedAt = now;
    this.keep({ ...k, workedAt: now });
  }

  // ------------------------------------------------------------------------------------------- calls

  private async take(req: Request): Promise<Response> {
    if (new URL(req.url).pathname !== PATH) return nothing();
    const ip = req.headers.get("crosstalk-door-from") ?? "";
    if (!isClaudes(ip) && process.env.CROSSTALK_DUET_FROM !== "anyone") {
      // The right key from somewhere else: it got out, or Claude's addresses changed. The person hears of it.
      if (this.allowed(bearer(req))) {
        log.warn(`the right key, from ${ip || "an unknown address"}, which isn't one of Claude's: turned away`);
        this.stranger = { ip, at: Date.now() };
        this.tell();
      }
      return nothing();
    }
    return answerMcp(req, {
      name: "crosstalk",
      title: "Crosstalk",
      version: HUB_VERSION,
      instructions: DUET_INSTRUCTIONS,
      tools: DUET_TOOLS,
      allowed: (key) => this.allowed(key),
      call: (name, args, call) => (name === "next_job" ? this.jobs.next(call) : this.jobs.call(name, args, call)),
      heard: ({ method, client, version }) => {
        if (method === "initialize") log.debug(`initialize from ${client ?? "?"} (${version ?? "?"})`);
        this.used();
      },
    });
  }

  // ------------------------------------------------------------------------------------------- how it stands

  driver(ctx: DriverContext): DuetDriver {
    return new DuetDriver(ctx, { jobs: this.jobs, machine: this.d.machine, unreachable: () => this.unreachable(), holdMs: this.d.holdMs, waitMs: this.d.waitMs });
  }

  /** Why a message can't get to Duet: only what the person has to do something about. What passes by itself is waited for. */
  unreachable(): string | null {
    const at = settingsPath("agent-duet");
    if (!this.on) return `Claude Duet's connector is off. Turn it on in ${at}, then tap Try again.`;
    const step = this.door?.state.step;
    if (step === "sign-in" || step === "approval" || step === "allow") return `Claude Duet can't reach this machine yet: a step is left in ${at}. Do that, then tap Try again.`;
    if (!this.load().firstAt) return `Claude doesn't have the connector yet. Add it as ${at} says, then tap Try again.`;
    return null;
  }

  status(): DuetStatus {
    const on = this.on;
    const k = this.load();
    const s = this.door?.state;
    const open = s?.step === "open";
    const { waiting, working } = this.jobs.counts;
    return {
      on,
      step: !on || !s ? "off" : open && !this.door!.isKnown ? "naming" : s.step,
      device: on ? k.name : null,
      link: s && !open ? s.url : null,
      address: open ? `${s!.url}${PATH}` : null,
      problem: s?.why ?? (this.stranger ? `Something used the connector's key from ${this.stranger.ip || "an unknown address"}, which isn't one of Claude's addresses, and was turned away. If you didn't share the key, make a new one. If Duet stopped working, update Crosstalk: Claude's addresses can change.` : null),
      percent: s?.percent ?? null,
      hasKey: on && !!this.key(),
      firstAt: k.firstAt ?? null,
      usedAt: k.usedAt ?? null,
      workedAt: k.workedAt ?? null,
      listening: this.jobs.listening,
      waiting,
      working,
    };
  }

  /** Changes come in bursts (a call taken, a job begun): they're told together. */
  private tell() {
    this.telling ??= setTimeout(() => {
      this.telling = null;
      this.d.changed(this.status());
    }, 100);
  }
}
