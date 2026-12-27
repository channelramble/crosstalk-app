// What the person set up for Claude Code on this machine goes for each of its sign-ins (providers/claudeSetup.ts), and a
// conversation copied from one sign-in's folder to another's (local-sessions.ts).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { App } from "../src/app";
import { bringClaudeConversation, claudeHome, claudeNotesDir, claudeProjectDirName, claudeProjectRoot, claudeProjectsDir, claudeTranscriptPath } from "../src/local-sessions";
import { claudeSetupEnv, extraClaudeFolder, shareClaudeSetup, sharedMcpServers, sharedNotesDir } from "../src/providers/claudeSetup";
import { mergeSettings } from "../src/providers/sharedSetup";
import { testHome } from "./test-home";

let root: string;
let main: string;
let dir: string;
const before = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(testHome, "claude-setup-")));
  main = join(root, "main");
  dir = join(root, "work");
  mkdirSync(main);
  mkdirSync(dir);
  process.env.CLAUDE_CONFIG_DIR = main;
});
afterEach(() => {
  if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = before;
  rmSync(root, { recursive: true, force: true });
});
const put = (path: string, text = "x") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
};
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const git = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "protocol.file.allow=always", ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  expect(r.stderr.toString() + r.exitCode).toEndWith("0");
};

test("no test ever takes the real ~/.claude for the main sign-in's folder", () => {
  delete process.env.CLAUDE_CONFIG_DIR;
  expect(claudeHome().startsWith(testHome)).toBe(true);
});

describe("instructions, skills and the like", () => {
  test("an extra sign-in reads Main's, and follows as they change", () => {
    put(join(main, "CLAUDE.md"), "Always answer in Dutch.");
    put(join(main, "agents", "tester.md"));
    put(join(main, "skills", "browser", "SKILL.md"), "how to browse");
    put(join(main, "skills", "synced", "theirs", "SKILL.md"));
    put(join(main, ".credentials.json"), "secret");
    shareClaudeSetup(dir);
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("Always answer in Dutch.");
    expect(existsSync(join(dir, "agents", "tester.md"))).toBe(true);
    expect(readFileSync(join(dir, "skills", "browser", "SKILL.md"), "utf8")).toBe("how to browse");
    for (const own of [".credentials.json", "projects", "skills/synced", "commands"]) expect(existsSync(join(dir, own))).toBe(false);
    // Removed from Main: gone here too. Added there: here the next time.
    rmSync(join(main, "skills", "browser"), { recursive: true });
    rmSync(join(main, "CLAUDE.md"));
    put(join(main, "skills", "later", "SKILL.md"));
    shareClaudeSetup(dir);
    expect(lstatSync(join(dir, "CLAUDE.md"), { throwIfNoEntry: false })).toBeUndefined();
    expect(lstatSync(join(dir, "skills", "browser"), { throwIfNoEntry: false })).toBeUndefined();
    expect(existsSync(join(dir, "skills", "later", "SKILL.md"))).toBe(true);
  });

  test("what the account has of its own stays", () => {
    put(join(main, "CLAUDE.md"), "Main's");
    put(join(main, "skills", "browser", "SKILL.md"), "Main's");
    put(join(main, "rules", "a.md"), "Main's");
    put(join(dir, "CLAUDE.md"), "Its own");
    put(join(dir, "skills", "browser", "SKILL.md"), "Its own");
    mkdirSync(join(dir, "rules")); // empty, as Claude Code can leave one
    symlinkSync("/nowhere/else", join(dir, "loop.md")); // the person's own, on a drive that isn't there now
    shareClaudeSetup(dir);
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("Its own");
    expect(readFileSync(join(dir, "skills", "browser", "SKILL.md"), "utf8")).toBe("Its own");
    expect(readFileSync(join(dir, "rules", "a.md"), "utf8")).toBe("Main's");
    expect(readlinkSync(join(dir, "loop.md"))).toBe("/nowhere/else");
  });

  test("removing the account leaves Main's files alone", async () => {
    const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: root, maxHopsDefault: 6 } });
    try {
      const skill = put(join(main, "skills", "browser", "SKILL.md"));
      const rule = put(join(main, "rules", "a.md"));
      const note = put(join(claudeNotesDir(root), "MEMORY.md"));
      const { id } = app.providers.addAccount("claude", "Work");
      const env = app.providers.agentEnv("claude", id);
      expect(existsSync(join(env.CLAUDE_CONFIG_DIR, "skills", "browser", "SKILL.md"))).toBe(true);
      await app.providers.removeAccount("claude", id);
      expect(existsSync(env.CLAUDE_CONFIG_DIR)).toBe(false);
      for (const f of [skill, rule, note]) expect(existsSync(f)).toBe(true);
    } finally {
      void app.shutdown();
    }
  });
});

describe("settings", () => {
  test("Main's go for the account, except what's about a sign-in, and what the account changed", () => {
    put(join(main, "settings.json"), JSON.stringify({
      model: "opus", apiKeyHelper: "/bin/key", fastMode: true, theme: "dark", permissions: { allow: ["Bash(ls)"], deny: ["Read(x)"] },
      hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] }, env: { ANTHROPIC_API_KEY: "sk-main", CLAUDE_CODE_USE_BEDROCK: "1", EDITOR: "vim" },
    }));
    shareClaudeSetup(dir);
    const got = json(join(dir, "settings.json"));
    expect(got).toEqual({ theme: "dark", permissions: { allow: ["Bash(ls)"], deny: ["Read(x)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] }, env: { EDITOR: "vim" } });
    expect(statSync(join(dir, "settings.json")).mode & 0o777).toBe(0o600);
    // The account's own Claude Code changes one and adds one; Main changes others.
    put(join(dir, "settings.json"), JSON.stringify({ ...got, theme: "light", model: "sonnet" }));
    put(join(main, "settings.json"), JSON.stringify({ theme: "ansi", permissions: { allow: ["Bash(ls)", "Bash(git status)"] }, env: { EDITOR: "vim", PAGER: "less" } }));
    shareClaudeSetup(dir);
    expect(json(join(dir, "settings.json"))).toEqual({ theme: "light", model: "sonnet", permissions: { allow: ["Bash(ls)", "Bash(git status)"] }, env: { EDITOR: "vim", PAGER: "less" } });
    // Nothing changed since: nothing is written.
    const was = statSync(join(dir, "settings.json")).ino;
    shareClaudeSetup(dir);
    expect(statSync(join(dir, "settings.json")).ino).toBe(was);
  });

  test("one that can't be read now is left for the next time", () => {
    put(join(main, "settings.json"), "{ half");
    put(join(dir, "settings.json"), '{"theme":"dark"}');
    shareClaudeSetup(dir);
    expect(json(join(dir, "settings.json"))).toEqual({ theme: "dark" });
    put(join(main, "settings.json"), '{"theme":"light","language":"nl"}');
    put(join(dir, "settings.json"), "{ half");
    shareClaudeSetup(dir);
    expect(readFileSync(join(dir, "settings.json"), "utf8")).toBe("{ half");
  });

  test("key by key: a setting the account took out stays out, one Main took out goes", () => {
    expect(mergeSettings({ a: 1, b: { x: 1, y: 2 } }, { b: { x: 1 } }, { a: 1, b: { x: 1, y: 2 } })).toEqual({ b: { x: 1 } });
    expect(mergeSettings({}, { a: 1, own: 2 }, { a: 1 })).toEqual({ own: 2 });
  });
});

describe("plugins, MCP servers and notes", () => {
  test("Main's plugins, unless the account has some of its own", () => {
    expect(claudeSetupEnv(dir)).toEqual({});
    put(join(main, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "a@b": [{ installPath: "/x" }] } }));
    expect(claudeSetupEnv(dir)).toEqual({ CLAUDE_CODE_PLUGIN_CACHE_DIR: join(main, "plugins") });
    put(join(dir, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: {} }));
    expect(claudeSetupEnv(dir)).toEqual({ CLAUDE_CODE_PLUGIN_CACHE_DIR: join(main, "plugins") });
    put(join(dir, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "c@d": [{ installPath: "/y" }] } }));
    expect(claudeSetupEnv(dir)).toEqual({});
  });

  test("MCP servers for every project and for this one, not those switched off here or the account's own", () => {
    const cwd = join(root, "project");
    mkdirSync(cwd);
    put(join(main, ".claude.json"), JSON.stringify({
      oauthAccount: { emailAddress: "main@example.com" },
      mcpServers: { browser: { url: "http://127.0.0.1:1" }, off: { command: "off" }, both: { command: "main" } },
      projects: { [cwd]: { mcpServers: { here: { command: "here" } }, disabledMcpServers: ["off"] }, "/elsewhere": { mcpServers: { there: { command: "there" } } } },
    }));
    put(join(dir, ".claude.json"), JSON.stringify({ mcpServers: { both: { command: "its own" } } }));
    expect(sharedMcpServers(dir, cwd)).toEqual({ browser: { url: "http://127.0.0.1:1" }, here: { command: "here" } });
    rmSync(join(dir, ".claude.json"));
    expect(Object.keys(sharedMcpServers(dir, cwd))).toEqual(["browser", "both", "here"]);
    rmSync(join(main, ".claude.json"));
    expect(sharedMcpServers(dir, cwd)).toEqual({});
  });

  test("notes are kept in one place, with what the account noted before", () => {
    const cwd = join(root, "project");
    mkdirSync(cwd);
    const mains = claudeNotesDir(cwd);
    const own = claudeNotesDir(cwd, claudeProjectsDir(dir));
    put(join(mains, "MEMORY.md"), "- [Tests](tests.md) — run them all");
    put(join(mains, "tests.md"), "Main's words");
    put(join(own, "MEMORY.md"), "- [Tests](tests.md) — run them all\n- [Deploy](deploy.md) — never on Friday\n");
    put(join(own, "tests.md"), "other words");
    put(join(own, "deploy.md"), "never on Friday");
    expect(sharedNotesDir(dir, cwd)).toBe(mains);
    expect(readFileSync(join(mains, "MEMORY.md"), "utf8")).toBe("- [Tests](tests.md) — run them all\n- [Deploy](deploy.md) — never on Friday\n");
    expect(readFileSync(join(mains, "tests.md"), "utf8")).toBe("Main's words");
    expect(readFileSync(join(mains, "deploy.md"), "utf8")).toBe("never on Friday");
    // One that's deleted later stays deleted.
    rmSync(join(mains, "deploy.md"));
    put(join(mains, "MEMORY.md"), "- [Tests](tests.md) — run them all\n");
    sharedNotesDir(dir, cwd);
    expect(existsSync(join(mains, "deploy.md"))).toBe(false);
    expect(readFileSync(join(mains, "MEMORY.md"), "utf8")).not.toContain("Deploy");
    // A folder the person chose for them is theirs to choose.
    put(join(dir, "settings.json"), JSON.stringify({ autoMemoryDirectory: "~/notes" }));
    expect(sharedNotesDir(dir, cwd)).toBeNull();
  });

  test("only an extra sign-in's own folder counts as one", () => {
    expect(extraClaudeFolder({})).toBeNull();
    expect(extraClaudeFolder({ CLAUDE_CONFIG_DIR: `${main}/` })).toBeNull();
    expect(extraClaudeFolder({ CLAUDE_CONFIG_DIR: dir })).toBe(dir);
  });
});

test("the project a folder belongs to, as Claude Code counts it", () => {
  const repo = join(root, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  git(repo, "init", "-q");
  put(join(repo, "a.txt"));
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "a");
  git(repo, "worktree", "add", "-q", join(root, "tree"));
  git(root, "clone", "-q", "--bare", repo, "bare.git");
  git(join(root, "bare.git"), "worktree", "add", "-q", join(root, "bare-tree"));
  git(repo, "submodule", "add", "-q", join(root, "bare.git"), "sub");
  symlinkSync(join(repo, "src"), join(root, "link"));
  expect(claudeProjectRoot(join(repo, "src"))).toBe(repo);
  expect(claudeProjectRoot(join(root, "tree"))).toBe(repo);
  expect(claudeProjectRoot(join(root, "link"))).toBe(repo);
  expect(claudeProjectRoot(join(root, "bare-tree"))).toBe(join(root, "bare.git"));
  expect(claudeProjectRoot(join(repo, "sub"))).toBe(join(repo, "sub"));
  expect(claudeProjectRoot(join(root, "not-made-yet"))).toBe(join(root, "not-made-yet"));
  expect(claudeNotesDir(join(root, "tree"))).toBe(join(main, "projects", claudeProjectDirName(repo), "memory"));
});

describe("a conversation brought from one sign-in's folder to another's", () => {
  const ID = "0f6f1c1e-1111-4222-8333-444455556666";
  const line = (type: string, uuid: string | null, text = "") => `${JSON.stringify({ type, ...(uuid ? { uuid } : {}), cwd: "/work", message: { role: type, content: text } })}\n`;
  let a: string;
  let b: string;
  beforeEach(() => {
    a = claudeProjectsDir(main);
    b = claudeProjectsDir(dir);
  });
  const file = (projects: string) => join(projects, "-work", `${ID}.jsonl`);

  test("whole, with what's saved beside it; and back, once it went on there", () => {
    expect(bringClaudeConversation(ID, a, b)).toBeNull();
    put(file(a), line("user", "u1", "hi") + line("assistant", "a1", "hello"));
    put(join(a, "-work", ID, "subagents", "agent-1.jsonl"), "helper");
    expect(bringClaudeConversation(ID, a, b)).toBe("copied");
    expect(claudeTranscriptPath(ID, b)).toBe(file(b));
    expect(readFileSync(join(b, "-work", ID, "subagents", "agent-1.jsonl"), "utf8")).toBe("helper");
    // Main's Claude Code adds a line nobody said as it exits; the other account goes on, and its helper too.
    appendFileSync(file(a), line("last-prompt", null));
    appendFileSync(file(b), line("user", "u2", "more") + line("assistant", "a2", "done"));
    appendFileSync(join(b, "-work", ID, "subagents", "agent-1.jsonl"), " went on");
    expect(bringClaudeConversation(ID, b, a)).toBe("copied");
    expect(readFileSync(file(a), "utf8")).toBe(readFileSync(file(b), "utf8"));
    expect(readFileSync(join(a, "-work", ID, "subagents", "agent-1.jsonl"), "utf8")).toBe("helper went on");
  });

  test("the one that's there is kept when it's the newer one, and neither is touched when both went on", () => {
    put(file(a), line("user", "u1") + line("assistant", "a1"));
    bringClaudeConversation(ID, a, b);
    appendFileSync(file(b), line("user", "u2"));
    const newer = readFileSync(file(b), "utf8");
    expect(bringClaudeConversation(ID, a, b)).toBe("there");
    expect(readFileSync(file(b), "utf8")).toBe(newer);
    appendFileSync(file(a), line("user", "u3"));
    expect(bringClaudeConversation(ID, a, b)).toBeNull();
    expect(bringClaudeConversation(ID, b, a)).toBeNull();
    expect(readFileSync(file(b), "utf8")).toBe(newer);
  });

  test("they can differ from the very first line, and past the first of many blocks", () => {
    put(file(a), line("mode", null) + line("user", "u1"));
    put(file(b), line("other", null) + line("user", "u1") + line("user", "u2"));
    expect(bringClaudeConversation(ID, b, a)).toBe("copied");
    const long = Array.from({ length: 4000 }, (_, i) => line("user", `x${i}`, "y".repeat(100))).join("");
    put(file(a), long + line("user", "end-a"));
    put(file(b), long + line("user", "end-b"));
    expect(bringClaudeConversation(ID, a, b)).toBeNull();
    put(file(b), long);
    expect(bringClaudeConversation(ID, a, b)).toBe("copied");
  });
});
