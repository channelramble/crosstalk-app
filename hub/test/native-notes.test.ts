import { afterEach, expect, spyOn, test } from "bun:test";
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { endStarted } from "./standins";
import { testHome } from "./test-home";
import { subscriptionKeys, pushPayload } from "../src/pushPayload";

process.env.CROSSTALK_HOME = testHome;
const { App } = await import("../src/app");
const { startServer } = await import("../src/server");

afterEach(async () => { await endStarted(); });

const note = { title: "Garden", body: "Run tests?", url: "./#/room/flowers", tag: "approval1", room: "flowers",
  approval: { id: "approval1", kind: "command", canAlways: false } };
/** As a device of this machine gets it: the chat is this machine's own. */
const got = { ...note, url: note.url + "/home" };

test("a personal notes socket receives only notifications, takes precedence over Web Push and withdraws an answered request", async () => {
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: testHome, maxHopsDefault: 5 } });
  await app.push.init();
  const server = startServer(app);
  const origin = "http://127.0.0.1:" + server.port;
  const path = origin + "/api/notes/stream";
  let deliveries = 0;
  const mock = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch() { deliveries++; return new Response(null, { status: 201 }); } });
  try {
    const { device, token } = (await app.auth.pair((await app.auth.createPairingCode()).code, "Test phone", "iPhone"))!;
    const endpoint = "http://127.0.0.1:" + mock.port + "/push";
    app.store.db.query("INSERT INTO push_subs (endpoint, device_id, created_at) VALUES (?,?,?)").run(endpoint, device.id, Date.now());
    expect((await fetch(path)).status).toBe(401);
    expect((await fetch(path + "?token=unused")).status).toBe(400);
    expect((await fetch(path, { headers: { authorization: "Bearer " + token, origin: "https://unknown.invalid" } })).status).toBe(403);
    const ws = new WebSocket(path.replace("http:", "ws:"), ["crosstalk", "bearer." + token]);
    const seen: unknown[] = [];
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      seen.push(message);
      if (message.t === "note") ws.send(JSON.stringify({ t: "got", tag: message.note.tag }));
    };
    async function waitFor(count: number) {
      for (let i = 0; seen.length < count && i < 100; i++) await Bun.sleep(10);
      expect(seen.length).toBe(count);
    }
    await waitFor(1);
    expect(ws.protocol).toBe("crosstalk");
    ws.send(JSON.stringify({ t: "presence", visible: true }));
    ws.send(JSON.stringify({ t: "ping" }));
    await waitFor(2);
    expect(app.push.anyVisible()).toBe(false);
    expect(await app.push.send(note, { skipVisible: true })).toEqual({ sent: 1, failed: 0 });
    app.push.drop(note.tag);
    await waitFor(4);
    expect(seen).toEqual([{ t: "ready" }, { t: "pong" }, { t: "note", note: got }, { t: "withdraw", tag: note.tag }]);
    expect(deliveries).toBe(0);
    await new Promise<void>(resolve => { ws.onclose = () => resolve(); ws.close(); });
    // The server observes the closing handshake on its own event loop.
    for (let n = 0; n < 100 && server.pendingWebSockets; n++) await Bun.sleep(10);
    expect(server.pendingWebSockets).toBe(0);
    expect(await app.push.send(note)).toEqual({ sent: 1, failed: 0 });
    expect(deliveries).toBe(1);
    app.push.drop(note.tag);
    expect(app.push.latest(endpoint)?.approval).toBeUndefined();
  } finally {
    mock.stop(true);
    server.stop(true);
    await app.shutdown();
  }
});

test("a subscription with keys receives one authenticated RFC 8291 record; the nonce and sender key change for every send", async () => {
  const recipient = createECDH("prime256v1");
  const publicKey = recipient.generateKeys();
  const auth = randomBytes(16);
  const keys = { p256dh: publicKey.toString("base64url"), auth: auth.toString("base64url") };
  expect(subscriptionKeys(keys)).toEqual(keys);
  expect(subscriptionKeys({ ...keys, auth: "bad" })).toBeNull();
  expect(subscriptionKeys({ ...keys, p256dh: Buffer.alloc(65, 4).toString("base64url") })).toBeNull();
  const read = (bytes: Buffer) => {
    expect(bytes.readUInt32BE(16)).toBe(4096);
    expect(bytes[20]).toBe(65);
    const salt = bytes.subarray(0, 16);
    const sender = bytes.subarray(21, 86);
    const info = Buffer.concat([Buffer.from("WebPush: info\0"), publicKey, sender]);
    const secret = hkdfSync("sha256", recipient.computeSecret(sender), auth, info, 32);
    const key = hkdfSync("sha256", secret, salt, "Content-Encoding: aes128gcm\0", 16);
    const nonce = hkdfSync("sha256", secret, salt, "Content-Encoding: nonce\0", 12);
    const decipher = createDecipheriv("aes-128-gcm", Buffer.from(key), Buffer.from(nonce));
    decipher.setAuthTag(bytes.subarray(-16));
    const text = Buffer.concat([decipher.update(bytes.subarray(86, -16)), decipher.final()]);
    expect(text.at(-1)).toBe(2);
    return JSON.parse(text.subarray(0, -1).toString());
  };
  const first = pushPayload(note, keys);
  expect(first.includes(note.body)).toBe(false);
  expect(read(first)).toEqual(note);
  const another = pushPayload(note, keys);
  expect(another.subarray(0, 16)).not.toEqual(first.subarray(0, 16));
  expect(another.subarray(21, 86)).not.toEqual(first.subarray(21, 86));
  const large = pushPayload({ ...note, body: "🌱".repeat(4000) }, keys);
  expect(large.length).toBeLessThanOrEqual(4096);
  expect(read(large).approval).toBeUndefined();
  expect(read(pushPayload({ ...note, request: true, body: "🌱".repeat(4000) }, keys))).toEqual({ title: "Crosstalk", body: "Open the chat to see the full message.", url: note.url, tag: note.tag, request: true });

  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: testHome, maxHopsDefault: 5 } });
  await app.push.init();
  const server = startServer(app);
  const bodies: Buffer[] = [];
  const topics: (string | null)[] = [];
  const mock = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    if (req.headers.get("content-encoding") !== "aes128gcm") return new Response(null, { status: 400 });
    topics.push(req.headers.get("topic"));
    bodies.push(Buffer.from(await req.arrayBuffer()));
    return new Response(null, { status: 201 });
  } });
  try {
    const { token } = (await app.auth.pair((await app.auth.createPairingCode()).code, "Test device", "Android"))!;
    const placeholder = "https://push.example.invalid/demo";
    const subscribe = (input: unknown) => fetch("http://127.0.0.1:" + server.port + "/api/push/subscribe", {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ endpoint: placeholder, keys: input }),
    });
    expect((await subscribe({ ...keys, auth: "bad" })).status).toBe(400);
    expect((await subscribe(keys)).status).toBe(200);
    // Production accepts only https endpoints. Direct the test to an in-process receiver.
    const endpoint = "http://127.0.0.1:" + mock.port + "/encrypted";
    app.store.db.query("UPDATE push_subs SET endpoint = ? WHERE endpoint = ?").run(endpoint, placeholder);
    expect(await app.push.send(note)).toEqual({ sent: 1, failed: 0 });
    expect(bodies.length).toBe(1);
    expect(read(bodies[0])).toEqual(got);
    expect(app.push.take(endpoint)).toEqual({ notes: [], latest: null });
    expect(app.push.takeLatest(endpoint)).toBeNull();
    app.push.drop(note.tag);
    for (let i = 0; bodies.length < 2 && i < 100; i++) await Bun.sleep(10);
    expect(bodies.length).toBe(2);
    expect(topics[0]).toBeTruthy();
    expect(topics[1]).toBe(topics[0]);
    expect(read(bodies[1])).toEqual({ t: "withdraw", tag: note.tag });
    expect(app.push.take(endpoint)).toEqual({ notes: [], latest: null });
  } finally {
    mock.stop(true);
    server.stop(true);
    await app.shutdown();
  }
});

test("only plain approvals have actionable buttons; a choice opens the chat", async () => {
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: testHome, maxHopsDefault: 5 } });
  await app.start();
  try {
    const room = app.chats.create({ provider: "codex", name: "Garden" });
    const member = app.chats.member(room.id)!;
    const sent: import("../src/push").PushNote[] = [];
    app.push.send = async note => { sent.push(note); return { sent: 1, failed: 0 }; };
    const approval: import("@crosstalk/shared").Approval = {
      id: "ap_test", roomId: room.id, memberId: member.id, turnId: null, kind: "command", title: "Run tests",
      detail: "", status: "pending", decision: null, decidedBy: null, createdAt: Date.now(), decidedAt: null,
    };
    app.bus.emit({ t: "approval", approval });
    expect(sent[0]).toMatchObject({ room: room.id, request: true, approval: { id: "ap_test", kind: "command", canAlways: false } });
    app.bus.emit({ t: "approval", approval: { ...approval, id: "question", kind: "question",
      questions: [{ id: "q", header: "Date", question: "Which date?", options: [], multiSelect: false, allowOther: true }] } });
    expect(sent[1]).toMatchObject({ room: room.id, question: true });
    expect(sent[1]).not.toHaveProperty("approval");
    // What can't be read in full in a notification is still told apart as a request, and answered in its chat.
    app.bus.emit({ t: "approval", approval: { ...approval, id: "long", title: `echo ${"a".repeat(300)}`, detail: `echo ${"a".repeat(300)} && rm -rf old` } });
    expect(sent[2]).toMatchObject({ room: room.id, request: true, body: `Codex needs your OK: echo ${"a".repeat(300)}` });
    expect(sent[2]).not.toHaveProperty("approval");
    // The chat's own folder isn't news; another one is.
    app.bus.emit({ t: "approval", approval: { ...approval, id: "here", title: "npm test", detail: `in ${app.store.getRoom(room.id)!.cwd}\nnpm test` } });
    expect(sent[3]).toMatchObject({ body: "Codex needs your OK: npm test", approval: { id: "here" } });
    app.bus.emit({ t: "approval", approval: { ...approval, id: "there", title: "npm test", detail: "in /etc\nnpm test" } });
    expect(sent[4]).toMatchObject({ body: "Codex needs your OK: npm test\nin /etc", approval: { id: "there" } });
  } finally {
    await app.shutdown();
  }
});

test("a sleeping stream falls back per device, unless that exact note is confirmed, withdrawn or revoked", async () => {
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: testHome, maxHopsDefault: 5 } });
  await app.push.init();
  const deliveries: string[] = [];
  const mock = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
    deliveries.push(new URL(req.url).pathname);
    return new Response(null, { status: 201 });
  } });
  try {
    expect(app.push.confirmationMs).toBe(10_000);
    app.push.confirmationMs = 60;
    for (const id of ["phone", "laptop"]) {
      app.store.insertDevice({ id, name: id, platform: "Test", createdAt: Date.now(), lastSeenAt: Date.now() }, id + "-hash");
      app.store.db.query("INSERT INTO push_subs (endpoint, device_id, created_at) VALUES (?,?,?)")
        .run(`http://127.0.0.1:${mock.port}/${id}`, id, Date.now());
    }
    const old: unknown[] = [];
    app.push.watch("phone", e => { old.push(e); return true; });
    const close = app.push.watch("phone", () => true);
    app.push.watch("laptop", () => true);
    let settled = false;
    const pending = app.push.send(note).then(result => { settled = true; return result; });
    app.push.got("laptop", note.tag);
    app.push.got("phone", "some-other-tag");
    await Bun.sleep(10);
    expect(settled).toBe(false);
    expect(deliveries).toEqual([]);
    expect(await pending).toEqual({ sent: 2, failed: 0 });
    expect(deliveries).toEqual(["/phone"]);

    const reconnecting = app.push.send(note);
    close();
    const replay: unknown[] = [];
    app.push.watch("phone", e => { replay.push(e); return true; }, [note]);
    expect(replay).toEqual([{ t: "note", note: got }]);
    app.push.got("phone", note.tag);
    app.push.got("laptop", note.tag);
    expect(await reconnecting).toEqual({ sent: 2, failed: 0 });

    const answered = app.push.send(note);
    expect(old).toEqual([]);
    app.push.drop(note.tag);
    expect(old).toEqual([{ t: "withdraw", tag: note.tag }]);
    expect(await answered).toEqual({ sent: 0, failed: 0 });
    const revoked = app.push.send(note);
    app.push.removeDevice("phone");
    app.push.got("laptop", note.tag);
    expect(await revoked).toEqual({ sent: 1, failed: 0 });
    await Bun.sleep(80);
    expect(deliveries).toEqual(["/phone"]);
  } finally {
    mock.stop(true);
    await app.shutdown();
  }
});

test("reconnecting sees only still-pending approvals and grouped questions, after ready, on that socket alone", async () => {
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: testHome, maxHopsDefault: 5 } });
  await app.push.init();
  const server = startServer(app);
  try {
    const { device, token } = (await app.auth.pair((await app.auth.createPairingCode()).code, "Test phone", "iPhone"))!;
    const room = app.chats.create({ provider: "codex", name: "Garden" });
    const approval: import("@crosstalk/shared").Approval = {
      id: "ap_live", roomId: room.id, memberId: app.chats.member(room.id)!.id, turnId: null, kind: "command", title: "Run tests",
      detail: "", status: "pending", decision: null, decidedBy: null, createdAt: Date.now(), decidedAt: null,
    };
    app.store.insertApproval(approval);
    app.store.insertApproval({ ...approval, id: "ap_old", status: "expired" });
    for (const index of [1, 2]) app.store.insertApproval({ ...approval, id: "ask" + index,
      kind: "question", delivery: "async", createdAt: approval.createdAt + index, title: "Pick a date" });
    const old: unknown[] = [];
    app.push.watch(device.id, e => { old.push(e); return true; });
    async function connect() {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/notes/stream`, ["crosstalk", "bearer." + token]);
      const messages: import("../src/push").PushNote[] = [];
      let ready = false;
      let done = false;
      socket.onmessage = e => {
        const event = JSON.parse(e.data);
        if (event.t === "ready") {
          ready = true;
          socket.send(JSON.stringify({ t: "ping" }));
        } else if (event.t === "note" && ready) {
          messages.push(event.note);
          socket.send(JSON.stringify({ t: "got", tag: event.note.tag }));
        } else if (event.t === "pong") done = true;
      };
      for (let i = 0; !done && i < 100; i++) await Bun.sleep(10);
      expect(done).toBe(true);
      await new Promise<void>(resolve => { socket.onclose = () => resolve(); socket.close(); });
      return messages;
    }
    const messages = await connect();
    expect(messages.map(n => n.tag)).toEqual(["ap_live", "ask1"]);
    expect(messages[0]).toMatchObject({ room: room.id, approval: { id: approval.id, kind: "command", canAlways: false } });
    expect(messages[1].approval).toBeUndefined();
    expect(messages[1]).toMatchObject({question:true});
    app.store.updateApproval(approval.id, { status: "denied" });
    app.store.updateApproval("ask1", { status: "expired" });
    expect((await connect()).map(n => n.tag)).toEqual(["ask2"]);
    expect(old).toEqual([]);
  } finally {
    server.stop(true);
    await app.shutdown();
  }
});

test("push logs retain service and network reasons without endpoints, echoed credentials or injected lines", async () => {
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: testHome, maxHopsDefault: 5 } });
  await app.push.init();
  const lines: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...args) => { lines.push(args.join(" ")); });
  let request = 0;
  const mock = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
    if (!request++) return Response.json({ reason: "BadJwtToken", endpoint: req.url, auth: req.headers.get("authorization") }, { status: 403 });
    return new Response(`VAPID public key mismatch ${req.url} Authorization: Bearer never-log-me\nforged log`, { status: 403 });
  } });
  try {
    const endpoint = `http://127.0.0.1:${mock.port}/unlisted-endpoint`;
    app.store.insertDevice({ id: "test", name: "Test", platform: "Test", createdAt: Date.now(), lastSeenAt: Date.now() }, "test-hash");
    app.store.db.query("INSERT INTO push_subs (endpoint, device_id, created_at) VALUES (?,?,?)").run(endpoint, "test", Date.now());
    await app.push.send(note);
    await app.push.send(note);
    mock.stop(true);
    await app.push.send(note);
    const logs = lines.join(" ");
    expect(logs).toContain("403 BadJwtToken");
    expect(logs).toContain("VAPID public key mismatch");
    expect(logs).toMatch(/failed to connect: (?:[A-Z_]+|Unable to connect)/);
    expect(logs).not.toMatch(/127\.0|unlisted-endpoint|never-log-me|forged log|vapid t=/);
  } finally {
    spy.mockRestore();
    mock.stop(true);
    await app.shutdown();
  }
});
