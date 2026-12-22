import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeUpdates, CLAUDE_UPDATE_MIN_FREE, isNativeInstall, readDoctor, readUpdate, type ClaudeUpdateDeps } from "../src/claudeUpdates";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// What Claude Code 2.1.355 said on a Mac (22 December 2026), word for word.
const DOCTOR_ON = `Claude Code doctor
 Running: native (2.1.355)
 Commit: 8c664bec5001
 Platform: darwin-arm64
 Path: /Users/someone/.local/share/claude/versions/2.1.355
 Config install method: native
 Search: OK (bundled)
 Auto-updates: enabled
 Auto-update channel: latest
 Last update attempt: success → 2.1.316 (2026-11-01)
No installation issues found.`;
const DOCTOR_OFF = DOCTOR_ON.replace("Auto-updates: enabled", "Auto-updates: disabled (set by env: DISABLE_AUTOUPDATER)");
const UPDATED = "Current version: 2.1.330\nChecking for updates to latest version…\nUpdating to 2.1.355…\nSuccessfully updated from 2.1.330 to version 2.1.355\n";
const CURRENT = "Current version: 2.1.355\nChecking for updates to latest version…\nClaude Code is up to date (2.1.355)\n";

test("what Claude Code's doctor and updater say, read", () => {
  expect(readDoctor(DOCTOR_ON)).toEqual({ autoUpdates: "on", why: null, native: true });
  expect(readDoctor(DOCTOR_OFF)).toEqual({ autoUpdates: "off", why: "disabled (set by env: DISABLE_AUTOUPDATER)", native: true });
  expect(readDoctor("\x1b[1mRunning:\x1b[0m npm-global (2.1.300)\nAuto-updates: enabled")).toEqual({ autoUpdates: "on", why: null, native: false });
  // A doctor that says neither (another version's words) leaves both unknown.
  expect(readDoctor("Everything is fine")).toEqual({ autoUpdates: null, why: null, native: null });
  expect(readUpdate(UPDATED)).toEqual({ from: "2.1.330", to: "2.1.355", current: false });
  expect(readUpdate(CURRENT)).toEqual({ from: null, to: null, current: true });
  expect(readUpdate("Error: couldn't reach the update server")).toEqual({ from: null, to: null, current: false });
});

/** A Claude Code of the test's own: what its doctor and update answer, and every command it was asked to run. */
function rig(over: Partial<ClaudeUpdateDeps> & { doctor?: string; update?: { code: number; out: string } | Error; free?: number | null; saved?: string | null } = {}) {
  const ran: string[][] = [];
  const changes: unknown[] = [];
  let kept: string | null = over.saved ?? null;
  let clock = 1_000_000;
  const deps: ClaudeUpdateDeps = {
    bin: () => "/opt/claude",
    env: () => ({ PATH: "/usr/bin" }),
    run: async (argv) => {
      ran.push(argv);
      if (argv[1] === "doctor") return { code: 0, stdout: over.doctor ?? DOCTOR_ON, stderr: "" };
      const u = over.update ?? { code: 0, out: UPDATED };
      if (u instanceof Error) throw u;
      return { code: u.code, stdout: u.out, stderr: "" };
    },
    freeBytes: () => (over.free === undefined ? 50 * 1024 ** 3 : over.free),
    changed: (s) => changes.push(s),
    load: () => kept,
    save: (json) => {
      kept = json;
    },
    now: () => (clock += 1000),
    ...over,
  };
  return { updates: new ClaudeUpdates(deps), ran, changes, kept: () => kept };
}

test("a look updates Claude Code with its own updater, says what it did, and keeps that across a restart", async () => {
  const r = rig();
  // Nothing is said before the first look.
  expect(r.updates.state()).toBeNull();
  expect(rig({ saved: "{not json" }).updates.state()).toBeNull();
  const s = await r.updates.check();
  expect(r.ran).toEqual([["/opt/claude", "doctor"], ["/opt/claude", "update"]]);
  expect(s).toMatchObject({ on: true, why: null, from: "2.1.330", to: "2.1.355", error: null });
  expect(s.updatedAt).toBe(s.checkedAt);
  // Claude Code's line is asked again (its version changed).
  expect(r.changes).toHaveLength(1);
  // Kept: a restarted hub still knows when it last updated.
  const again = rig({ saved: r.kept() });
  expect(again.updates.state()).toEqual(s);
  // Already up to date: the look is noted, the last update stays what it was.
  const current = rig({ saved: r.kept(), update: { code: 0, out: CURRENT }, now: () => 9_000_000 });
  const t = await current.updates.check();
  expect(t).toMatchObject({ on: true, error: null, to: "2.1.355", updatedAt: s.updatedAt });
  expect(t.checkedAt).toBeGreaterThan(s.checkedAt!);
});

test("it never runs when Claude Code's own updates are off, for another kind of install, or without room", async () => {
  const off = rig({ doctor: DOCTOR_OFF });
  expect(await off.updates.check()).toMatchObject({ on: false, why: "Its updates are turned off in Claude Code's own settings (set by env: DISABLE_AUTOUPDATER).", error: null });
  expect(off.ran).toEqual([["/opt/claude", "doctor"]]);

  const npm = rig({ doctor: DOCTOR_ON.replace("Running: native", "Running: npm-global").replace("install method: native", "install method: npm-global") });
  expect(await npm.updates.check()).toMatchObject({ on: false, why: expect.stringContaining("installed another way") });
  expect(npm.ran.some((a) => a[1] === "update")).toBe(false);

  const full = rig({ free: CLAUDE_UPDATE_MIN_FREE - 1 });
  expect(await full.updates.check()).toMatchObject({ on: true, error: expect.stringMatching(/^Only 2\.\d GB free on this machine/) });
  expect(full.ran.some((a) => a[1] === "update")).toBe(false);

  const none = rig({ bin: () => null });
  expect(await none.updates.check()).toMatchObject({ on: false, why: "Claude Code isn't installed." });
  expect(none.ran).toEqual([]);

  // A doctor that doesn't say: the program's place and the environment decide (an opt-out in the environment counts).
  const quiet = rig({ doctor: "Claude Code doctor", bin: () => "/opt/claude", env: () => ({ DISABLE_AUTOUPDATER: "1" }) });
  expect(await quiet.updates.check()).toMatchObject({ on: false });
  expect(quiet.ran.some((a) => a[1] === "update")).toBe(false);
});

test("an update that fails says why in a line, and two looks at once are one", async () => {
  const failed = rig({ update: { code: 1, out: "Checking for updates to latest version…\nError: Failed to download 2.1.356: ECONNRESET\n" } });
  expect(await failed.updates.check()).toMatchObject({ on: true, error: "Error: Failed to download 2.1.356: ECONNRESET", updatedAt: null });
  const thrown = rig({ update: new Error("spawn ENOENT") });
  expect(await thrown.updates.check()).toMatchObject({ on: true, error: "spawn ENOENT" });
  // The next good look clears the error.
  const ok = rig({ saved: failed.kept() });
  expect(await ok.updates.check()).toMatchObject({ error: null, to: "2.1.355" });

  const once = rig();
  const [a, b] = await Promise.all([once.updates.check(), once.updates.check()]);
  expect(a).toEqual(b);
  expect(once.ran.filter((x) => x[1] === "update")).toHaveLength(1);
});

test("Claude Code's own install is a link into ~/.local/share/claude/versions", () => {
  const home = mkdtempSync(join(tmpdir(), "ct-claude-native-"));
  dirs.push(home);
  const versions = join(home, ".local", "share", "claude", "versions");
  mkdirSync(versions, { recursive: true });
  mkdirSync(join(home, "bin"));
  writeFileSync(join(versions, "2.1.355"), "#!/bin/sh\n");
  symlinkSync(join(versions, "2.1.355"), join(home, "bin", "claude"));
  writeFileSync(join(home, "bin", "other-claude"), "#!/bin/sh\n");
  expect(isNativeInstall(join(home, "bin", "claude"))).toBe(true);
  expect(isNativeInstall(join(home, "bin", "other-claude"))).toBe(false);
  expect(isNativeInstall(join(home, "bin", "missing"))).toBe(false);
});

test("the looks are timed: a first one after the start, then every few hours, stopped with the hub", async () => {
  const r = rig();
  r.updates.start(20, 40);
  await Bun.sleep(130);
  r.updates.stop();
  const looks = r.ran.filter((a) => a[1] === "update").length;
  expect(looks).toBeGreaterThanOrEqual(2);
  await Bun.sleep(100);
  expect(r.ran.filter((a) => a[1] === "update").length).toBe(looks);
});
