// No real CLI or sign-in. Only this test's shell script and generated config directories.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelOption } from "@crosstalk/shared";
import { registerDriver } from "../src/agents";
import { ClaudeDriver } from "../src/agents/claude";
import type { TurnResult, TurnSink } from "../src/agents/driver";
import { App } from "../src/app";
import { registerProvider } from "../src/providers";
import { claudeProvider } from "../src/providers/claude";
import { endStarted } from "./standins";
import { testHome } from "./test-home";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const done of cleanups.splice(0)) await done();
  registerProvider(claudeProvider);
  registerDriver("claude", (ctx) => new ClaudeDriver(ctx, ctx.bin));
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
  "auth logout")
    echo "$CLAUDE_CONFIG_DIR" >> "$0.logouts"
    if test -f leaves; then echo '{"loggedIn":false}' > status; fi
    echo private-failure >&2; exit 1 ;;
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
  /** The folders the program was told to sign out of. */
  const logouts = () => (existsSync(`${bin}.logouts`) ? readFileSync(`${bin}.logouts`, "utf8").trim().split("\n") : []);
  return { app, providers: app.providers, account, folder, status, refresh, logouts };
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
      if (removed) await providers.removeAccount("claude", account.id);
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

test("a sign-in check that gets no answer changes nothing, and is asked again soon", async () => {
  const { app, providers, account, folder, status, refresh } = hub();
  const { which } = providers;
  providers.askAgainAfter = [20];
  status("first@example.com");
  await refresh();
  await providers.refreshClaudeUsage(account.id);
  const unanswered: Record<string, () => void> = {
    "prints nothing": () => writeFileSync(join(folder, "status"), ""),
    "is cut off": () => writeFileSync(join(folder, "status"), '{"loggedIn": tr'),
    "fails": () => rmSync(join(folder, "status")),
    "isn't on disk for a moment": () => void (providers.which = () => null),
  };
  for (const [how, breaks] of Object.entries(unanswered)) {
    breaks();
    const { checkedAt } = providers.account("claude", account.id);
    expect(await refresh(), how).toMatchObject({ signedIn: true, account: "first@example.com", plan: "Claude Pro", checkedAt });
    expect(app.store.getUsage("claude", account.id)?.windows[0]?.usedPercent, how).toBe(31);
    expect(app.store.usageHistory("claude", 0, account.id), how).toHaveLength(1);
    providers.which = which;
    status("first@example.com");
    await until(() => providers.account("claude", account.id).checkedAt > checkedAt);
    expect(app.store.getUsage("claude", account.id)?.windows[0]?.usedPercent, how).toBe(31);
  }
});

test("a check that's due is made in time, whoever checks in between", async () => {
  const { providers, refresh } = hub();
  let checks = 0;
  registerProvider({ ...claudeProvider, checkAuth: async () => {
    checks++;
    throw new Error("It crashed.");
  } });
  providers.askAgainAfter = [100];
  for (let i = 0; i < 20; i++) {
    await refresh();
    await Bun.sleep(20);
  }
  expect(checks).toBeGreaterThan(20);
});

test("limits kept from before the hub stopped stay with the same person, and go when it's somebody else", async () => {
  const { app, providers } = hub();
  for (const id of ["same", "other"]) {
    app.store.kvSet("accounts", JSON.stringify([{ provider: "claude", id, label: id }]));
    app.store.setUsage({ provider: "claude", accountId: id, account: "first@example.com", plan: "Claude Pro", windows: [{ label: "Weekly", usedPercent: 97, resetsAt: null }], credits: null, note: null, updatedAt: Date.now() });
    const folder = providers.accountDir("claude", id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "status"), JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: id === "same" ? "first@example.com" : "second@example.com", subscriptionType: "pro" }));
    await providers.refreshAccount("claude", id);
    expect(app.store.getUsage("claude", id)?.windows[0]?.usedPercent).toBe(id === "same" ? 97 : undefined);
  }
});

test("a sign-out that worked is shown as one, even when the command complains", async () => {
  const { app, providers, account, folder, status, refresh } = hub();
  status("first@example.com");
  await refresh();
  await providers.refreshClaudeUsage(account.id);
  writeFileSync(join(folder, "leaves"), "");
  await providers.logoutAccount("claude", account.id);
  expect(providers.account("claude", account.id)).toMatchObject({ signedIn: false, account: null });
  expect(app.store.getUsage("claude", account.id)).toBeUndefined();
});

test("removing an account signs it out first, and it goes even when that can't be done", async () => {
  const { providers, account, folder, status, refresh, logouts } = hub();
  status("first@example.com");
  await refresh();
  writeFileSync(join(folder, "leaves"), "");
  expect(await providers.removeAccount("claude", account.id)).toBe(true);
  expect(logouts()).toEqual([folder]);

  const stays = providers.addAccount("claude", "Stays signed in");
  const its = providers.accountDir("claude", stays.id);
  writeFileSync(join(its, "status"), JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "second@example.com" }));
  await providers.refreshAccount("claude", stays.id);
  expect(await providers.removeAccount("claude", stays.id)).toBe(false);
  expect(logouts()).toEqual([folder, its]);

  // Never signed in: nothing to sign out of.
  const never = providers.addAccount("claude", "Never signed in");
  expect(await providers.removeAccount("claude", never.id)).toBe(true);
  expect(logouts()).toHaveLength(2);
  expect(providers.accounts().filter((a) => a.id !== "default")).toEqual([]);
  expect([folder, its].filter((f) => existsSync(f))).toEqual([]);
});

/** An agent whose replies go on until the test ends them, with how much of its 5-hour limit is used (100: that stops the reply). */
function heldReplies(app: App, account: string, cwd: string) {
  let end: ((usedPercent: number) => void) | null = null;
  const held = { processes: 0, chat: app.chats.create({ provider: "claude", account, cwd, name: "Report" }), until: () => until(() => !!end), end: (usedPercent: number) => end!(usedPercent) };
  registerDriver("claude", () => {
    held.processes++;
    return {
      provider: "claude",
      runTurn: (_input, sink: TurnSink) =>
        new Promise<TurnResult>((resolve) => {
          end = (usedPercent) => {
            end = null;
            const window = { label: "5-hour", usedPercent, resetsAt: Date.now() + 3_600_000 };
            sink.rateLimit({ windows: [window] });
            resolve(usedPercent < 100 ? { ok: true, text: "Done." } : { ok: false, error: "Limit reached", limit: { kind: "usage", label: window.label, resetsAt: window.resetsAt, source: "event" } });
          };
        }),
      interrupt: async () => {},
      dispose: async () => {},
      canEndWhenIdle: () => true,
    };
  });
  return held;
}

test("what a reply on the earlier sign-in says of its limits never becomes the next one's, nor a signed-out account's", async () => {
  const { app, providers, account, folder, status, refresh } = hub();
  const reply = heldReplies(app, account.id, folder);
  const ask = async (whileItAnswers: () => Promise<unknown>, usedPercent: number) => {
    app.engine.postHumanMessage(reply.chat.id, "Write the report", "Phone");
    await reply.until();
    await whileItAnswers();
    reply.end(usedPercent);
    await app.engine.whenIdle();
    const u = app.store.getUsage("claude", account.id);
    return u && [u.account, u.plan, ...u.windows.map((w) => `${w.label} ${w.usedPercent}%`)];
  };
  status("first@example.com");
  await refresh();
  // Its limits weren't read yet: what a reply says of them is this person's.
  expect(await ask(async () => {}, 88)).toEqual(["first@example.com", "Claude Pro", "5-hour 88%"]);
  const second = async () => {
    status("second@example.com");
    await refresh();
    await providers.refreshClaudeUsage(account.id);
  };
  expect(await ask(second, 99)).toEqual(["second@example.com", "Claude Pro", "Weekly 31%"]);
  expect(reply.processes).toBe(1);
  expect(await ask(async () => {}, 12)).toEqual(["second@example.com", "Claude Pro", "Weekly 31%", "5-hour 12%"]);
  expect(reply.processes).toBe(2);
  writeFileSync(join(folder, "leaves"), "");
  expect(await ask(() => providers.logoutAccount("claude", account.id), 13)).toBeUndefined();
});

test("a chat that waits for the earlier sign-in's limit carries on once somebody else signs in", async () => {
  const { app, account, folder, status, refresh } = hub();
  const reply = heldReplies(app, account.id, folder);
  status("first@example.com");
  await refresh();
  app.engine.postHumanMessage(reply.chat.id, "Write the report", "Phone");
  await reply.until();
  reply.end(100);
  await until(() => !!app.engine.limitWaiting(reply.chat.id));
  status("second@example.com");
  await refresh();
  await reply.until();
  reply.end(5);
  await app.engine.whenIdle();
  expect(app.store.listTurns(reply.chat.id).map((t) => t.status).sort()).toEqual(["done", "stopped"]);
});
