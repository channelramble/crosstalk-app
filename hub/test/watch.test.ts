import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createECDH, hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { endStarted } from "./standins";
import { testHome } from "./test-home";
import { answerTo, askedBy, envelope, publicKey, seal, sealKeys, unseal, type Answer, type SealKeys } from "../src/watchSeal";

process.env.CROSSTALK_HOME = testHome;
const { App } = await import("../src/app");
const { startServer } = await import("../src/server");

/** The watch's half, as the app does it (native/apple/Watch/Seal.swift). */
class Watch {
  readonly pair = createECDH("prime256v1");
  id = "";
  private keys!: SealKeys;
  constructor() {
    this.pair.generateKeys();
  }
  get key() {
    return this.pair.getPublicKey().toString("base64url");
  }
  meet(id: string, hub: string) {
    this.id = id;
    const theirs = Buffer.from(hub, "base64url");
    const salt = Buffer.concat([this.pair.getPublicKey(), theirs]);
    const key = (use: string) => Buffer.from(hkdfSync("sha256", this.pair.computeSecret(theirs), salt, `crosstalk watch 1 ${use}`, 32));
    this.keys = { ask: key("ask"), answer: key("answer") };
  }
  ask(what: object, at = Date.now(), id = this.id) {
    return { v: 1 as const, id, at, ...seal(this.keys.ask, what, askedBy({ id, at })) };
  }
  read(e: ReturnType<Watch["ask"]>, a: Answer) {
    return unseal(this.keys.answer, a, answerTo(e)) as Record<string, any>;
  }
}

const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: testHome, maxHopsDefault: 5 } });
// What a watch says goes to stand-ins, never to the agents of whoever runs this.
app.providers.which = (p) => (p === "claude" || p === "codex" ? join(import.meta.dir, "fixtures", p === "claude" ? "fake-claude" : "fake-codex-app") : null);
let server: ReturnType<typeof startServer>;
let bearer = "";
let phoneId = "";
const watch = new Watch();
const call = (method: string, path: string, body?: object, token = bearer) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
/** Asked through the phone. */
async function ask(what: object, w = watch) {
  const e = w.ask(what);
  const r = await call("POST", "/api/watch", e);
  expect(r.status).toBe(200);
  return w.read(e, (await r.json()) as Answer);
}

beforeAll(async () => {
  server = startServer(app);
  const { token, device } = (await app.auth.pair((await app.auth.createPairingCode()).code, "My phone", "iOS app"))!;
  bearer = token;
  phoneId = device.id;
  const added = (await (await call("POST", "/api/watches", { name: "My watch", key: watch.key })).json()) as { id: string; key: string; door: null };
  expect(added.door).toBeNull();
  watch.meet(added.id, added.key);
});
afterEach(() => endStarted());
afterAll(() => {
  server.stop(true);
  app.watchDoor.stop();
});

describe("sealed requests", () => {
  test("the fixture opens on both sides, and only for what it was sealed for", () => {
    const f = JSON.parse(readFileSync(join(import.meta.dir, "../../native/protocol/fixtures/seal.json"), "utf8"));
    const keys = sealKeys(Buffer.from(f.hub.private, "base64url"), f.watch.public);
    expect(publicKey(f.watch.public)).toBe(f.watch.public);
    expect(envelope(f.ask)).toEqual(f.ask);
    expect(unseal(keys.ask, f.ask, askedBy(f.ask))).toEqual(f.asked);
    expect(unseal(keys.answer, f.answer, answerTo(f.ask))).toEqual(f.answered);
    expect(unseal(keys.ask, seal(keys.ask, f.asked, askedBy(f.ask)), askedBy(f.ask))).toEqual(f.asked);
    for (const other of [{ ...f.ask, id: f.ask.id + "x" }, { ...f.ask, at: f.ask.at + 1 }, { ...f.ask, box: "A" + f.ask.box.slice(1) }]) expect(unseal(keys.ask, other, askedBy(other))).toBeNull();
    expect(unseal(keys.answer, f.ask, askedBy(f.ask))).toBeNull();
    expect(unseal(keys.answer, f.answer, answerTo({ ...f.ask, iv: f.answer.iv }))).toBeNull();
  });

  test("a key that isn't one, and envelopes that aren't", () => {
    const good = watch.ask({ do: "chats" });
    expect(publicKey("BAAAA")).toBeNull();
    expect(publicKey(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString("base64url"))).toBeNull();
    for (const bad of [null, 3, [], {}, { ...good, v: 2 }, { ...good, at: "now" }, { ...good, id: "../x" }, { ...good, iv: "short" }, { ...good, box: "" }]) expect(envelope(bad)).toBeNull();
  });

  test("one of nobody's, one that was taken already and one from long ago", async () => {
    const stranger = new Watch();
    stranger.meet(watch.id, (JSON.parse(readFileSync(join(testHome, "watch-key.json"), "utf8")), app.watches as unknown as { publicHalf(): string }).publicHalf());
    expect((await call("POST", "/api/watch", stranger.ask({ do: "chats" }))).status).toBe(404);
    expect((await call("POST", "/api/watch", watch.ask({ do: "chats" }, Date.now(), "d_nobodyatall")))).toMatchObject({ status: 404 });
    const once = watch.ask({ do: "chats" });
    expect((await call("POST", "/api/watch", once)).status).toBe(200);
    expect((await call("POST", "/api/watch", once)).status).toBe(404);
    const old = watch.ask({ do: "chats" }, Date.now() - 6 * 60_000);
    const said = watch.read(old, (await (await call("POST", "/api/watch", old)).json()) as Answer);
    expect(said.code).toBe("clock");
    expect(Math.abs(said.now - Date.now())).toBeLessThan(5000);
    expect(said.chats).toBeUndefined();
  });

  test("a watch has no sign-in for the rest of the hub", async () => {
    expect(app.store.getDevice(watch.id)?.platform).toBe("Apple Watch");
    for (const token of [`watch:${watch.id}`, watch.id, watch.key]) expect((await call("GET", "/api/state", undefined, token)).status).toBe(401);
  });
});

describe("what a watch can ask", () => {
  test("its chats, as the list has them, and one chat's last words", async () => {
    const garden = app.chats.create({ provider: "claude", name: "Garden planner" });
    const group = app.chats.createGroup({ name: "Two minds", members: [{ provider: "claude" }, { provider: "codex" }] });
    const m = app.chats.member(garden.id)!;
    app.store.updateMember(m.id, { status: "approval" });
    const a = app.engine as unknown as { insertMessage(x: object): { id: string } };
    a.insertMessage({ roomId: garden.id, authorKind: "human", memberId: null, authorName: "My phone", text: "Plant the beds\n\nAttachments (open these local files only if needed):\n- [plan.pdf](/api/rooms/r/uploads/1.pdf) — local path: /home/me/plan.pdf", mentions: [], turnId: null, status: "done" });
    a.insertMessage({ roomId: garden.id, authorKind: "agent", memberId: m.id, authorName: "claude", text: "Done. " + "word ".repeat(2000), mentions: [], turnId: null, status: "done" });
    const { chats, name, start, usage, rev } = await ask({ do: "chats" });
    expect(name).toBe(app.machineName());
    expect(Array.isArray(start) && Array.isArray(usage) && typeof rev === "string").toBe(true);
    expect(chats.find((c: any) => c.id === garden.id)).toMatchObject({ title: "Garden planner", agents: ["claude"], state: "needs", asks: 1 });
    expect(chats.find((c: any) => c.id === group.id)).toMatchObject({ agents: ["claude", "codex"], who: "@claude, @codex" });
    expect(JSON.stringify(chats)).not.toContain(testHome);
    const chat = await ask({ do: "chat", id: garden.id });
    expect(chat.chat).toMatchObject({ title: "Garden planner", status: "approval" });
    expect(chat.messages.map((x: any) => x.from)).toEqual(["you", "agent"]);
    expect(chat.messages[0].text).toBe("Plant the beds\n\nAttachments:\n- plan.pdf");
    expect(chat.messages[1]).toMatchObject({ agent: "claude", cut: true });
    expect(chat.messages[1].text.startsWith("Done. word")).toBe(true);
    expect((await ask({ do: "chat", id: "r_gone" })).code).toBe("gone");
    expect((await ask({ do: "settings" })).code).toBe("unknown");
  });

  test("something said twice is said once, and a new chat asked for twice is one chat", async () => {
    const lake = app.chats.create({ provider: "codex", name: "Weekend by the lake" });
    const first = await ask({ do: "say", id: lake.id, text: " Pack the tent ", as: "abcdefgh1" });
    expect(await ask({ do: "say", id: lake.id, text: "Pack the tent", as: "abcdefgh1" })).toMatchObject({ said: first.said });
    const said = app.store.listMessages(lake.id, { limit: 10 }).filter((x) => x.authorKind === "human");
    expect(said).toMatchObject([{ text: "Pack the tent", authorName: "My watch" }]);
    expect((await ask({ do: "say", id: lake.id, text: "  " })).error).toBeString();
    const made = await ask({ do: "new", agent: "codex", text: "What should I cook tonight?", as: "abcdefgh2" });
    expect(await ask({ do: "new", agent: "codex", text: "What should I cook tonight?", as: "abcdefgh2" })).toMatchObject({ id: made.id });
    expect(app.store.getRoom(made.id)?.name).toBe("What should I cook tonight?");
    expect((await ask({ do: "new", agent: "somebody", text: "Hi", as: "abcdefgh3" })).error).toBeString();
    await ask({ do: "stop", id: made.id });
    await ask({ do: "stop", id: lake.id });
  });

  test("an answer to a request, unless it can't be read on a watch", async () => {
    const room = app.chats.create({ provider: "claude", name: "Bakery site" });
    const member = app.chats.member(room.id)!;
    const add = (id: string, detail: string, more: object = {}) =>
      app.store.insertApproval({ id, roomId: room.id, memberId: member.id, turnId: null, kind: "command", title: "npm test", detail, status: "pending", decision: null, decidedBy: null, createdAt: Date.now(), decidedAt: null, ...more } as never);
    add("ap_short", `Runs the tests\nin ${room.cwd}`, { always: "Always allow `npm test` commands" });
    add("ap_long", "x".repeat(7000));
    add("ap_odd", "rm -rf ./cache\u202e txt.");
    const { requests } = await ask({ do: "chat", id: room.id });
    expect(requests.map((r: any) => [r.id, !!r.elsewhere])).toEqual([["ap_short", false], ["ap_long", true], ["ap_odd", true]]);
    expect(requests[0]).toMatchObject({ who: "Claude Code", title: "npm test", always: "Always allow `npm test` commands" });
    expect(requests[0].detail).toBe("Runs the tests\nin bakery-site");
    expect(await ask({ do: "decide", id: "ap_long", decision: "approve" })).toMatchObject({ code: "elsewhere" });
    expect(await ask({ do: "decide", id: "ap_long", decision: "deny" })).toMatchObject({ status: "denied" });
    expect(await ask({ do: "decide", id: "ap_short", decision: "approve" })).toMatchObject({ status: "approved" });
    expect(await ask({ do: "decide", id: "ap_short", decision: "deny" })).toMatchObject({ status: "approved", before: true });
    expect(app.store.getApproval("ap_short")).toMatchObject({ status: "approved", decidedBy: "My watch" });
  });

  test("it hears of a change while it waits, once", async () => {
    const room = app.chats.create({ provider: "claude", name: "Lamp" });
    const { rev } = await ask({ do: "chat", id: room.id });
    const started = Date.now();
    const next = ask({ do: "chat", id: room.id, rev, wait: 5 });
    await Bun.sleep(80);
    app.updateRoom(room.id, { name: "Lamp shop" });
    expect((await next).chat.title).toBe("Lamp shop");
    expect(Date.now() - started).toBeLessThan(2500);
    const quiet = await ask({ do: "chat", id: room.id, rev: (await ask({ do: "chat", id: room.id })).rev, wait: 1 });
    expect(quiet.same).toBe(true);
    // A newer wait for the same thing ends the one before it.
    const now = (await ask({ do: "chat", id: room.id })).rev;
    const older = ask({ do: "chat", id: room.id, rev: now, wait: 20 });
    await Bun.sleep(50);
    const newer = ask({ do: "chat", id: room.id, rev: now, wait: 1 });
    expect((await older).same).toBe(true);
    await newer;
  });
});

test("a watch goes with its phone, and one of a linked machine's can't be added", async () => {
  const { token, device } = (await app.auth.pair((await app.auth.createPairingCode()).code, "Old phone", "iOS app"))!;
  const other = new Watch();
  const added = (await (await call("POST", "/api/watches", { name: "Old watch", key: other.key }, token)).json()) as { id: string; key: string };
  other.meet(added.id, added.key);
  expect((await ask({ do: "chats" }, other)).name).toBeString();
  // The same watch again is the same device.
  expect(await (await call("POST", "/api/watches", { name: "Old watch", key: other.key }, token)).json()).toMatchObject({ id: added.id });
  expect(app.watches.list().map((w) => [w.name, w.phone])).toEqual([["My watch", "My phone"], ["Old watch", "Old phone"]]);
  app.auth.revoke(device.id);
  expect(app.store.getDevice(added.id)).toBeNull();
  expect((await call("POST", "/api/watch", other.ask({ do: "chats" }))).status).toBe(404);
  // With the phone signed in again it comes back by itself. Signed out in Settings, it takes a "Sign in" on the watch.
  const back = (await app.auth.pair((await app.auth.createPairingCode()).code, "Old phone", "iOS app"))!;
  const join = (more = {}) => call("POST", "/api/watches", { name: "Old watch", key: other.key, ...more }, back.token);
  const second = (await (await join()).json()) as { id: string };
  expect((await call("DELETE", `/api/devices/${second.id}`)).status).toBe(200);
  expect(await (await join()).json()).toMatchObject({ code: "signed_out" });
  const third = (await (await join({ again: true })).json()) as { id: string };
  expect(app.store.getDevice(third.id)?.name).toBe("Old watch");
  expect(await (await join()).json()).toMatchObject({ id: third.id });
  app.auth.revoke(back.device.id);
  // Its own goodbye.
  const mine = new Watch();
  const again = (await (await call("POST", "/api/watches", { name: "", key: mine.key })).json()) as { id: string; key: string };
  mine.meet(again.id, again.key);
  expect(app.store.getDevice(again.id)?.name).toBe("Apple Watch");
  expect((await ask({ do: "bye" }, mine)).error).toBeUndefined();
  await Bun.sleep(20);
  expect(app.store.getDevice(again.id)).toBeNull();
  const machine = (await app.auth.pair((await app.auth.createPairingCode(undefined, { kind: "hub" })).code, "Studio", "x"))!;
  expect((await call("POST", "/api/watches", { name: "w", key: mine.key }, machine.token)).status).toBe(403);
  expect(phoneId).toBeString();
});

/** The macOS app's local API, as far as the entrance uses it. */
function standIn(over: { funnel?: boolean; serve?: object } = {}) {
  const dir = join(testHome, `tailscale-${Math.random().toString(36).slice(2)}`);
  let config = JSON.stringify(over.serve ?? { TCP: { 443: { HTTPS: true } }, Web: { "mini.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:7420" } } } } });
  let tag = 1;
  let conflicts = 0;
  const api = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      if (req.headers.get("authorization") !== `Basic ${btoa(":proof")}`) return new Response("auth required", { status: 401, headers: { "Tailscale-Version": "1.106.7" } });
      const { pathname } = new URL(req.url);
      if (pathname === "/localapi/v0/status")
        return Response.json({ BackendState: "Running", Self: { DNSName: "mini.example.ts.net.", CapMap: over.funnel === false ? {} : { funnel: null, "https://tailscale.com/cap/funnel-ports?ports=443,8443,10000": null } } });
      if (pathname === "/localapi/v0/query-feature") return Response.json({ Complete: false, URL: "https://login.tailscale.com/f/funnel?node=abc" });
      if (pathname !== "/localapi/v0/serve-config") return new Response(null, { status: 404 });
      if (req.method === "GET") return new Response(config, { headers: { etag: String(tag) } });
      if (conflicts-- > 0 || req.headers.get("if-match") !== String(tag)) {
        tag++;
        return new Response(null, { status: 412 });
      }
      config = await req.text();
      tag++;
      return new Response(null, { status: 200 });
    },
  });
  return {
    api,
    dir,
    config: () => JSON.parse(config),
    conflict: () => { conflicts = 1; },
    async files() {
      await Bun.write(join(dir, "ipnport"), String(api.port));
      await Bun.write(join(dir, `sameuserproof-${api.port}`), "proof");
    },
  };
}

describe("the entrance", () => {
  const { WatchDoor } = require("../src/watchDoor") as typeof import("../src/watchDoor");

  test("switched on, one address leads to it and to nothing else; off, everything is as it was", async () => {
    const ts = standIn();
    await ts.files();
    const before = ts.config();
    const door = new WatchDoor(app, { bin: () => null, appDir: ts.dir });
    try {
      expect(door.status()).toEqual({ on: false, url: null, problem: null });
      // Something else changed there at the same moment: tried again from what it is then.
      ts.conflict();
      const on = await door.turn(true);
      expect(on).toMatchObject({ on: true, url: "https://mini.example.ts.net:8443/watch", problem: null });
      const { TCP, Web, AllowFunnel } = ts.config();
      expect(AllowFunnel).toEqual({ "mini.example.ts.net:8443": true });
      expect(TCP).toEqual({ 443: { HTTPS: true }, 8443: { HTTPS: true } });
      expect(Web["mini.example.ts.net:443"]).toEqual(before.Web["mini.example.ts.net:443"]);
      const local = Web["mini.example.ts.net:8443"].Handlers["/watch"].Proxy as string;
      expect(local).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/watch$/);
      // The watch learns the address with any answer.
      expect((await ask({ do: "chats" })).door).toBe(on.url);

      const e = watch.ask({ do: "chats" });
      const r = await fetch(local, { method: "POST", body: JSON.stringify(e) });
      expect(r.status).toBe(200);
      expect(watch.read(e, (await r.json()) as Answer).chats).toBeArray();
      expect(app.watches.list().find((w) => w.id === watch.id)?.doorAt).toBeNumber();

      // Everyone else, whatever they ask, is told the same nothing.
      const origin = new URL(local).origin;
      const others: [string, RequestInit?][] = [
        ["/watch"], ["/"], ["/api/health"], ["/api/state", { headers: { authorization: `Bearer ${bearer}` } }], ["/watch/../api/health"], ["/watch/x", { method: "POST", body: JSON.stringify(watch.ask({ do: "chats" })) }],
        ["/watch", { method: "POST", body: "{}" }], ["/watch", { method: "POST", body: "nonsense" }], ["/watch", { method: "POST", body: JSON.stringify(e) }],
        ["/watch", { method: "POST", body: JSON.stringify({ ...watch.ask({ do: "chats" }), at: Date.now() - 1 }) }], ["/watch", { method: "OPTIONS" }],
      ];
      for (const [path, init] of others) {
        const res = await fetch(origin + path, init);
        expect([path, res.status, await res.text()]).toEqual([path, 404, ""]);
        expect([...res.headers.keys()].filter((k) => !["content-length", "date"].includes(k))).toEqual([]);
      }
      expect((await fetch(local, { method: "POST", body: "x".repeat(200_000) })).status).toBeOneOf([404, 413]);

      expect(await door.turn(false)).toEqual({ on: false, url: null, problem: null });
      expect(ts.config()).toEqual(before);
      expect(fetch(local, { method: "POST" })).rejects.toThrow();
      expect((await ask({ do: "chats" })).door).toBeNull();
    } finally {
      door.stop();
      ts.api.stop(true);
    }
  });

  test("open again with the hub, and it says when Tailscale no longer leads there", async () => {
    const ts = standIn();
    await ts.files();
    const deps = { bin: () => null, appDir: ts.dir };
    const door = new WatchDoor(app, deps);
    try {
      await door.turn(true);
      const local = Object.values(ts.config().Web as Record<string, any>).map((w) => w.Handlers["/watch"]?.Proxy).find(Boolean) as string;
      door.stop();
      const next = new WatchDoor(app, deps);
      next.start();
      const e = watch.ask({ do: "chats" });
      expect((await fetch(local, { method: "POST", body: JSON.stringify(e) })).status).toBe(200);
      await Bun.sleep(50);
      expect(next.status()).toMatchObject({ on: true, problem: null });
      next.stop();
      ts.api.stop(true);
      const other = standIn();
      await other.files();
      const after = new WatchDoor(app, { bin: () => null, appDir: other.dir });
      after.start();
      await Bun.sleep(80);
      expect(after.status().problem).toContain("no longer leads");
      await after.turn(false);
      other.api.stop(true);
    } finally {
      door.stop();
      ts.api.stop(true);
    }
  });

  test("when Tailscale can't: no Funnel for this tailnet, both ports taken, none installed", async () => {
    const cases: [Parameters<typeof standIn>[0], object][] = [
      [{ funnel: false }, { on: false, link: "https://login.tailscale.com/f/funnel?node=abc" }],
      [{ serve: { TCP: { 8443: { HTTPS: true }, 10000: { HTTPS: true } } } }, { on: false, problem: expect.stringContaining("8443 and 10000") }],
      [{ serve: { TCP: { 8443: { HTTPS: true } } } }, { on: true, url: "https://mini.example.ts.net:10000/watch" }],
    ];
    for (const [over, want] of cases) {
      const ts = standIn(over);
      await ts.files();
      const door = new WatchDoor(app, { bin: () => null, appDir: ts.dir });
      const before = ts.config();
      expect(await door.turn(true)).toMatchObject(want);
      await door.turn(false);
      expect(ts.config()).toEqual(before);
      ts.api.stop(true);
    }
    const none = new WatchDoor(app, { bin: () => null, appDir: join(testHome, "nothing-here") });
    expect(await none.turn(true)).toMatchObject({ on: false, problem: "Tailscale isn't on this machine." });
  });
});
