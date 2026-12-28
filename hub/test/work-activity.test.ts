import { expect, spyOn, test } from "bun:test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testHome } from "./test-home";
import { ApplePush, type AppleRequest } from "../src/applePush";

process.env.CROSSTALK_HOME = testHome;
const { App } = await import("../src/app");
const { startServer } = await import("../src/server");

test("a Live Activity follows the chats opened on that phone, and Apple is told no name", async () => {
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: testHome, maxHopsDefault: 5 } });
  const server = startServer(app);
  const at = "http://127.0.0.1:" + server.port + "/api/push/apple/activity";
  const file = join(testHome, "apple-push.json");
  const requests: AppleRequest[] = [];
  let status = 200;
  const load = ApplePush.load;
  const stub = spyOn(ApplePush, "load").mockImplementation((path) => load(path, async (r) => {
    requests.push(r);
    return new Response(null, { status });
  }));
  app.push.work.settleMs = 5;
  // As start() has it, without the rest of what starts.
  const hub = app as unknown as { notify(e: unknown): void };
  app.bus.on((e) => hub.notify(e));
  const token = randomBytes(80).toString("hex");
  const settled = async () => { await Bun.sleep(60); return requests.splice(0).map((r) => ({ r, aps: JSON.parse(r.body).aps })); };
  try {
    const { token: bearer } = (await app.auth.pair((await app.auth.createPairingCode()).code, "Test phone", "iPhone"))!;
    const call = (method: string, body?: object) => fetch(at, { method, headers: { authorization: "Bearer " + bearer, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const garden = app.chats.create({ provider: "claude", name: "Garden planner" }), lake = app.chats.create({ provider: "codex", name: "Weekend by the lake" });
    const member = (room: string) => app.chats.member(room)!;
    const work = (room: string, status: string) => app.bus.emit({ t: "member", member: app.store.updateMember(member(room).id, { status } as never)! });
    await app.push.init();
    expect((await call("PUT", { token, rooms: [garden.id] })).status).toBe(409);
    writeFileSync(file, JSON.stringify({ keyId: "A".repeat(10), teamId: "B".repeat(10), topic: "app.sample", environment: "production",
      privateKey: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }) }), { mode: 0o600, flag: "wx" });
    expect((await call("PUT", { token, rooms: ["no-such-chat"] })).status).toBe(400);
    expect((await call("PUT", { token: "bad", rooms: [garden.id] })).status).toBe(400);
    expect(requests).toHaveLength(0);

    // The chat it started for works; then another one that was opened on the phone does too.
    work(garden.id, "working");
    expect((await call("PUT", { token, rooms: [garden.id] })).status).toBe(200);
    const [first] = await settled();
    expect(first.r.path).toBe("/3/device/" + token);
    expect(first.r.headers["apns-topic"]).toBe("app.sample.push-type.liveactivity");
    expect(first.r.headers["apns-push-type"]).toBe("liveactivity");
    expect(first.aps).toMatchObject({ event: "update", "content-state": { room: garden.id, agent: "claude", waiting: false, more: 0 } });
    expect(first.r.body).not.toContain("Garden");
    // Not opened there: no news.
    work(lake.id, "working");
    expect(await settled()).toHaveLength(0);
    await call("PUT", { token, rooms: [garden.id, lake.id] });
    expect((await settled())[0].aps["content-state"]).toMatchObject({ more: 1, waiting: false });

    // One that waits for an answer comes first, at once.
    work(lake.id, "approval");
    const [asks] = await settled();
    expect(asks.aps["content-state"]).toMatchObject({ room: lake.id, agent: "codex", waiting: true, more: 1 });
    expect(asks.r.headers["apns-priority"]).toBe("10");
    // Said once: the same state is no news.
    work(lake.id, "approval");
    expect(await settled()).toHaveLength(0);

    // The last of them is done: it ends, and nothing more is sent.
    work(lake.id, "idle");
    expect((await settled())[0].aps["content-state"]).toMatchObject({ room: garden.id, waiting: false, more: 0 });
    work(garden.id, "idle");
    expect((await settled()).map((x) => x.aps.event)).toEqual(["end"]);
    work(garden.id, "working");
    expect(await settled()).toHaveLength(0);

    // Swiped away on the phone: Apple says so, and it's forgotten.
    await call("PUT", { token, rooms: [garden.id] });
    status = 410;
    expect(await settled()).toHaveLength(1);
    status = 200;
    work(garden.id, "approval");
    expect(await settled()).toHaveLength(0);
    // Signed out: nothing is sent for that phone either.
    await call("PUT", { token, rooms: [garden.id] });
    app.push.removeDevice(app.store.listDevices()[0].id);
    expect(await settled()).toHaveLength(0);
  } finally {
    stub.mockRestore();
    try { unlinkSync(file); } catch { /* It was never written. */ }
    server.stop(true);
    await app.shutdown();
  }
});
