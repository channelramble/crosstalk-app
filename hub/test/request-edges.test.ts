// Requests with odd shapes: an address that can't be decoded, a JSON body that isn't an object, a list size that isn't
// one. Each gets a plain answer, never a crash page or a whole chat's history. Every hub here is a throwaway on 127.0.0.1.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "../src/app";
import { resetFailureLimits, startServer } from "../src/server";

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), "ct-edges-"));
  const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  const server = startServer(app);
  resetFailureLimits();
  const base = `http://127.0.0.1:${server.port}`;
  const { token } = (await app.auth.pair((await app.auth.createPairingCode()).code, "Phone", "Web"))!;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const done = async () => {
    server.stop(true);
    await app.engine.shutdown();
    app.store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, app, server, base, headers, done };
}

test("an address that can't be decoded is a plain 400, not the runtime's error page with the hub's code and folders", async () => {
  const h = await boot();
  try {
    for (const path of ["/%E0%A4%A", "/assets/%", "/%ZZ"]) {
      const r = await fetch(h.base + path);
      const text = await r.text();
      expect([path, r.status]).toEqual([path, 400]);
      expect(text).not.toContain("stack");
      expect(text).not.toContain(process.cwd());
    }
    // Anything else that ever got past the handler gets the runtime's plain 500, not its page with the hub's source.
    expect(h.server.development).toBe(false);
    // The same in an API address's part, for a signed-in device: its own mistake, said as one.
    const r = await fetch(h.base + "/api/rooms/%E0%A4%A/history", { headers: h.headers });
    expect(r.status).toBe(400);
  } finally {
    await h.done();
  }
});

test("a JSON body that isn't an object is refused with a 400 on every route, never a 500", async () => {
  const h = await boot();
  try {
    const room = h.app.createRoom({ name: "Edges", cwd: h.dir });
    const sends: [string, string][] = [
      ["POST", "/api/rooms"],
      ["PATCH", `/api/rooms/${room.id}`],
      ["POST", `/api/rooms/${room.id}/messages`],
      ["PUT", "/api/settings/hub"],
      ["PUT", "/api/settings/defaults"],
      ["PATCH", "/api/devices/d_none"],
      ["POST", "/api/approvals/a_none"],
    ];
    for (const [method, path] of sends) {
      for (const body of ["null", "5", '"text"', "[1,2]", "true"]) {
        const r = await fetch(h.base + path, { method, headers: h.headers, body });
        expect([method, path, body, r.status]).toEqual([method, path, body, 400]);
      }
    }
    // Fields of the wrong type are read as text, or refused with why.
    const named = await fetch(h.base + "/api/rooms", { method: "POST", headers: h.headers, body: JSON.stringify({ name: 5, cwd: join(h.dir, "five") }) });
    expect([named.status, ((await named.json()) as { name: string }).name]).toEqual([200, "5"]);
    for (const body of [{ cwd: 5 }, { cwd: ["/tmp"] }, { cloneUrl: 5, cwd: join(h.dir, "clone") }]) {
      const r = await fetch(h.base + "/api/rooms", { method: "POST", headers: h.headers, body: JSON.stringify(body) });
      expect([body, r.status]).toEqual([body, 400]);
    }
    // Nothing sent at all is still an empty object, as before.
    const r = await fetch(h.base + "/api/rooms/" + room.id + "/stop", { method: "POST", headers: h.headers });
    expect(r.status).toBe(200);
  } finally {
    await h.done();
  }
});

test("a chat's history never comes whole for a size that isn't one (a negative, zero or unreadable limit)", async () => {
  const h = await boot();
  try {
    const room = h.app.createRoom({ name: "Long", cwd: h.dir });
    for (let i = 0; i < 120; i++) h.app.engine.systemMessage(room.id, `line ${i}`);
    const sizes: Record<string, number> = {};
    for (const q of ["limit=-1", "limit=abc", "limit=0", "limit=1.5", "limit=100000", "limit=Infinity", ""]) {
      const r = await fetch(`${h.base}/api/rooms/${room.id}/history?${q}`, { headers: h.headers });
      expect([q, r.status]).toEqual([q, 200]);
      sizes[q] = ((await r.json()) as { messages: unknown[] }).messages.length;
    }
    // Nothing given, or nothing readable: the usual 80. A size is between 1 and 500, whole.
    expect(sizes).toEqual({ "limit=-1": 1, "limit=abc": 80, "limit=0": 80, "limit=1.5": 1, "limit=100000": 120, "limit=Infinity": 120, "": 80 });
    // The store itself, for every other caller (another machine's reading of a chat passes its own number on).
    expect(h.app.store.listMessages(room.id, { limit: -1 }).length).toBe(1);
    expect(h.app.store.listMessages(room.id, { limit: Number.NaN }).length).toBe(100);
    expect(h.app.store.listMessages(room.id, { beforeSeq: 1e9, limit: -5 }).length).toBe(1);
  } finally {
    await h.done();
  }
});
