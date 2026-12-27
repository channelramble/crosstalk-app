import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { verifiedApps } from "../src/appRelease";
import { SelfUpdate } from "../src/selfUpdate";

const sha = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
const name = "Crosstalk-macos.zip";
const manifest = { version: "1.0.1", minHub: "0.15.3", notes: "A new sidebar", files: {
  macos: { name, size: 17, sha256: sha("installer fixture") },
} };
const file = JSON.stringify(manifest);
const sums = sha(file) + "  apps.json\n" + sha("installer fixture") + "  " + name + "\n";

test("only unambiguous releases with the expected asset names and matching digests are offered", () => {
  const bytes = Buffer.from(file);
  expect(verifiedApps("v0.15.4", sums, bytes)?.files.macos?.name).toBe(name);
  for (const list of [sums + sums, sums.replace(name, name + ".old"), sums.substring(1), ""]) {
    expect(verifiedApps("v0.15.4", list, bytes)).toBeNull();
  }
  expect(verifiedApps("v0.15.4", sums, Buffer.from(file + " "))).toBeNull();
  expect(verifiedApps("next", sums, bytes)).toBeNull();
  const invalid = file.replace(name, "renamed.zip");
  expect(verifiedApps("v0.15.4", sums.replace(sha(file), sha(invalid)).replace(name, "renamed.zip"), Buffer.from(invalid))).toBeNull();
});

test("a current hub can discover a newer signed app and refuses a stale signature", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signature = sign(null, Buffer.from(sums), privateKey).toString("base64");
  let valid = true;
  let checks = 0;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
    switch (new URL(req.url).pathname) {
      case "/latest": checks++; return Response.json({ tag_name: "v0.15.4", assets: [{ name: "apps.json" }] });
      case "/apps.json": return new Response(file);
      case "/SHA256SUMS": return new Response(valid ? sums : sums + "\n");
      case "/SHA256SUMS.sig": return new Response(signature);
      default: return new Response(null, { status: 404 });
    }
  } });
  let now = Date.now();
  const updater = new SelfUpdate({ version: "0.15.4", path: "/tmp/fixture", compiled: false, platform: "darwin", arch: "arm64",
    latestUrl: server.url + "latest", fileUrl: (_, n) => server.url + n,
    keys: [publicKey.export({ format: "der",type:"spki" }).toString("base64")],
    run: async () => null, ready: () => null, changed() {}, staged: async () => {}, now: () => now });
  try {
    const results = await Promise.all([updater.apps(), updater.apps()]);
    expect(checks).toBe(1);
    for (const apps of results) expect(apps).toEqual({ tag: "v0.15.4", ...manifest });
    expect(updater.brief().available).toBeNull();
    now += 3600000;
    valid = false;
    expect(await updater.apps(true)).toBeNull();
  } finally { updater.stop(); await server.stop(true); }
});

test("only a signed-in personal device can request or refresh the native app list", async () => {
  const { App } = await import("../src/app");
  const { startServer } = await import("../src/server");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const work = mkdtempSync(join(tmpdir(), "app-list-"));
  const app = new App({ dbPath: ":memory:", config: {
    port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: work, maxHopsDefault: 6,
  } });
  const asked: boolean[] = [];
  const published = { ...manifest, tag: "v0.15.4" };
  app.selfUpdate.apps = async (refresh = false) => { asked.push(refresh); return published; };
  const http = startServer(app);
  const get = (token?: string, refresh = false) => fetch(
    `http://127.0.0.1:${http.port}/api/native${refresh ? "?refresh=1" : ""}`,
    { headers: token ? { authorization: "Bearer " + token } : {} });
  try {
    const device = await app.auth.pair((await app.auth.createPairingCode()).code, "Tablet", "Web");
    const linked = await app.auth.pair((await app.auth.createPairingCode(undefined, { hubId: "h_linked" })).code, "Peer", "Hub");
    expect((await get()).status).toBe(401);
    expect((await get(linked!.token, true)).status).toBe(403);
    expect(asked).toEqual([]);
    expect(await (await get(device!.token)).json()).toEqual(published);
    expect(await (await get(device!.token, true)).json()).toEqual(published);
    expect(asked).toEqual([false, true]);
    app.selfUpdate.apps = async () => null;
    expect((await get(device!.token)).status).toBe(503);
  } finally {
    http.stop(true);
    app.selfUpdate.stop();
    await app.engine.shutdown();
    app.screen.shutdown();
    app.store.close();
    rmSync(work, { recursive: true, force: true });
  }
});
