// The hub's own private files: no tool of its own agents (Crosstalk's own agent, Claude Duet) opens, changes or finds
// them, whatever the chat allows.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HOME } from "../src/config";
import { OwnTools } from "../src/agents/ownTools";
import { isPrivateFile, within } from "../src/privateFiles";

const work = realpathSync(mkdtempSync(join(tmpdir(), "ct-private-")));
const made: string[] = [];
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) return;
  writeFileSync(path, text);
  made.push(path);
};
afterAll(() => {
  for (const p of made) rmSync(p, { force: true });
  rmSync(work, { recursive: true, force: true });
});

const tools = new OwnTools({ cwd: work, env: { PATH: process.env.PATH ?? "" }, agent: "test", asksFetch: () => false });
const run = (name: string, a: Record<string, unknown>) => tools.run(name, a, new AbortController().signal, () => {}, () => {});

test("keys, sign-ins, the database and what the hub hands its agents are private; notes, uploads and chat records aren't", () => {
  const home = "/nowhere/me/.crosstalk";
  for (const f of ["secrets.json", "Secrets.json", "vapid.json", "apple-push.json", "watch-key.json", "config.json", "crosstalk.db", "crosstalk.db-wal", "run/m1/claude.json", "ssh/id", "door/crosstalk.json", "door/certs/a.key", "backups/monday/crosstalk.db", "accounts/claude/ab12/.credentials.json", "accounts/codex/cd34/auth.json"])
    expect([f, isPrivateFile(`${home}/${f}`, home)]).toEqual([f, true]);
  for (const f of ["", "handoffs/m1/chat-record.md", "accounts/claude/ab12/projects/x/memory/MEMORY.md", "models/a.gguf", "shared/secrets.json"]) expect([f, isPrivateFile(join(home, f), home)]).toEqual([f, false]);
  expect(isPrivateFile("/nowhere/me/project/secrets.json", home)).toBe(false);
  expect(isPrivateFile("/nowhere/me/.crosstalk-notes/secrets.json", home)).toBe(false);
});

test("a link into them, and a way around by .., lead to the same place", () => {
  put(join(HOME, "door", "crosstalk.json"), '{"key":"ct_moon"}');
  symlinkSync(join(HOME, "door"), join(work, "innocent"));
  expect(isPrivateFile(join(work, "innocent", "crosstalk.json"))).toBe(true);
  expect(isPrivateFile(join(HOME, "handoffs", "..", "door", "new.json"))).toBe(true);
  expect(within(work, join(work, "innocent", "crosstalk.json"))).toBe(false);
});

test("no tool of the hub's own agents opens, changes, lists or finds them", async () => {
  put(join(HOME, "secrets.json"), '{"apikey":"sun-and-moon"}\n');
  put(join(HOME, "handoffs", "m1", "chat-record.md"), "They said sun-and-moon.\n");
  const secrets = join(HOME, "secrets.json");
  const was = readFileSync(secrets, "utf8");
  for (const [name, a] of [["read_file", {}], ["write_file", { content: "x" }], ["edit_file", { old_string: "sun", new_string: "x" }], ["list_files", {}], ["search_files", { pattern: "sun" }]] as const) {
    const said = await run(name, { path: secrets, ...a });
    expect([name, said.failed]).toEqual([name, true]);
    expect(said.text).toContain("private files");
  }
  expect(readFileSync(secrets, "utf8")).toBe(was);
  // Looking through the whole folder finds what isn't private, and says nothing of the rest.
  const listed = (await run("list_files", { path: HOME })).text;
  expect(listed).toContain("chat-record.md");
  expect(listed).not.toMatch(/secrets\.json|door/);
  const found = (await run("search_files", { path: HOME, pattern: "sun-and-moon" })).text;
  expect(found).toContain("chat-record.md:1:They said sun-and-moon.");
  expect(found).not.toContain("apikey");
  // The same from a folder above it.
  expect((await run("search_files", { path: dirname(HOME), pattern: "sun-and-moon", glob: "secrets.json" })).text).not.toContain("apikey");
});

test("everywhere else a search says what it always did", async () => {
  put(join(work, "src", "a:b.ts"), "one\ntwo: three\n");
  expect((await run("search_files", { path: ".", pattern: "two" })).text).toBe("src/a:b.ts:2:two: three");
  // One file: grep names it all the same, ripgrep doesn't.
  expect((await run("search_files", { path: "src/a:b.ts", pattern: "two" })).text).toMatch(/^(src\/a:b\.ts:)?2:two: three$/);
  expect((await run("list_files", { path: "." })).text).toContain("src/a:b.ts");
});
