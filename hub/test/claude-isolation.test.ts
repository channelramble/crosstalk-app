// No real CLI or sign-in. Only this test's shell script and generated config directories.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelOption } from "@crosstalk/shared";
import { App } from "../src/app";
import { registerProvider } from "../src/providers";
import { claudeProvider } from "../src/providers/claude";
import { endStarted } from "./standins";
import { testHome } from "./test-home";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const done of cleanups.splice(0)) await done();
  registerProvider(claudeProvider);
  await endStarted();
});

function hub() {
  const root = mkdtempSync(join(testHome, "claude-isolation-"));
  const bin = join(root, "claude");
  writeFileSync(bin, `#!/bin/sh
set -e
cd "$CLAUDE_CONFIG_DIR"
case "$1 $2" in
  "auth login")
    [ -z "$ANTHROPIC_API_KEY$ANTHROPIC_AUTH_TOKEN$ANTHROPIC_CUSTOM_HEADERS$CLAUDE_CODE_OAUTH_TOKEN$ANTHROPIC_BASE_URL" ] || exit 2
    echo OK > terminal ;;
  "auth status") exec cat status ;;
  "auth logout") echo private-failure >&2; exit 1 ;;
  "-p /usage")
    if test -f pause; then
      touch started
      while test -f pause; do sleep .02; done
    fi
    echo '{"result":"Current week: 31% used"}' ;;
  *) exit 3 ;;
esac
`, { mode: 0o700 });
  registerProvider(claudeProvider);
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: root, maxHopsDefault: 6 } });
  app.providers.which = (p) => p === "claude" ? bin : null;
  cleanups.push(async () => {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  });
  const account = app.providers.addAccount("claude", "Work");
  const folder = app.providers.accountDir("claude", account.id);
  const status = (email: string) => writeFileSync(join(folder, "status"), JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email, subscriptionType: "pro" }));
  const refresh = () => app.providers.refreshAccount("claude", account.id);
  return { app, providers: app.providers, account, folder, status, refresh };
}

async function until(condition: () => boolean) {
  const end = Date.now() + 4_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error("Timed out waiting for the stand-in CLI");
    await Bun.sleep(10);
  }
}

test("new Claude accounts start signed out, and Main can't be duplicated until it is renamed", () => {
  const { providers, account } = hub();
  expect(account.signedIn).toBe(false);
  expect(() => providers.addAccount("claude", " MAIN ")).toThrow("already");
  expect(() => providers.renameAccount("claude", account.id, "main")).toThrow("already");
  providers.renameAccount("claude", "default", "Personal");
  expect(providers.addAccount("claude", "Main").label).toBe("Main");
});

test("the Claude login terminal keeps the isolated env and its usage check stays on the same account", async () => {
  const { app, providers, account, folder, status } = hub();
  const vars = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL"];
  const saved = vars.map((key) => [key, process.env[key]] as const);
  try {
    for (const key of vars) process.env[key] = "test-only";
    status("first@example.com");
    const flow = await providers.loginAccount("claude", account.id);
    if (flow.kind !== "terminal") throw new Error("Missing login terminal");
    expect(await app.pty.waitExit(flow.ptyId)).toBe(0);
    expect(readFileSync(join(folder, "terminal"), "utf8").trim()).toBe("OK");
    await until(() => !!app.store.getUsage("claude", account.id));
    expect(app.store.getUsage("claude", account.id)?.account).toBe("first@example.com");
    expect(app.store.getUsage("claude")).toBeUndefined();
    expect(providers.agentEnv("claude", "default").ANTHROPIC_CUSTOM_HEADERS).toBe("test-only");
    await expect(providers.logoutAccount("claude", account.id)).rejects.toThrow("couldn't sign out");
    expect(providers.account("claude", account.id).signedIn).toBe(true);
  } finally {
    for (const [key, old] of saved) {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  }
});

test("Claude keys and endpoints cannot log Main in or out through the CLI", async () => {
  const { app, providers } = hub();
  app.store.kvSet("accounts", JSON.stringify(["apikey", "endpoint"].map((kind) => ({ provider: "claude", id: kind, kind, label: kind }))));
  for (const id of ["apikey", "endpoint"]) {
    await expect(providers.loginAccount("claude", id)).rejects.toThrow("key or model server");
    await expect(providers.logoutAccount("claude", id)).rejects.toThrow("key or model server");
  }
  expect(app.pty.list()).toEqual([]);
});

for (const removed of [false, true]) {
  test(`late Claude usage cannot come back after ${removed ? "account removal" : "a new identity in the same profile"}`, async () => {
    const { app, providers, account, folder, status, refresh } = hub();
    status("first@example.com");
    await refresh();
    await providers.refreshClaudeUsage(account.id);
    expect(app.store.getUsage("claude", account.id)?.windows[0]?.usedPercent).toBe(31);
    writeFileSync(join(folder, "pause"), "");
    const pending = providers.refreshClaudeUsage(account.id);
    try {
      await until(() => existsSync(join(folder, "started")));
      if (removed) providers.removeAccount("claude", account.id);
      else {
        status("second@example.com");
        await refresh();
      }
    } finally {
      rmSync(join(folder, "pause"), { force: true });
      await pending;
    }
    expect(app.store.getUsage("claude", account.id)).toBeUndefined();
    expect(app.store.usageHistory("claude", 0, account.id)).toEqual([]);
    if (!removed) {
      await providers.refreshClaudeUsage(account.id);
      expect(app.store.getUsage("claude", account.id)?.account).toBe("second@example.com");
      expect(app.store.usageHistory("claude", 0, account.id).map((u) => u.account)).toEqual(["second@example.com"]);
    }
  });
}

test("late Claude model lists cannot replace another identity's models on the same plan", async () => {
  const { providers, account, status, refresh } = hub();
  const model = (id: string): ModelOption => ({ id, label: id, isDefault: true, description: null, defaultEffort: null, efforts: [] });
  const first = Promise.withResolvers<ModelOption[]>();
  let attempts = 0;
  registerProvider({ ...claudeProvider, listModels: async () => ++attempts === 1 ? first.promise : [model("second")], modelContext: undefined });
  status("first@example.com");
  await refresh();
  const pending = providers.models("claude", account.id);
  status("second@example.com");
  await refresh();
  first.resolve([model("first")]);
  expect((await pending).models).toEqual([]);
  expect((await providers.models("claude", account.id)).models.map((m) => m.id)).toEqual(["second"]);
  expect(attempts).toBe(2);
});

test("a slower Claude status check cannot restore the earlier login", async () => {
  const { providers, account, refresh } = hub();
  const slow = Promise.withResolvers<void>();
  let calls = 0;
  registerProvider({ ...claudeProvider, checkAuth: async () => {
    if (++calls === 1) {
      await slow.promise;
      return { signedIn: true, account: "earlier@example.com" };
    }
    return { signedIn: true, account: "latest@example.com" };
  } });
  const pending = refresh();
  await refresh();
  slow.resolve();
  expect((await pending).account).toBe("latest@example.com");
  expect(providers.account("claude", account.id).account).toBe("latest@example.com");
});
