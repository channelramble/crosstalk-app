import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "../src/app";
import { registerProvider } from "../src/providers";
import { codexProvider } from "../src/providers/codex";
import { startServer } from "../src/server";
import { endStarted } from "./standins";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "ct-accounts-"));
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  return { dir, app, done: async () => { await app.engine.shutdown(); app.store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("accounts: add, rename, refuse duplicates/unsupported agents, and remove only when unused", async () => {
  const { app, done } = setup();
  const server = startServer(app);
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const device = (await app.auth.pair((await app.auth.createPairingCode()).code, "T", "Web"))!;
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${device.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) as any };
    };
    expect((await fetch(`${base}/api/accounts`)).status).toBe(401);
    const work = await call("POST", "/api/accounts", { provider: "claude", label: "Work" });
    expect(work.status).toBe(200);
    expect(work.body).toMatchObject({ provider: "claude", label: "Work" });
    expect(work.body.id).not.toBe("default");
    expect(existsSync(app.providers.accountDir("claude", work.body.id))).toBe(true);
    expect((await call("POST", "/api/accounts", { provider: "claude", label: "work" })).status).toBe(409); // same name
    expect((await call("POST", "/api/accounts", { provider: "muse", label: "Second" })).status).toBe(400); // can't separate sign-ins
    const renamed = await call("PATCH", `/api/accounts/claude/${work.body.id}`, { label: "Client X" });
    expect(renamed.body.label).toBe("Client X");
    const list = (await call("GET", "/api/accounts")).body as any[];
    expect(list.some((a) => a.provider === "claude" && a.id === work.body.id && a.label === "Client X")).toBe(true);
    // The agent's own sign-in can't be removed; an account an agent uses can't be either.
    expect((await call("DELETE", "/api/accounts/claude/default")).status).toBe(409);
    const room = app.createRoom({ name: "R", mode: "direct" });
    const m = app.addMember(room.id, { provider: "claude", config: { account: work.body.id } });
    const inUse = await call("DELETE", `/api/accounts/claude/${work.body.id}`);
    expect(inUse.status).toBe(409);
    expect(inUse.body.error).toContain(`@${m.handle} in R`);
    app.updateMember(m.id, { config: {} }); // back to the main account
    // An archived chat doesn't hold it: the app shows none, so it couldn't be named there as what to change first.
    const old = app.createRoom({ name: "Old", mode: "direct" });
    app.addMember(old.id, { provider: "claude", config: { account: work.body.id } });
    app.updateRoom(old.id, { archived: true });
    expect((await call("DELETE", `/api/accounts/claude/${work.body.id}`)).status).toBe(200);
    expect(existsSync(app.providers.accountDir("claude", work.body.id))).toBe(false);
  } finally { server.stop(true); await done(); }
});

test("a hub started from a chat on an extra account doesn't take that account's folder for Main's; one of yours stays", () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-started-"));
  try {
    // The Crosstalk folder that chat's hub keeps its accounts in.
    writeFileSync(join(dir, "crosstalk.db"), "");
    const started = (env: Record<string, string>) => {
      const run = Bun.spawnSync([process.execPath, "-e", `await import(${JSON.stringify(join(import.meta.dir, "../src/config.ts"))}); console.log(JSON.stringify([process.env.CLAUDE_CONFIG_DIR ?? null, process.env.CODEX_HOME ?? null]))`], { env: { PATH: process.env.PATH!, HOME: dir, CROSSTALK_HOME: join(dir, "new"), ...env } });
      return JSON.parse(run.stdout.toString());
    };
    expect(started({ CLAUDE_CONFIG_DIR: join(dir, "accounts", "claude", "1a2b3c4d"), CODEX_HOME: join(dir, "accounts", "codex", "5e6f7a8b") })).toEqual([null, null]);
    const mine = join(dir, "mine", "accounts", "claude", "work");
    expect(started({ CLAUDE_CONFIG_DIR: mine, CODEX_HOME: join(dir, "codex") })).toEqual([mine, join(dir, "codex")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each account points its agent at its own sign-in folder; saved API keys stay with the main account", () => {
  const { app, done } = setup();
  try {
    for (const [p, key] of [["claude", "CLAUDE_CONFIG_DIR"], ["codex", "CODEX_HOME"], ["gemini", "GEMINI_CLI_HOME"]] as const) {
      const a = app.providers.addAccount(p, "Second");
      expect(app.providers.agentEnv(p, a.id)[key]).toBe(app.providers.accountDir(p, a.id));
      expect(app.providers.agentEnv(p, "default")[key]).toBeUndefined();
      // Inside an account's scope, provider modules see that account without being told.
      app.providers.forAccount(p, a.id, () => {
        expect(app.providers.currentAccount(p)).toBe(a.id);
        expect(app.providers.agentEnv()[key]).toBe(app.providers.accountDir(p, a.id));
      });
      expect(app.providers.currentAccount(p)).toBe("default");
    }
    process.env.GEMINI_API_KEY = "main-key";
    try {
      const g = app.providers.accounts().find((a) => a.provider === "gemini" && a.id !== "default")!;
      expect(app.providers.agentEnv("gemini", g.id).GEMINI_API_KEY).toBeUndefined();
    } finally { delete process.env.GEMINI_API_KEY; }
  } finally { void done(); }
});

test("agents use their account; switching accounts starts fresh; limits and usage are per account", async () => {
  const { app, done } = setup();
  try {
    const work = app.providers.addAccount("codex", "Work");
    const room = app.createRoom({ name: "R", mode: "direct" });
    expect(() => app.addMember(room.id, { provider: "codex", config: { account: "nope" } })).toThrow("doesn't exist");
    const main = app.addMember(room.id, { provider: "mock", handle: "main" });
    const m = app.addMember(room.id, { provider: "codex", handle: "worker", config: { account: work.id } });
    expect(m.config.account as string).toBe(work.id);
    expect(app.addMember(room.id, { provider: "codex", handle: "plain", config: { account: "default" } }).config.account).toBeUndefined();
    // Switching account: old conversation dropped, and the room is told which account it now uses.
    app.store.setMemberSession(m.id, { threadId: "old-thread" });
    app.updateMember(m.id, { config: {} });
    expect(Object.keys(app.store.getMemberSession(m.id))).toEqual([]);
    expect(app.store.listMessages(room.id, { limit: 50 }).some((x) => x.text.includes("@worker now uses the Main account"))).toBe(true);
    // Usage is kept per account, so one account's numbers don't overwrite the other's.
    app.store.setUsage({ provider: "codex", accountId: work.id, account: "work@x.com", plan: "Pro", windows: [{ label: "5-hour", usedPercent: 95, resetsAt: Date.now() + 3600_000 } as never], credits: null, note: null, updatedAt: Date.now() });
    app.store.setUsage({ provider: "codex", account: "me@x.com", plan: "Plus", windows: [], credits: null, note: null, updatedAt: Date.now() });
    expect(app.store.getUsage("codex", work.id)?.account).toBe("work@x.com");
    expect(app.store.getUsage("codex")?.account).toBe("me@x.com");
    expect(app.store.listUsage().filter((u) => u.provider === "codex")).toHaveLength(2);
    void main;
  } finally { await done(); }
});

test("extra accounts never inherit the hub's own credentials; model lists and defaults are per account", async () => {
  const { app, done } = setup();
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { ANTHROPIC_API_KEY: "main", ANTHROPIC_AUTH_TOKEN: "main", CLAUDE_CODE_OAUTH_TOKEN: "main", OPENAI_API_KEY: "main", CODEX_API_KEY: "main", GOOGLE_API_KEY: "main" });
    const c = app.providers.addAccount("claude", "Work");
    const x = app.providers.addAccount("codex", "Work");
    const g = app.providers.addAccount("gemini", "Work");
    const ce = app.providers.agentEnv("claude", c.id);
    for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) expect(ce[k]).toBeUndefined();
    for (const k of ["OPENAI_API_KEY", "CODEX_API_KEY"]) expect(app.providers.agentEnv("codex", x.id)[k]).toBeUndefined();
    expect(app.providers.agentEnv("gemini", g.id).GOOGLE_API_KEY).toBeUndefined();
    expect(app.providers.agentEnv("claude").ANTHROPIC_API_KEY).toBe("main"); // the main account keeps them
    // Model lists are asked and cached per account (an unknown account falls back to the main one). Asked of the fake
    // Codex, never the one installed on this computer.
    app.providers.which = (p) => (p === "codex" ? join(import.meta.dir, "fixtures", "fake-codex-app") : null);
    expect((await app.providers.models("codex", x.id)).accountId).toBe(x.id);
    expect((await app.providers.models("codex")).accountId).toBe("default");
    expect((await app.providers.models("codex", "gone")).accountId).toBe("default");
    // Defaults can pick an account for new agents; it's checked, applied, and cleared if the account is removed.
    expect(() => app.setDefaults({ agent: { codex: { permissionMode: "auto", model: null, effort: null, account: "nope" } } })).toThrow("doesn't exist");
    app.setDefaults({ agent: { codex: { permissionMode: "auto", model: null, effort: null, account: x.id } } });
    const room = app.createRoom({ name: "R", mode: "direct" });
    const m = app.addMember(room.id, { provider: "codex" });
    expect(m.config.account as string).toBe(x.id);
    expect(app.addMember(room.id, { provider: "codex", config: { account: "default" } }).config.account).toBeUndefined(); // explicit choice wins
    app.updateMember(m.id, { config: {} });
    await app.providers.removeAccount("codex", x.id);
    expect(app.defaults().agent.codex?.account).toBeUndefined();
    expect(app.addMember(room.id, { provider: "codex" }).config.account).toBeUndefined();
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    await done();
  }
});

test("whatever was set to use an account goes with it when it's removed", async () => {
  const { app, done } = setup();
  try {
    const work = app.providers.addAccount("claude", "Work");
    const server = app.providers.setEndpointAccount("codex", { label: "Local", baseUrl: "http://127.0.0.1:9", apiKey: "k", models: ["qwen3"] });
    const main = { provider: "claude" as const, account: "default" };
    app.setHubSettings({ helpers: { provider: "claude", account: work.id }, teamwork: { ...app.hubSettings().teamwork, who: [main, { provider: "claude", account: work.id }] } });
    app.setDefaults({ agent: { claude: { permissionMode: "edits", model: "opus", effort: "high", helperModel: "haiku", account: work.id }, codex: { permissionMode: "ask", model: "qwen3", effort: "high", helperModel: "qwen3", account: server.id } } });
    const template = (name: string) => app.templates.list().find((t) => t.name === name);
    app.templates.create({ name: "On Work", agent: "claude", account: work.id, model: "opus", effort: "high", text: "Hi" });
    app.templates.create({ name: "On the server", agent: "codex", account: server.id, model: "qwen3", effort: "high", text: "Hi" });
    app.templates.create({ name: "On Main", agent: "claude", model: "sonnet", text: "Hi" });
    const told: string[][] = [];
    app.bus.on((e) => { if (e.t === "templates") told.push(e.templates.filter((t) => t.account).map((t) => t.name)); });

    await app.providers.removeAccount("claude", work.id);
    expect(app.hubSettings().helpers).toBeUndefined();
    expect(app.hubSettings().teamwork.who).toEqual([main]);
    expect(app.defaults().agent.claude).toEqual({ permissionMode: "edits", model: null, effort: null });
    // Claude's own model is still one: only the account goes.
    expect(template("On Work")).toMatchObject({ agent: "claude", account: null, model: "opus", effort: "high" });
    expect(told).toEqual([["On the server"]]);

    // A model server's models are nobody else's.
    await app.providers.removeAccount("codex", server.id);
    expect(app.defaults().agent.codex).toEqual({ permissionMode: "ask", model: null, effort: null });
    expect(template("On the server")).toMatchObject({ agent: "codex", account: null, model: null, effort: null });
    expect(template("On Main")).toMatchObject({ agent: "claude", account: null, model: "sonnet" });
    // A new chat starts with nothing of either.
    for (const provider of ["claude", "codex"] as const) {
      const [m] = app.store.listMembers(app.chats.create({ provider }).id);
      expect({ model: m.model, config: m.config }).toEqual({ model: null, config: {} });
    }
  } finally {
    await done();
  }
});

test("retrying a Codex sign-in fully replaces the earlier attempt: its expiry can't fail the new, successful one", async () => {
  const { codexProvider } = await import("../src/providers/codex");
  const { app, done } = setup();
  const events: any[] = [];
  app.bus.on((e) => e.t === "login" && events.push(e));
  const fake = join(import.meta.dir, "fixtures", "fake-codex-login");
  process.env.CROSSTALK_CODEX_LOGIN_TTL_MS = "300";
  try {
    const work = app.providers.addAccount("codex", "Work");
    await app.providers.forAccount("codex", work.id, () => codexProvider.startLogin!(app, fake, {})); // never completes
    process.env.FAKE_COMPLETE_MS = "150";
    await app.providers.forAccount("codex", work.id, () => codexProvider.startLogin!(app, fake, {})); // the retry succeeds
    await Bun.sleep(700); // past both the success and the first attempt's (cleared) expiry
    expect(events.map((e) => [e.accountId, e.done, e.error ?? null])).toEqual([[work.id, true, null]]);
  } finally {
    delete process.env.CROSSTALK_CODEX_LOGIN_TTL_MS;
    delete process.env.FAKE_COMPLETE_MS;
    await done();
  }
});

describe("a Codex account keeps its sign-in as apart as a Claude one", () => {
  const FAKES = ["FAKE_COMPLETE_FILE", "FAKE_LIMITS_FILE"];
  let over: (() => Promise<void>) | null = null;
  afterEach(async () => {
    for (const k of FAKES) delete process.env[k];
    await over?.();
    over = null;
    await endStarted();
  });

  /** A hub whose Codex keeps "in" or "out" in the auth.json of the CODEX_HOME it's started with (Main: "main"). */
  function codexHub() {
    const { dir, app } = setup();
    const main = join(dir, "main");
    const bin = join(dir, "codex");
    writeFileSync(bin, `#!/bin/sh
folder="\${CODEX_HOME:-${main}}"
echo "$folder" >> "${bin}.ran"
export FAKE_CODEX_AUTH_FILE="$folder/auth.json"
exec "${join(import.meta.dir, "fixtures", "fake-codex-login")}" "$@"
`, { mode: 0o700 });
    registerProvider(codexProvider);
    app.providers.which = (p) => (p === "codex" ? bin : null);
    over = async () => {
      await app.shutdown();
      rmSync(dir, { recursive: true, force: true });
    };
    const signedIn = async (label: string) => {
      const a = app.providers.addAccount("codex", label);
      writeFileSync(join(app.providers.accountDir("codex", a.id), "auth.json"), "in");
      return app.providers.refreshAccount("codex", a.id);
    };
    /** The folders Codex was started with. */
    const ran = () => (existsSync(`${bin}.ran`) ? readFileSync(`${bin}.ran`, "utf8").trim().split("\n") : []);
    return { dir, main, app, signedIn, ran };
  }

  const until = async (done: () => boolean) => {
    for (const end = Date.now() + 5_000; !done(); await Bun.sleep(10)) if (Date.now() > end) throw new Error("timed out");
  };

  test("a new one is signed out, and there's one Main", () => {
    const { app } = codexHub();
    expect(app.providers.addAccount("codex", "Work").signedIn).toBe(false);
    expect(() => app.providers.addAccount("codex", "Main")).toThrow("already");
  });

  test("removing one ends the sign-in that waits for it, and nothing makes its folder again", async () => {
    const { app, dir } = codexHub();
    process.env.FAKE_COMPLETE_FILE = join(dir, "approved");
    const a = app.providers.addAccount("codex", "Work");
    const folder = app.providers.accountDir("codex", a.id);
    const sheet = await app.signIns.start("codex", a.id);
    await until(() => app.signIns.get(sheet.id).state === "open");
    await app.providers.removeAccount("codex", a.id);
    expect(app.signIns.get(sheet.id)).toMatchObject({ state: "cancelled", words: "This account was removed." });
    writeFileSync(process.env.FAKE_COMPLETE_FILE, "");
    await Bun.sleep(300);
    expect(existsSync(folder)).toBe(false);
  });

  test("signed out, its limits are gone", async () => {
    const { app, signedIn } = codexHub();
    const a = await signedIn("Work");
    app.store.setUsage({ provider: "codex", accountId: a.id, account: a.account, plan: a.plan, windows: [{ label: "Weekly", usedPercent: 72, resetsAt: null }], credits: null, note: null, updatedAt: Date.now() });
    await app.providers.logoutAccount("codex", a.id);
    expect(app.providers.account("codex", a.id).signedIn).toBe(false);
    expect(app.store.getUsage("codex", a.id)).toBeUndefined();
  });

  test("a model server's account can't sign Main out", async () => {
    const { app, ran } = codexHub();
    app.store.kvSet("accounts", JSON.stringify([{ provider: "codex", id: "server", kind: "endpoint", label: "Qwen", baseUrl: "http://127.0.0.1:9" }]));
    await expect(app.providers.logoutAccount("codex", "server")).rejects.toThrow("key or model server");
    expect(ran()).toEqual([]);
  });

  test("limits that arrive after it was removed don't bring it back", async () => {
    const { app, dir, signedIn } = codexHub();
    const a = await signedIn("Work");
    process.env.FAKE_LIMITS_FILE = join(dir, "limits");
    const told: string[] = [];
    app.bus.on((e) => void (e.t === "usage" && e.usage.windows.length && told.push(e.usage.accountId ?? "")));
    const reading = app.providers.refreshUsage("codex");
    await until(() => existsSync(join(dir, "limits.asked")));
    await app.providers.removeAccount("codex", a.id);
    writeFileSync(process.env.FAKE_LIMITS_FILE, "");
    await reading;
    expect(app.store.getUsage("codex", a.id)).toBeUndefined();
    expect(told).toEqual([]);
  });
});
