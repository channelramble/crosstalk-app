import { homedir } from "node:os";
import { realpathSync } from "node:fs";
import type { AgentUpdates as ClaudeUpdateState } from "@crosstalk/shared";
import { logger } from "./util/log";

const log = logger("claude-update");

/**
 * Claude Code updates itself in the background of a session in a terminal, and Crosstalk starts it without one (`-p`,
 * stream-json), so a hub's Claude Code stayed on the version it was installed at: on one Mac, 2.1.330 for a month,
 * while Opus 5.6 came with 2.1.354. So Crosstalk runs Claude Code's own updater for it (`claude update`: Anthropic's
 * signed download, its release channel, its lock), a few minutes after the hub starts and every few hours. Only for
 * Claude Code's own install (native: Homebrew and npm update it their way), only while Claude Code says its
 * auto-updates are on (`claude doctor`; DISABLE_AUTOUPDATER in its settings turns them off, and then they stay off
 * here too), and only with room on the disk. Chats move to a new version when their Claude Code next starts (one with
 * nothing to do ends after 20 minutes); a running one isn't touched.
 */

export type { ClaudeUpdateState };

export const CLAUDE_UPDATE_FIRST_MS = 5 * 60_000;
export const CLAUDE_UPDATE_EVERY_MS = 4 * 60 * 60_000;
/** The room an update needs (a new version is about 340 MB), kept above the disk reserve uploads keep (2 GB). */
export const CLAUDE_UPDATE_MIN_FREE = 2.5 * 1024 ** 3;

const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\r/g, "");

/**
 * What `claude doctor` says about updates: "Auto-updates: enabled", or "disabled (set by env: DISABLE_AUTOUPDATER)",
 * and how it was installed ("Running: native (2.1.355)", "Config install method: native"). Null for what it doesn't say.
 */
export function readDoctor(text: string): { autoUpdates: "on" | "off" | null; why: string | null; native: boolean | null } {
  const t = plain(text);
  const au = /^\s*Auto-updates:\s*(.+?)\s*$/im.exec(t)?.[1] ?? null;
  const running = /^\s*Running:\s*([A-Za-z-]+)/im.exec(t)?.[1]?.toLowerCase() ?? null;
  const method = /^\s*Config install method:\s*([A-Za-z-]+)/im.exec(t)?.[1]?.toLowerCase() ?? null;
  const on = au === null ? null : /^enabled\b/i.test(au);
  return { autoUpdates: on === null ? null : on ? "on" : "off", why: on === false ? au : null, native: running ? running === "native" : method ? method === "native" : null };
}

/** What `claude update` did: "Successfully updated from 2.1.330 to version 2.1.355", or "Claude Code is up to date (2.1.355)". */
export function readUpdate(text: string): { from: string | null; to: string | null; current: boolean } {
  const t = plain(text);
  const m = /updated from\s+v?(\d+\.\d+\.\d+[\w.+-]*)\s+to\s+(?:version\s+)?v?(\d+\.\d+\.\d+[\w.+-]*)/i.exec(t);
  if (m) return { from: m[1], to: m[2], current: false };
  return { from: null, to: null, current: /\bup to date\b/i.test(t) };
}

/** The last line of what a command said, short enough for a line in Settings. */
function lastWords(text: string): string {
  const lines = plain(text).split("\n").map((l) => l.trim()).filter(Boolean);
  const last = lines.at(-1) ?? "";
  return last.length > 200 ? `${last.slice(0, 197)}…` : last;
}

export interface ClaudeUpdateDeps {
  /** Where Claude Code is (null: not installed). */
  bin: () => string | null;
  env: () => Record<string, string>;
  run: (argv: string[], opts: { env?: Record<string, string>; timeoutMs?: number; cwd?: string; stdin?: string }) => Promise<{ code: number | null; stdout: string; stderr: string }>;
  /** Free bytes on the disk Claude Code's versions go to (null: unknown). */
  freeBytes: () => number | null;
  /** After each look (a new version or not): Claude Code's line is asked again. */
  changed: (state: ClaudeUpdateState) => void;
  /** Where the state is kept across restarts. */
  load: () => string | null;
  save: (json: string) => void;
  now?: () => number;
}

/** Before the first look nothing is said (an install it won't update would read as one it does). */
const BLANK: ClaudeUpdateState = { on: true, why: null, checkedAt: null, updatedAt: null, from: null, to: null, error: null };

export class ClaudeUpdates {
  private current: ClaudeUpdateState | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private running: Promise<ClaudeUpdateState> | null = null;

  constructor(private deps: ClaudeUpdateDeps) {
    try {
      const saved = JSON.parse(deps.load() ?? "null");
      if (saved && typeof saved === "object" && typeof saved.on === "boolean") this.current = { ...BLANK, ...saved };
    } catch {
      // A state that can't be read is started over: it's only what the line says.
    }
  }

  /** What the last look found; null before the first. */
  state(): ClaudeUpdateState | null {
    return this.current ? { ...this.current } : null;
  }

  start(firstMs = CLAUDE_UPDATE_FIRST_MS, everyMs = CLAUDE_UPDATE_EVERY_MS) {
    this.stop();
    const look = () => void this.check().catch((e) => log.warn(`Claude Code update: ${e instanceof Error ? e.message : e}`));
    this.timers = [setTimeout(look, firstMs), setInterval(look, everyMs)];
    for (const t of this.timers) (t as { unref?: () => void }).unref?.();
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /** One look, now: never two at once (a second asks for the first's answer). */
  check(): Promise<ClaudeUpdateState> {
    this.running ??= this.look().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private set(next: Partial<ClaudeUpdateState>): ClaudeUpdateState {
    const state = { ...BLANK, ...this.current, ...next };
    this.current = state;
    try {
      this.deps.save(JSON.stringify(state));
    } catch (e) {
      log.debug(`Claude Code update state: ${e instanceof Error ? e.message : e}`);
    }
    this.deps.changed({ ...state });
    return { ...state };
  }

  private async look(): Promise<ClaudeUpdateState> {
    const now = this.deps.now ?? Date.now;
    const bin = this.deps.bin();
    if (!bin) return this.set({ on: false, why: "Claude Code isn't installed.", error: null });
    const env = this.deps.env();
    const opts = { env, cwd: homedir(), stdin: "" };
    // Claude Code's own say: its auto-updates on (a person can turn them off in its settings), and its own install.
    let doctor: ReturnType<typeof readDoctor> = { autoUpdates: null, why: null, native: null };
    try {
      const r = await this.deps.run([bin, "doctor"], { ...opts, timeoutMs: 60_000 });
      doctor = readDoctor(`${r.stdout}\n${r.stderr}`);
    } catch (e) {
      log.debug(`claude doctor: ${e instanceof Error ? e.message : e}`);
    }
    if (doctor.autoUpdates === "off") return this.set({ on: false, why: `Its updates are turned off in Claude Code's own settings (${doctor.why?.replace(/^disabled\s*\(?|\)$/gi, "").trim() || "disabled"}).`, error: null });
    // What doctor doesn't say is told by where the program is: Claude Code's own installer keeps its versions in
    // ~/.local/share/claude/versions, and the opt-outs are in the environment it runs with.
    const native = doctor.native ?? isNativeInstall(bin);
    if (!native) return this.set({ on: false, why: "It was installed another way than Claude Code's own installer (Homebrew or npm), which updates it.", error: null });
    if (doctor.autoUpdates === null && (env.DISABLE_AUTOUPDATER || env.DISABLE_UPDATES)) return this.set({ on: false, why: "Its updates are turned off in Claude Code's own settings (DISABLE_AUTOUPDATER).", error: null });
    const free = this.deps.freeBytes();
    if (free !== null && free < CLAUDE_UPDATE_MIN_FREE) return this.set({ on: true, why: null, checkedAt: now(), error: `Only ${(free / 1024 ** 3).toFixed(1)} GB free on this machine: it updates once there's more room.` });
    let r: { code: number | null; stdout: string; stderr: string };
    try {
      r = await this.deps.run([bin, "update"], { ...opts, timeoutMs: 10 * 60_000 });
    } catch (e) {
      return this.set({ on: true, why: null, checkedAt: now(), error: e instanceof Error ? e.message : String(e) });
    }
    const said = `${r.stdout}\n${r.stderr}`;
    const done = readUpdate(said);
    if (r.code === 0 && done.to) {
      log.info(`Claude Code updated itself from ${done.from} to ${done.to}`);
      const at = now();
      return this.set({ on: true, why: null, checkedAt: at, updatedAt: at, from: done.from, to: done.to, error: null });
    }
    if (r.code === 0) return this.set({ on: true, why: null, checkedAt: now(), error: null });
    const words = lastWords(said) || `It stopped (exit ${r.code ?? "killed"}).`;
    log.info(`Claude Code update didn't finish: ${words}`);
    return this.set({ on: true, why: null, checkedAt: now(), error: words });
  }
}

/** Whether a Claude Code program is the one its own installer put in place (a link into ~/.local/share/claude/versions). */
export function isNativeInstall(bin: string): boolean {
  try {
    return /[\\/]\.local[\\/]share[\\/]claude[\\/]versions[\\/]/.test(realpathSync(bin));
  } catch {
    return false;
  }
}
