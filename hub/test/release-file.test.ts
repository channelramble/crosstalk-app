// One more program of a release, fetched when it's needed (releaseFile.ts), and which one that is for the way in for
// Claude Duet's connector (door.ts): from a made-up release on this machine, signed with a key of its own.
import { afterAll, afterEach, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME, HUB_VERSION } from "../src/config";
import { DOOR_VERSION, doorProgram } from "../src/door";
import { fetchReleaseProgram } from "../src/releaseFile";

const KEY = generateKeyPairSync("ed25519");
const OTHER = generateKeyPairSync("ed25519");
const publicHalf = (k: typeof KEY) => k.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const sha = (b: string) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const PROGRAM = `#!/bin/sh\necho here\n# ${"padding ".repeat(20_000)}\n`;
const NAMES = ["crosstalk-hub-linux-x64", ...["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"].map((t) => `crosstalk-door-${t}`)];

const how = { key: KEY, wrongSum: false, cut: false, names: NAMES };
const asked: string[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const [, tag, name] = new URL(req.url).pathname.split("/");
    asked.push(`${tag} ${name}`);
    const sums = how.names.map((n) => `${sha(how.wrongSum ? "else" : PROGRAM + n)}  ${n}`).join("\n") + "\n";
    if (name === "SHA256SUMS") return new Response(sums);
    if (name === "SHA256SUMS.sig") return new Response(sign(null, Buffer.from(sums), how.key.privateKey).toString("base64") + "\n");
    if (!how.names.includes(name)) return new Response("Not Found", { status: 404 });
    const body = PROGRAM + name;
    return new Response(how.cut ? body.slice(0, 1000) : body);
  },
});
const dir = mkdtempSync(join(tmpdir(), "ct-release-file-"));
const to = join(dir, "bin", "door-1");
const source = { fileUrl: (tag: string, name: string) => `http://127.0.0.1:${server.port}/${tag}/${name}`, keys: [publicHalf(KEY)] };
const fetchIt = (name = "crosstalk-door-linux-x64", signal = new AbortController().signal, said: number[] = []) => fetchReleaseProgram("v1.2.3", name, to, { signal, source, progress: (p) => said.push(p) });
const left = () => (existsSync(join(dir, "bin")) ? readdirSync(join(dir, "bin")) : []);

afterEach(() => {
  Object.assign(how, { key: KEY, wrongSum: false, cut: false, names: NAMES });
  asked.length = 0;
  rmSync(join(dir, "bin"), { recursive: true, force: true });
});
afterAll(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

test("the file the release's signed list names is put in its place, ready to run", async () => {
  const said: number[] = [];
  await fetchIt(undefined, undefined, said);
  expect(readFileSync(to, "utf8")).toBe(`${PROGRAM}crosstalk-door-linux-x64`);
  expect(statSync(to).mode & 0o777).toBe(0o755);
  expect(left()).toEqual(["door-1"]);
  expect(asked).toEqual(["v1.2.3 SHA256SUMS", "v1.2.3 SHA256SUMS.sig", "v1.2.3 crosstalk-door-linux-x64"]);
  expect(said).toEqual([...said].sort((a, b) => a - b));
  expect(said.at(-1)).toBe(99);
});

test("a list signed by someone else is refused before anything is downloaded", async () => {
  how.key = OTHER;
  await expect(fetchIt()).rejects.toThrow("isn't signed with Crosstalk's key");
  expect(asked).toEqual(["v1.2.3 SHA256SUMS", "v1.2.3 SHA256SUMS.sig"]);
  expect(left()).toEqual([]);
});

test("another file than the list says, one cut short and one that isn't there leave nothing behind", async () => {
  how.wrongSum = true;
  await expect(fetchIt()).rejects.toThrow("doesn't match its checksum");
  how.wrongSum = false;
  how.cut = true;
  await expect(fetchIt()).rejects.toThrow("doesn't match its checksum");
  how.cut = false;
  await expect(fetchIt("crosstalk-door-plan9-mips")).rejects.toThrow("There's none for this kind of machine.");
  expect(left()).toEqual([]);
});

test("switched off meanwhile, it stops; and nothing comes in the clear from another machine", async () => {
  const stop = new AbortController();
  stop.abort();
  await expect(fetchIt(undefined, stop.signal)).rejects.toThrow();
  await expect(fetchReleaseProgram("v1.2.3", "x", to, { signal: new AbortController().signal, source: { ...source, fileUrl: () => "http://example.com/x" } })).rejects.toThrow("isn't an https one");
  expect(left()).toEqual([]);
});

test("the way in: this version's program for this machine, fetched once, an older one cleared away", async () => {
  const was = { ...process.env };
  const bin = join(HOME, "bin");
  try {
    Object.assign(process.env, { CROSSTALK_DOWNLOAD_BASE: `http://127.0.0.1:${server.port}/v${HUB_VERSION}`, CROSSTALK_RELEASE_KEY: publicHalf(KEY) });
    delete process.env.CROSSTALK_DOOR_BIN;
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "crosstalk-door-0"), "old");
    const go = () => doorProgram(() => {}, new AbortController().signal);
    const path = await go();
    expect(path).toBe(join(bin, `crosstalk-door-${DOOR_VERSION}`));
    expect(readFileSync(path, "utf8")).toEndWith(`crosstalk-door-${process.platform}-${process.arch}`);
    expect(existsSync(join(bin, "crosstalk-door-0"))).toBe(false);
    asked.length = 0;
    expect(await go()).toBe(path);
    expect(asked).toEqual([]);
    // One of your own (a build from source).
    process.env.CROSSTALK_DOOR_BIN = "/my/own/door";
    expect(await go()).toBe("/my/own/door");
  } finally {
    for (const k of ["CROSSTALK_DOWNLOAD_BASE", "CROSSTALK_RELEASE_KEY", "CROSSTALK_DOOR_BIN"]) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k];
    rmSync(bin, { recursive: true, force: true });
  }
});

// The release builds what this looks for, under the version it looks for.
test("every program it can ask for is one the release builds", () => {
  const build = readFileSync(join(import.meta.dir, "../door/build.sh"), "utf8");
  for (const t of ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"]) expect(build).toContain(t);
  expect(readFileSync(join(import.meta.dir, "../src/door.ts"), "utf8")).toMatch(/^export const DOOR_VERSION = "\d+";$/m);
  expect(readFileSync(join(import.meta.dir, "../../.github/workflows/release.yml"), "utf8")).toContain("hub/out/crosstalk-door-* dist/");
});
