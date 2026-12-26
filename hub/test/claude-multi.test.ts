// Two subscription logins in the same hub. The fake CLI must see the right config folder even when
// both chats have the same working directory and both accounts are being checked at once.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_ACCOUNT } from "@crosstalk/shared";
import { registerDriver } from "../src/agents";
import { ClaudeDriver } from "../src/agents/claude";
import { App } from "../src/app";
import { registerProvider } from "../src/providers";
import { claudeProvider } from "../src/providers/claude";
import { testHome } from "./test-home";

test("Claude subscriptions keep status, usage and resumed chats with the selected account", async () => {
  const root = mkdtempSync(join(testHome, "claude-multi-"));
  const main = join(root, "primary");
  mkdirSync(main);
  const bin = join(root, "claude");
  // Supply different status and usage for each login. Delegate the actual conversations to fake-claude.
  writeFileSync(bin, `#!/bin/sh
set -e
case "$CLAUDE_CONFIG_DIR" in "${testHome}"/*) ;; *) exit 1 ;; esac
case "$1 $2" in
  "auth status") exec cat "$CLAUDE_CONFIG_DIR/status" ;;
  "-p /usage") exec cat "$CLAUDE_CONFIG_DIR/usage" ;;
esac
export FAKE_CLAUDE_ARGS_OUT="$CLAUDE_CONFIG_DIR/args"
export FAKE_CLAUDE_INPUT_OUT="$CLAUDE_CONFIG_DIR/inputs"
exec "${join(import.meta.dir, "fixtures", "fake-claude")}" "$@"
`, { mode: 0o700 });
  const saved = process.env.CLAUDE_CONFIG_DIR;
  const inUse = ClaudeDriver.sessionsInUse;
  registerProvider(claudeProvider);
  registerDriver("claude", (ctx) => new ClaudeDriver(ctx, ctx.bin));
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: root, maxHopsDefault: 6 } });
  try {
    process.env.CLAUDE_CONFIG_DIR = main;
    ClaudeDriver.sessionsInUse = () => new Set();
    app.providers.which = (p) => p === "claude" ? bin : null;
    const work = app.providers.addAccount("claude", "Work");
    const accounts = [
      { id: DEFAULT_ACCOUNT, folder: main, email: "main@example.com", subscription: "max", plan: "Claude Max", percent: 74, prompt: "Check the docs" },
      { id: work.id, folder: app.providers.accountDir("claude", work.id), email: "work@example.com", subscription: "pro", plan: "Claude Pro", percent: 19, prompt: "Check the build" },
    ];
    for (const a of accounts) {
      writeFileSync(join(a.folder, "status"), JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: a.email, subscriptionType: a.subscription }));
      writeFileSync(join(a.folder, "usage"), JSON.stringify({ result: `Current week: ${a.percent}% used` }));
    }
    const check = () => Promise.all(accounts.map((a) => app.providers.refreshAccount("claude", a.id)));
    const statuses = await check();
    for (const [i, a] of accounts.entries()) {
      expect(statuses[i]).toMatchObject({ id: a.id, signedIn: true, account: a.email, plan: a.plan });
    }
    const chats = accounts.map((a) => {
      const chat = app.chats.create({ provider: "claude", account: a.id, cwd: join(root, "project"), name: a.prompt });
      const member = app.store.listMembers(chat.id)[0];
      const sessionId = crypto.randomUUID();
      app.store.setMemberSession(member.id, { sessionId });
      return { ...a, chat, member, sessionId };
    });
    for (const c of chats) app.engine.postHumanMessage(c.chat.id, c.prompt, "Phone");
    await Promise.all([app.engine.whenIdle(), app.providers.refreshUsage("claude")]);
    for (const c of chats) {
      expect(app.store.listTurns(c.chat.id).map((t) => t.status)).toEqual(["done"]);
      const args: string[] = JSON.parse(readFileSync(join(c.folder, "args"), "utf8"));
      expect(args).toContain("--resume");
      expect(args[args.indexOf("--resume") + 1]).toBe(c.sessionId);
      expect(JSON.parse(readFileSync(join(c.folder, "inputs"), "utf8"))).toBe(c.prompt);
      expect(app.store.getMemberSession(c.member.id).sessionId).toBe(c.sessionId);
      const usage = app.store.getUsage("claude", c.id);
      expect(usage).toMatchObject({ accountId: c.id, account: c.email, plan: c.plan });
      expect(usage?.windows.find((w) => w.label === "Weekly")?.usedPercent).toBe(c.percent);
    }
    const renewed: string[] = [];
    const renew = app.engine.renewIdle.bind(app.engine);
    app.engine.renewIdle = (which) => {
      for (const c of chats) if (which(c.member)) renewed.push(c.id);
      return renew(which);
    };
    writeFileSync(join(accounts[1].folder, "status"), JSON.stringify({ loggedIn: false }));
    const [first, second] = await check();
    expect(first).toMatchObject({ signedIn: true, account: accounts[0].email });
    expect(second.signedIn).toBe(false);
    expect(renewed).toEqual([work.id]);
  } finally {
    await app.shutdown();
    ClaudeDriver.sessionsInUse = inUse;
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
