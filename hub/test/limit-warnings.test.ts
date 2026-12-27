import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "../src/app";
import { limitNearWords, limitResetTime, limitWarnAt, type UsageSnapshot } from "@crosstalk/shared";
import { LimitWarnings } from "../src/limitWarnings";

const NOW = Date.UTC(2026, 10, 29, 9, 0, 0);
const HOUR = 3600_000;

function watcher(kept: Record<string, string> = {}, names: Record<string, string> = {}) {
  const said: string[] = [];
  const pushed: { title: string; body: string; tag: string; url: string }[] = [];
  let now = NOW;
  const w = new LimitWarnings({
    kvGet: (k) => kept[k] ?? null,
    kvSet: (k, v) => void (kept[k] = v),
    accountLabel: (_p, id) => names[id] ?? null,
    notice: (t) => said.push(t),
    push: (n) => pushed.push(n),
    now: () => now,
  });
  return { w, said, pushed, kept, at: (t: number) => void (now = t) };
}
const snap = (windows: UsageSnapshot["windows"], accountId = "default"): UsageSnapshot => ({ provider: "claude", accountId, account: null, plan: null, windows, credits: null, note: null, updatedAt: NOW });

test("a weekly limit is said at 80% and at 95%, a shorter one at 90%, extra usage never", () => {
  expect(limitWarnAt("Weekly")).toEqual([80, 95]);
  expect(limitWarnAt("Weekly (Fable)")).toEqual([80, 95]);
  expect(limitWarnAt("5-hour")).toEqual([90]);
  expect(limitWarnAt("Extra usage")).toEqual([]);
});

test("the weekly Fable limit nearly used up: said once on every device and as a notification, with the way on", () => {
  const t = watcher();
  const fable = { label: "Weekly (Fable)", resetsAt: NOW + 47 * HOUR };
  t.w.seen(snap([{ ...fable, usedPercent: 60 }]));
  expect(t.said).toEqual([]);
  t.w.seen(snap([{ ...fable, usedPercent: 82 }]));
  const words = `Claude Code's weekly Fable limit is at 82%. It resets ${limitResetTime(fable.resetsAt, NOW)}. When it runs out, chats on Fable stop: switch them to another model to keep going.`;
  expect(t.said).toEqual([words]);
  expect(t.pushed).toEqual([{ title: "Nearly at a limit", body: words, url: "./#/settings/usage", tag: "limit-near-claude-default-Weekly (Fable)" }]);
  // More readings in the same band: nothing more.
  t.w.seen(snap([{ ...fable, usedPercent: 85 }]));
  t.w.seen(snap([{ ...fable, usedPercent: 90, resetsAt: fable.resetsAt + 60_000 }]));
  expect(t.said.length).toBe(1);
  // The last of it: said again.
  t.w.seen(snap([{ ...fable, usedPercent: 96 }]));
  expect(t.said.length).toBe(2);
  expect(t.said[1]).toStartWith("Claude Code's weekly Fable limit is at 96%.");
  // Used up: the reply that stops says so itself.
  t.w.seen(snap([{ ...fable, usedPercent: 100 }]));
  expect(t.said.length).toBe(2);
});

test("a reading that jumps past both says the higher one only; the next period warns again; a restart doesn't repeat it", () => {
  const t = watcher();
  const week = { label: "Weekly", resetsAt: NOW + 30 * HOUR };
  t.w.seen(snap([{ ...week, usedPercent: 97 }]));
  expect(t.said).toEqual([`Claude Code has used 97% of its weekly limit. It resets ${limitResetTime(week.resetsAt, NOW)}. When it runs out, its chats stop until then: switch them to another agent or account to keep going.`]);
  // A lower reading of the same period afterwards (another device's figures, rounding) doesn't say 80% now.
  t.w.seen(snap([{ ...week, usedPercent: 81 }]));
  expect(t.said.length).toBe(1);
  // A restart: what was said is kept.
  const again = watcher(t.kept);
  again.w.seen(snap([{ ...week, usedPercent: 97 }]));
  expect(again.said).toEqual([]);
  // The next week, past 80%: said.
  again.at(week.resetsAt + HOUR);
  again.w.seen(snap([{ label: "Weekly", usedPercent: 84, resetsAt: week.resetsAt + 7 * 24 * HOUR }]));
  expect(again.said.length).toBe(1);
  expect(again.said[0]).toStartWith("Claude Code has used 84% of its weekly limit.");
});

test("each account is its own, by its name; a 5-hour limit at 90%, whose chats wait for it; nothing without a reset time", () => {
  const t = watcher({}, { default: "Personal", work: "Work" });
  t.w.seen(snap([{ label: "5-hour", usedPercent: 91, resetsAt: NOW + 2 * HOUR }], "work"));
  expect(t.said).toEqual([`Claude Code (Work) has used 91% of its 5-hour limit. It resets ${limitResetTime(NOW + 2 * HOUR, NOW)}. When it runs out, its chats wait for it to reset.`]);
  t.w.seen(snap([{ label: "5-hour", usedPercent: 91, resetsAt: NOW + 2 * HOUR }]));
  expect(t.said.length).toBe(2);
  expect(t.said[1]).toStartWith("Claude Code (Personal) has used 91%");
  t.w.seen(snap([{ label: "Weekly", usedPercent: 90, resetsAt: null }, { label: "Extra usage", usedPercent: 99, resetsAt: NOW + HOUR }]));
  expect(t.said.length).toBe(2);
  expect(limitNearWords({ provider: "claude", accountLabel: null, label: "Weekly (Opus)", resetsAt: null }, 99.6, NOW)).toBe("Claude Code's weekly Opus limit is at 99%. When it runs out, chats on Opus stop: switch them to another model to keep going.");
});

test("in the hub: a usage reading past 80% of a weekly limit is a notice on every device, once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crosstalk-near-"));
  const app = new App({ dbPath: join(dir, "hub.db"), config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  try {
    await app.start();
    const notices: string[] = [];
    app.bus.on((e) => void (e.t === "notice" && notices.push(e.text)));
    const reading = { ...snap([{ label: "Weekly (Fable)", usedPercent: 83, resetsAt: Date.now() + 40 * HOUR }]), updatedAt: Date.now() };
    app.bus.emit({ t: "usage", usage: reading });
    app.bus.emit({ t: "usage", usage: reading });
    expect(notices.length).toBe(1);
    expect(notices[0]).toStartWith("Claude Code's weekly Fable limit is at 83%.");
    // Beside a second plan the first goes by its name too: a phone's notification shows nothing else to tell them apart.
    const work = app.providers.addAccount("claude", "Work");
    app.bus.emit({ t: "usage", usage: { ...reading, windows: [{ label: "Weekly", usedPercent: 83, resetsAt: Date.now() + 40 * HOUR }] } });
    app.bus.emit({ t: "usage", usage: { ...reading, accountId: work.id, windows: [{ label: "5-hour", usedPercent: 93, resetsAt: Date.now() + HOUR }] } });
    expect(notices.slice(1).map((n) => n.split(" has used")[0])).toEqual(["Claude Code (Main)", "Claude Code (Work)"]);
  } finally {
    await app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});
