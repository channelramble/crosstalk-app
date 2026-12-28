// Claude Duet's connector (duet/index.ts): its switch, its key, who may knock, and how the app is told where it stands.
// The entrance is a stand-in (fixtures/stand-in-duet.ts): nothing here reaches Tailscale, Claude or the internet.

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DuetStatus, ServerEvent } from "@crosstalk/shared";
import { App } from "../src/app";
import { isClaudes } from "../src/duet";
import { startServer } from "../src/server";
import { standInDoor, standInDuet } from "./fixtures/stand-in-duet";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function until(what: string, cond: () => unknown, ms = 5000) {
  for (const end = Date.now() + ms; !(await cond()); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
}

const LINK = "https://login.tailscale.com/a/abc123";
const HOST = "https://door-abcde.tail0000.ts.net";

async function setup(o: { dir?: string; dbPath?: string } = {}) {
  const work = mkdtempSync(join(tmpdir(), "ct-duet-"));
  const dir = o.dir ?? join(work, "door");
  const door = standInDoor();
  let named = false;
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: work, maxHopsDefault: 6 }, duet: { dir, door: { program: async () => door.program, lookup: async () => named } } });
  const server = startServer(app);
  const events: DuetStatus[] = [];
  app.bus.on((e: ServerEvent) => void (e.t === "duet" && events.push(e.status)));
  cleanups.push(async () => {
    await app.duet.shutdown();
    server.stop(true);
    await app.engine.shutdown();
    app.store.close();
    door.gone();
    rmSync(work, { recursive: true, force: true });
  });
  const phone = (await app.auth.pair((await app.auth.createPairingCode()).code, "Phone", "Web"))!;
  const call = async (method: string, path: string, body?: unknown, token = phone.token) => {
    const r = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: (await r.json().catch(() => null)) as Json };
  };
  const duet = standInDuet(() => ({ port: app.duet.port, key: app.duet.key() ?? "" }));
  return { app, call, door, dir, work, duet, events, named: (v: boolean) => (named = v), step: () => app.duet.status().step };
}

/** Switched on, approved, open. */
async function open(s: Awaited<ReturnType<typeof setup>>) {
  s.named(true);
  await s.call("PUT", "/api/duet", { on: true });
  s.door.says("open", { url: HOST });
  await until("the entrance to open", () => s.step() === "open");
}

test("off until it's switched on: nothing listens, there's no Duet to start a chat with, and the way there is said", async () => {
  const { app, call } = await setup();
  expect(app.duet.port).toBeNull();
  expect((await call("GET", "/api/duet")).body).toMatchObject({ on: false, step: "off", address: null, link: null, hasKey: false });
  expect(app.providers.accounts().some((a) => a.provider === "duet")).toBe(false);
  const chat = await call("POST", "/api/chats", { provider: "duet", account: "claude" });
  expect(chat.status).toBe(400);
  expect(chat.body.error).toBe("Claude Duet's connector is off. Turn it on in Settings → Accounts → Claude Duet, then start the chat.");
  expect((await call("GET", "/api/duet/key")).status).toBe(410);
});

test("switched on: each step the person has to do is told with its link, then the address and the key to put into Claude", async () => {
  const s = await setup();
  const { app, call, door, dir, events } = s;
  const on = await call("PUT", "/api/duet", { on: true });
  expect(on.body.on).toBe(true);
  const { device } = on.body as DuetStatus;
  expect(device).toMatch(/^door-[a-z0-9]{5}$/);
  await until("it to start", () => s.step() === "starting" && door.args.length);
  // Only this one path, only to the hub's own listener on this machine.
  expect(door.args).toEqual(["--dir", dir, "--name", device!, "--to", `http://127.0.0.1:${app.duet.port}`, "--path", "/mcp"]);

  // Never a link that isn't Tailscale's: the person is asked to open it and sign in there.
  door.says("sign-in", { url: "https://login.tailscale.com.evil.example/a/1" });
  door.says("sign-in", { url: LINK });
  await until("the sign-in link", () => s.step() === "sign-in");
  expect(events.some((e) => e.link?.includes("evil"))).toBe(false);
  expect(app.duet.status()).toMatchObject({ link: LINK, address: null });
  expect(app.duet.unreachable()).toBe("Claude Duet can't reach this machine yet: a step is left in Settings → Accounts → Claude Duet. Do that, then tap Try again.");
  door.says("approval", { url: "https://login.tailscale.com/admin/machines" });
  await until("the approval", () => s.step() === "approval");
  door.says("allow", { url: "https://login.tailscale.com/f/funnel?node=1" });
  await until("the permission", () => s.step() === "allow");

  // Open, but its new name isn't known everywhere yet.
  door.says("open", { url: HOST });
  await until("it to open", () => s.step() === "naming");
  expect(app.duet.status().address).toBe(`${HOST}/mcp`);
  const key = (await call("GET", "/api/duet/key")).body.key as string;
  expect(key).toMatch(/^ct_[\w-]{43}$/);
  // The key is in no status and no event, and only this user can read its file.
  await until("the event", () => events.at(-1)?.address);
  expect(JSON.stringify([app.duet.status(), events])).not.toContain(key.slice(3, 20));
  expect(statSync(join(dir, "crosstalk.json")).mode & 0o777).toBe(0o600);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  // Nobody can answer before Claude has the connector: a message says so instead of waiting.
  expect(app.duet.unreachable()).toBe("Claude doesn't have the connector yet. Add it as Settings → Accounts → Claude Duet says, then tap Try again.");

  // Its account is there, for New chat and Switch agent, and never among the costs.
  expect(app.providers.accounts().filter((a) => a.provider === "duet")).toMatchObject([{ id: "claude", label: "Claude Duet", kind: "endpoint", signedIn: true, plan: "Works in Claude" }]);
  expect(app.spend.accounts().some((a) => a.provider === "duet")).toBe(false);
  expect((await app.providers.models("duet", "claude")).models.map((m) => m.label)).toEqual(["As set in Duet"]);
  // It goes with its switch, not by itself, and no service is run on it.
  const removed = await call("DELETE", "/api/accounts/duet/claude");
  expect([removed.status, removed.body.error]).toEqual([409, "Claude Duet goes with its connector: switch that off in Settings → Accounts → Claude Duet."]);
  expect(() => app.providers.setEndpointAccount("duet", { baseUrl: "http://127.0.0.1:1", models: ["x"] })).toThrow("can't use your own models here");
});

test("who may knock: Claude's addresses with the key, nobody else, and a key that got out is told", async () => {
  expect(["160.79.104.0", "160.79.111.255", "153.61.216.9", "153.61.223.1"].every(isClaudes)).toBe(true);
  expect(["160.79.103.255", "160.79.112.0", "153.61.224.0", "8.8.8.8", "", "160.79.104", "::1", "999.79.104.1"].some(isClaudes)).toBe(false);

  const s = await setup();
  await open(s);
  const { app, duet } = s;
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  expect((await duet.post(list, { key: null })).status).toBe(401);
  expect((await duet.post(list, { key: "ct_wrong" })).status).toBe(401);
  expect((await duet.post(list, { path: "/" })).status).toBe(404);
  expect((await duet.post(list, { path: "/api/duet/key" })).status).toBe(404);
  // From elsewhere there's nothing here, whatever they bring.
  expect((await duet.post(list, { from: "203.0.113.7", key: "ct_wrong" })).status).toBe(404);
  expect((await duet.post(list, { from: null })).status).toBe(404);
  expect(app.duet.status().usedAt).toBeNull();
  expect((await duet.post(list, { from: "203.0.113.7" })).status).toBe(404);
  expect(app.duet.status().problem).toContain("Something used the connector's key from 203.0.113.7");
  // A new key, and the old one is nobody's.
  const old = app.duet.key()!;
  const { key } = (await s.call("POST", "/api/duet/key")).body;
  expect(key).not.toBe(old);
  expect((await duet.post(list, { key: old })).status).toBe(401);
  expect((await duet.post(list)).status).toBe(200);
  expect(app.duet.status().problem).toBeNull();
  expect(app.duet.unreachable()).toBeNull();
});

test("the protocol, as Claude speaks it", async () => {
  const s = await setup();
  await open(s);
  const { duet } = s;
  const hello = await duet.ask("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "Anthropic", version: "1" } });
  expect(hello.result).toMatchObject({ protocolVersion: "2025-11-25", serverInfo: { name: "crosstalk" }, capabilities: { tools: {} } });
  expect(hello.result.instructions).toContain("next_job");
  expect((await duet.post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
  expect((await duet.post("", { method: "GET" })).status).toBe(405);
  expect((await duet.post("", { method: "DELETE" })).status).toBe(405);
  expect((await duet.post("{nope")).status).toBe(400);
  expect((await duet.post("[]")).status).toBe(400);
  expect((await duet.ask("resources/list")).error.code).toBe(-32601);
  expect((await duet.ask("tools/call", { name: "format_disk" })).error.code).toBe(-32602);
  const { tools } = (await duet.ask("tools/list")).result;
  // Their names are what the person gave permissions in Claude for: they stay.
  expect(tools.map((t: Json) => t.name)).toEqual(["next_job", "read_file", "list_files", "search_files", "edit_file", "write_file", "run_command", "keep_waiting", "update_plan", "say", "ask_owner", "read_chat", "finish_job"]);
  expect(tools.filter((t: Json) => t.annotations.readOnlyHint).map((t: Json) => t.name)).toEqual(["read_file", "list_files", "search_files", "keep_waiting", "read_chat"]);
  // A tool that's used outside a job says what to do.
  expect(await duet.call("read_file", { job: "jxxxxx", path: "a" })).toMatchObject({ error: true, text: "There's no job jxxxxx. Call next_job for the next one." });
});

test("the key can be read until Claude has had it for an hour; after that only its hash is kept, and it goes on working", async () => {
  const s = await setup();
  await open(s);
  const key = s.app.duet.key()!;
  expect((await s.duet.post({ jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);
  const file = join(s.dir, "crosstalk.json");
  const kept = JSON.parse(readFileSync(file, "utf8")) as { name: string; key: string; firstAt: number; usedAt: number };
  expect([kept.key, typeof kept.firstAt, typeof kept.usedAt]).toEqual([key, "number", "number"]);
  expect((await s.call("GET", "/api/duet/key")).body.key).toBe(key);
  await s.app.duet.shutdown();

  // The hub starts again two hours later.
  writeFileSync(file, JSON.stringify({ ...kept, firstAt: kept.firstAt - 2 * 3600_000 }));
  const later = await setup({ dir: s.dir });
  await open(later);
  expect(later.app.duet.status()).toMatchObject({ device: kept.name, hasKey: false });
  const gone = await later.call("GET", "/api/duet/key");
  expect([gone.status, gone.body.code]).toEqual([410, "gone"]);
  expect(readFileSync(file, "utf8")).not.toContain(key.slice(3, 20));
  const again = standInDuet(() => ({ port: later.app.duet.port, key }));
  expect((await again.post({ jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);
  expect((await again.post({ jsonrpc: "2.0", id: 1, method: "ping" }, { key: `${key}x` })).status).toBe(401);
});

test("only the person's own devices set it up or read the key", async () => {
  const s = await setup();
  await open(s);
  const routes = [["GET", "/api/duet"], ["GET", "/api/duet/key"], ["POST", "/api/duet/key"], ["PUT", "/api/duet"], ["DELETE", "/api/duet"]] as const;
  // A linked machine's hub, with its agents' sign-in and with the person's (links people made before peer sign-ins).
  for (const scope of ["peer", "full"] as const) {
    const hub = (await s.app.auth.pair((await s.app.auth.createPairingCode(undefined, { scope, hubId: "h_other" })).code, "Linux box", "Hub"))!;
    for (const [method, path] of routes) expect([scope, method, path, (await s.call(method, path, method === "PUT" ? { on: false } : undefined, hub.token)).status]).toEqual([scope, method, path, 403]);
  }
  for (const [method, path] of routes) expect((await s.call(method, path, undefined, "nobody")).status).toBe(401);
  expect((await s.call("PUT", "/api/duet", { on: "yes" })).status).toBe(400);
  expect(s.app.duet.on).toBe(true);
  expect(s.app.duet.key()).not.toBeNull();
});

test("off again: the entrance closes, and what counted on it hears why; its account stays only for a chat that has it", async () => {
  const s = await setup();
  await open(s);
  const { app, call, door, duet } = s;
  await duet.ask("ping");
  const chat = await call("POST", "/api/chats", { provider: "duet", account: "claude", name: "With Duet" });
  expect(chat.status).toBe(200);
  await call("POST", `/api/rooms/${chat.body.id}/messages`, { text: "Hello Duet" });
  await until("it to wait", () => app.duet.status().waiting === 1);
  const off = await call("PUT", "/api/duet", { on: false });
  expect(off.body).toMatchObject({ on: false, step: "off", address: null, waiting: 0 });
  expect(app.duet.port).toBeNull();
  expect(door.heard).toEqual(["closed"]);
  await until("the reply to end", () => !app.engine.isBusy(chat.body.id));
  expect(app.store.listMessages(chat.body.id).at(-1)).toMatchObject({ authorKind: "agent", status: "error" });
  expect(app.store.listMessages(chat.body.id).at(-1)!.text).toContain("Claude Duet's connector was switched off.");
  // The chat can still be read, and switched to another agent; there's nothing to start a new one on.
  expect(app.providers.accounts().some((a) => a.provider === "duet")).toBe(true);
  expect((await call("POST", "/api/chats", { provider: "duet", account: "claude" })).status).toBe(400);
  expect(app.duet.unreachable()).toBe("Claude Duet's connector is off. Turn it on in Settings → Accounts → Claude Duet, then tap Try again.");
  await call("DELETE", `/api/rooms/${chat.body.id}`);
  await call("PUT", "/api/duet", { on: true });
  await call("PUT", "/api/duet", { on: false });
  expect(app.providers.accounts().some((a) => a.provider === "duet")).toBe(false);
});

test("removed: its device is signed out of the person's Tailscale, and the next one has another name and key", async () => {
  const s = await setup();
  await open(s);
  const before = { device: s.app.duet.status().device, key: s.app.duet.key() };
  expect(existsSync(join(s.dir, "tailscaled.state"))).toBe(true);
  // Also when it's off by then: it's opened just for that.
  await s.call("PUT", "/api/duet", { on: false });
  const gone = await s.call("DELETE", "/api/duet");
  expect(gone.body).toMatchObject({ on: false, step: "off" });
  expect(s.door.heard).toEqual(["closed", "sign out", "closed"]);
  expect(existsSync(join(s.dir, "tailscaled.state"))).toBe(false);
  expect(existsSync(join(s.dir, "certs"))).toBe(false);
  await s.call("PUT", "/api/duet", { on: true });
  expect(s.app.duet.status().device).not.toBe(before.device);
  expect(s.app.duet.key()).not.toBe(before.key);
});

test("a program that dies is started again, and one that can't be had says why", async () => {
  const s = await setup();
  await open(s);
  s.door.dies();
  await until("the trouble", () => s.step() === "trouble");
  expect(s.app.duet.status().problem).toMatch(/^It stopped by itself/);
  // What waits for Duet goes on waiting: this passes by itself.
  await s.duet.ask("ping");
  expect(s.app.duet.unreachable()).toBeNull();
  await until("it to be back", () => s.step() !== "trouble", 6000);
}, 10_000);
