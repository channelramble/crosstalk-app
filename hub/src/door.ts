// A way in from the internet to one small part of the hub, for what lives on the other side of it (Claude Duet's
// connector). It's a program of its own (hub/door, in Go): a device of its own in the person's Tailscale network with a
// public address, and behind it only the exact paths it's given. It opens only once the person has signed that device in
// themselves, and it ends with the hub.
//
// The machine's own Tailscale isn't touched, and doesn't even have to be there.

import { Resolver } from "node:dns/promises";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { HOME, HUB_VERSION } from "./config";
import { fetchReleaseProgram } from "./releaseFile";
import { logger } from "./util/log";

const log = logger("door");

/** The door program this hub goes with (hub/door main.go, Version). It moves only when that program changes. */
export const DOOR_VERSION = "1";

export type DoorStep = "off" | "getting" | "starting" | "sign-in" | "approval" | "allow" | "open" | "trouble";
export interface DoorState {
  step: DoorStep;
  /** What the person opens to go on (sign-in, approval, allow), or, once it's open, its public address. */
  url: string | null;
  /** What's wrong, in words (trouble). */
  why: string | null;
  /** How much of the program is here (getting). */
  percent: number | null;
}

export interface DoorOptions {
  /** Where the device keeps its identity. */
  dir: string;
  /** Its name in the person's Tailscale network, which is also in its address. */
  name: string;
  /** The hub's listener, and what of it the internet may reach. */
  port: () => number;
  paths: string[];
  changed(): void;
  /** Where the program comes from (tests give one). */
  program?: (progress: (percent: number) => void, signal: AbortSignal) => Promise<string>;
  /** Another coordination server (tests). */
  control?: string;
  /** Asks the internet's own name servers for an address (tests). */
  lookup?: (host: string) => Promise<boolean>;
}

const RESTARTS_MS = [2_000, 5_000, 15_000, 60_000];

/** A name that says nothing: names end up in the public log of certificates. */
export const doorName = (): string => {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789";
  return `door-${[...randomBytes(5)].map((b) => letters[b % letters.length]).join("")}`;
};

/** The program for this machine: one that's here already, else from this version's release. */
export async function doorProgram(progress: (percent: number) => void, signal: AbortSignal): Promise<string> {
  const own = process.env.CROSSTALK_DOOR_BIN;
  if (own) return own;
  const dir = join(HOME, "bin");
  const path = join(dir, `crosstalk-door-${DOOR_VERSION}`);
  if (existsSync(path)) return path;
  const cpu = process.arch === "arm64" || process.arch === "x64" ? process.arch : null;
  const os = process.platform === "darwin" || process.platform === "linux" ? process.platform : null;
  if (!cpu || !os) throw new Error("There's none for this kind of machine.");
  await fetchReleaseProgram(`v${HUB_VERSION}`, `crosstalk-door-${os}-${cpu}`, path, { signal, progress });
  // Older ones aren't needed any more.
  for (const f of readdirSync(dir)) if (f.startsWith("crosstalk-door-") && f !== `crosstalk-door-${DOOR_VERSION}`) rmSync(join(dir, f), { force: true });
  return path;
}

/** Whether the internet's name servers know a name yet: this machine's own may answer differently inside a tailnet. */
async function known(host: string): Promise<boolean> {
  const r = new Resolver({ timeout: 4_000, tries: 1 });
  r.setServers(["1.1.1.1", "8.8.8.8"]);
  try {
    return (await r.resolve4(host)).length > 0;
  } catch {
    return false;
  }
}

export class Door {
  private s: DoorState = { step: "off", url: null, why: null, percent: null };
  private child: ReturnType<typeof Bun.spawn<"pipe", "pipe", "pipe">> | null = null;
  private wanted = false;
  private again: ReturnType<typeof setTimeout> | null = null;
  private asking: ReturnType<typeof setTimeout> | null = null;
  private fails = 0;
  private abort = new AbortController();
  /** The internet's name servers know the address. A new one takes a few minutes. */
  isKnown = false;
  private signedOut = false;

  constructor(private readonly o: DoorOptions) {}

  get state(): DoorState {
    return this.s;
  }

  private say(step: DoorStep, more: Partial<DoorState> = {}) {
    const next: DoorState = { step, url: null, why: null, percent: null, ...more };
    if (JSON.stringify(next) === JSON.stringify(this.s)) return;
    this.s = next;
    if (step !== "getting" && step !== "starting") log.info(`${this.o.name}: ${step}${step === "trouble" ? ` (${next.why})` : ""}`);
    if (step === "open") this.askNames();
    this.o.changed();
  }

  start() {
    if (this.wanted) return;
    this.wanted = true;
    this.signedOut = false;
    this.abort = new AbortController();
    this.fails = 0;
    void this.run();
  }

  /** Closes it; the device stays signed in, for when it opens again. */
  async stop(): Promise<void> {
    this.wanted = false;
    this.abort.abort();
    if (this.again) clearTimeout(this.again);
    if (this.asking) clearTimeout(this.asking);
    this.again = this.asking = null;
    this.isKnown = false;
    const child = this.child;
    this.child = null;
    this.say("off");
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      // Gone already.
    }
    const timer = setTimeout(() => child.kill(), 4_000);
    await child.exited;
    clearTimeout(timer);
  }

  /** Takes the device out of the person's Tailscale network and forgets it. While it's closed, it's opened for that. */
  async signOut(): Promise<void> {
    if (existsSync(join(this.o.dir, "tailscaled.state"))) {
      this.start();
      for (let i = 0; !this.child && this.wanted && this.s.step !== "trouble" && i < 50; i++) await Bun.sleep(100);
      const child = this.child;
      try {
        child?.stdin.write("sign out\n");
        await child?.stdin.flush();
        // It says so once it's done, and ends with its input.
        for (let i = 0; child && !this.signedOut && child.exitCode === null && i < 120; i++) await Bun.sleep(100);
      } catch {
        // It ended meanwhile: what's kept goes all the same.
      }
    }
    await this.stop();
    this.forget();
  }

  /** Its identity, gone from here: it can't sign in with it any more. */
  private forget() {
    for (const f of existsSync(this.o.dir) ? readdirSync(this.o.dir) : []) if (f.startsWith("tailscaled") || f === "certs" || f === "files") rmSync(join(this.o.dir, f), { recursive: true, force: true });
  }

  private async run() {
    let bin: string;
    try {
      this.say("getting");
      bin = await (this.o.program ?? doorProgram)((percent) => this.say("getting", { percent }), this.abort.signal);
    } catch (e) {
      if (!this.wanted) return;
      this.say("trouble", { why: `The program for it couldn't be downloaded. ${e instanceof Error ? e.message : e}` });
      this.later();
      return;
    }
    if (!this.wanted) return;
    this.say("starting");
    mkdirSync(this.o.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.o.dir, 0o700);
    const args = ["--dir", this.o.dir, "--name", this.o.name, "--to", `http://127.0.0.1:${this.o.port()}`, ...this.o.paths.flatMap((p) => ["--path", p]), ...(this.o.control ? ["--control", this.o.control] : [])];
    const { PATH, HOME: home, TMPDIR } = process.env;
    let child: NonNullable<typeof this.child>;
    try {
      child = Bun.spawn([bin, ...args], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { PATH: PATH ?? "", HOME: home ?? "", ...(TMPDIR ? { TMPDIR } : {}) } });
    } catch (e) {
      this.say("trouble", { why: `The program for it doesn't start. ${e instanceof Error ? e.message : e}` });
      this.later();
      return;
    }
    this.child = child;
    let said = "";
    void new Response(child.stderr).text().then((t) => (said = t.trim().slice(-300)), () => {});
    let buf = "";
    const decoder = new TextDecoder();
    try {
      for await (const chunk of child.stdout) {
        buf += decoder.decode(chunk, { stream: true });
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          this.heard(child, buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      }
    } catch {
      // Its end is below.
    }
    const code = await child.exited;
    if (this.child !== child) return;
    this.child = null;
    if (!this.wanted) return;
    if (this.s.step !== "trouble") this.say("trouble", { why: `It stopped by itself${said ? `: ${said}` : ` (${code})`}.` });
    this.later();
  }

  private later() {
    if (!this.wanted) return;
    this.again = setTimeout(() => void this.run(), RESTARTS_MS[Math.min(this.fails++, RESTARTS_MS.length - 1)]);
  }

  /** One line of the program: how it stands now. */
  private heard(child: unknown, line: string) {
    if (this.child !== child || !this.wanted) return;
    let m: { state?: string; url?: string; why?: string };
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    const url = typeof m.url === "string" ? m.url : null;
    switch (m.state) {
      case "starting":
        return this.say("starting");
      case "sign-in":
      case "approval":
      case "allow":
        // Only ever Tailscale's own pages: this is a link the person taps.
        return url?.startsWith("https://login.tailscale.com/") || this.o.control ? this.say(m.state, { url }) : undefined;
      case "open":
        this.fails = 0;
        return url && /^https:\/\/[a-z0-9.-]+$/.test(url) ? this.say("open", { url }) : undefined;
      case "trouble":
        return this.say("trouble", { why: String(m.why ?? "").slice(0, 300) });
      case "signed out":
        this.signedOut = true;
    }
  }

  private askNames() {
    if (this.asking) clearTimeout(this.asking);
    this.asking = null;
    if (this.s.step !== "open" || this.isKnown) return;
    const host = new URL(this.s.url!).hostname;
    void (this.o.lookup ?? known)(host).then((yes) => {
      if (this.s.step !== "open" || new URL(this.s.url!).hostname !== host) return;
      if (yes) {
        this.isKnown = true;
        this.o.changed();
      } else this.asking = setTimeout(() => this.askNames(), 15_000);
    });
  }
}
