import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BackupStatus } from "@crosstalk/shared";
import { Backup } from "../src/backup";

const DAY = 24 * 60 * 60_000;

function setup(program = true) {
  const home = mkdtempSync(join(tmpdir(), "ct-backup-"));
  mkdirSync(join(home, "bin"));
  if (program) writeFileSync(join(home, "bin", "backup.sh"), `echo ran >> "$(dirname "$0")/../ran"\n`);
  const kv = new Map<string, string>();
  const late: BackupStatus[] = [];
  const at = { now: 1_800_000_000_000 };
  const said = (s: unknown) => writeFileSync(join(home, "backup.json"), typeof s === "string" ? s : JSON.stringify(s));
  const make = (run?: (p: string) => Promise<unknown>) =>
    new Backup({ home, kvGet: (k) => kv.get(k) ?? null, kvSet: (k, v) => void kv.set(k, v), onLate: (s) => late.push(s), now: () => at.now, run });
  return { home, late, at, said, make, done: () => rmSync(home, { recursive: true, force: true }) };
}

test("without a backup program there's nothing to say or run", async () => {
  const s = setup(false);
  let ran = 0;
  const b = s.make(async () => void ran++);
  s.said({ state: "ok", chats: 1 });
  expect(b.status()).toBeNull();
  await b.backUp();
  expect(ran).toBe(0);
  s.done();
});

test("it runs the owner's program, one at a time, and says while it does", async () => {
  const s = setup();
  const real = s.make();
  await real.backUp();
  expect(readFileSync(join(s.home, "ran"), "utf8")).toBe("ran\n");
  let ran = 0;
  let finish = () => {};
  const b = s.make(() => (ran++, new Promise<void>((r) => (finish = r))));
  const first = b.backUp();
  const second = b.backUp();
  await Bun.sleep(0);
  expect(ran).toBe(1);
  expect(b.status()?.running).toBe(true);
  finish();
  await Promise.all([first, second]);
  expect(b.status()?.running).toBe(false);
  s.done();
});

test("what the program says is shown, and nonsense isn't", () => {
  const s = setup();
  const b = s.make(async () => {});
  expect(b.status()).toEqual({ state: null, words: "", chatsAt: null, everythingAt: null, running: false, late: false });
  const now = s.at.now / 1000;
  s.said({ state: "ok", words: "Backed up.", checked: now, chats: now - 60, everything: 0 });
  expect(b.status()).toEqual({ state: "ok", words: "Backed up.", chatsAt: s.at.now - 60_000, everythingAt: null, running: false, late: false });
  s.said({ state: "great", words: 7, chats: "yesterday" });
  expect(b.status()).toMatchObject({ state: null, words: "", chatsAt: null });
  s.said("{half a li");
  expect(b.status()).toMatchObject({ state: null, chatsAt: null, late: false });
  s.done();
});

test("a day without a copy is told once a day, and not again once there's one", async () => {
  const s = setup();
  const b = s.make(async () => {});
  s.said({ state: "no-disk", words: "The SSD isn't connected.", chats: s.at.now / 1000 - 3600 });
  await b.backUp();
  expect(s.late).toHaveLength(0);
  s.at.now += DAY;
  await b.backUp();
  await b.backUp();
  expect(s.late).toHaveLength(1);
  expect(s.late[0]).toMatchObject({ late: true, words: "The SSD isn't connected." });
  s.at.now += DAY + 1;
  await b.backUp();
  expect(s.late).toHaveLength(2);
  s.said({ state: "ok", chats: s.at.now / 1000 });
  s.at.now += DAY - 1;
  await b.backUp();
  expect(s.late).toHaveLength(2);
  s.done();
});

test("a program that can't start doesn't stop the next one", async () => {
  const s = setup();
  let ran = 0;
  const b = s.make(async () => {
    if (!ran++) throw new Error("no such shell");
  });
  await b.backUp();
  await b.backUp();
  expect(ran).toBe(2);
  s.done();
});
