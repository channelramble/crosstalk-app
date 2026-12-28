// Running the owner's own backup. When there's a program at ~/.crosstalk/bin/backup.sh, the hub starts it every hour
// and keeps an eye on it: Settings → Storage says when the last copy was made, and the phone hears about it when there
// has been none for a day. What it copies, and where to, is the program's business. The hub starts it rather than the
// system, because macOS lets Crosstalk use an external disk, but not a script that launchd starts.
//
// The program tells how it went in ~/.crosstalk/backup.json:
//   {"state":"ok"|"failed"|"no-disk", "words":"…", "checked":<s>, "chats":<s>, "everything":<s>}
// with times in seconds since 1970, 0 for never.

import { accessSync, constants, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BackupStatus } from "@crosstalk/shared";
import { logger } from "./util/log";

const log = logger("backup");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The first one waits, so a restart doesn't start with a burst of disk work. */
const FIRST_AFTER = 5 * MINUTE;
const EVERY = HOUR;
/** A whole copy of everything over USB takes a while; anything longer than this hangs. */
const LONGEST = 5 * HOUR;

export interface BackupDeps {
  /** Crosstalk's own folder (~/.crosstalk). */
  home: string;
  kvGet: (key: string) => string | null;
  kvSet: (key: string, value: string) => void;
  /** No copy of the chats for a day (called at most once a day). */
  onLate?: (status: BackupStatus) => void;
  now?: () => number;
  /** Starts the program; resolves when it's done. */
  run?: (program: string) => Promise<unknown>;
}

async function runProgram(program: string): Promise<void> {
  const p = Bun.spawn(["nice", "-n", "10", "/bin/bash", program], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  // It clears up after itself when it's asked to stop.
  const timer = setTimeout(() => p.kill("SIGTERM"), LONGEST);
  try {
    const code = await p.exited;
    if (code) log.warn(`the backup program ended with ${code}`);
  } finally {
    clearTimeout(timer);
  }
}

export class Backup {
  private running: Promise<void> | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];

  constructor(private deps: BackupDeps) {}

  private get program() {
    return join(this.deps.home, "bin", "backup.sh");
  }

  private get now() {
    return this.deps.now?.() ?? Date.now();
  }

  /** Whether there's a backup program at all: without one, nothing here does or says anything. */
  get there(): boolean {
    try {
      accessSync(this.program, constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  status(): BackupStatus | null {
    if (!this.there) return null;
    let said: Record<string, unknown> = {};
    try {
      const j = JSON.parse(readFileSync(join(this.deps.home, "backup.json"), "utf8"));
      if (j && typeof j === "object") said = j;
    } catch {
      /* it hasn't run yet */
    }
    const at = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v * 1000 : null);
    const chatsAt = at(said.chats);
    return {
      state: said.state === "failed" || said.state === "no-disk" || said.state === "ok" ? said.state : null,
      words: typeof said.words === "string" ? said.words.slice(0, 200) : "",
      chatsAt,
      everythingAt: at(said.everything),
      running: !!this.running,
      late: said.state !== undefined && this.now - (chatsAt ?? 0) > DAY,
    };
  }

  /** One backup at a time: asked again while it runs, it's the same one. */
  backUp(): Promise<void> {
    if (!this.there) return Promise.resolve();
    this.running ??= (async () => {
      try {
        await (this.deps.run ?? runProgram)(this.program);
      } catch (e) {
        log.warn(`the backup couldn't start: ${e instanceof Error ? e.message : e}`);
      }
    })().finally(() => {
      this.running = null;
      this.tellWhenLate();
    });
    return this.running;
  }

  private tellWhenLate() {
    const s = this.status();
    if (!s?.late || this.now - Number(this.deps.kvGet("backup.toldLate") ?? 0) < DAY) return;
    this.deps.kvSet("backup.toldLate", String(this.now));
    this.deps.onLate?.(s);
  }

  start() {
    this.timers = [setTimeout(() => void this.backUp(), FIRST_AFTER), setInterval(() => void this.backUp(), EVERY)];
    for (const t of this.timers) t.unref?.();
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }
}
