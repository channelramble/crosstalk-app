// One more file of a Crosstalk release, fetched when it's first needed (the door's program: door.ts). It's believed the
// same way an update is: the release's SHA256SUMS must carry Crosstalk's signature, and the file must match its line.

import { chmodSync, closeSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { digestFor } from "./appRelease";
import { RELEASE_KEYS, releaseSource, signedByOne } from "./selfUpdate";

const AGENT = { "User-Agent": "crosstalk-hub" };
const TEXT_MAX = 1024 * 1024;
/** Bigger than any of them is. */
const FILE_MAX = 120 * 1024 * 1024;

/** Only https, or this machine itself (a test's release server). */
function checked(url: string): string {
  const u = new URL(url);
  if (u.protocol === "https:" || (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname))) return url;
  throw new Error("Its address isn't an https one, so it wasn't downloaded.");
}

async function get(url: string, signal: AbortSignal): Promise<Response> {
  const res = await fetch(checked(url), { headers: { ...AGENT, "Accept-Encoding": "identity" }, signal });
  checked(res.url || url);
  if (!res.ok || !res.body) throw new Error(res.status === 404 ? "It isn't on GitHub (yet). Try again in a few minutes." : `GitHub answered ${res.status}. Try again in a few minutes.`);
  return res;
}

async function text(url: string, signal: AbortSignal): Promise<string> {
  const t = await (await get(url, AbortSignal.any([signal, AbortSignal.timeout(20_000)]))).text();
  if (t.length > TEXT_MAX) throw new Error("The release's list of files isn't one, so nothing was downloaded.");
  return t;
}

/** Puts release `tag`'s file `name` at `to`, as a program; throws, in words, when it can't be had or isn't Crosstalk's. */
export async function fetchReleaseProgram(tag: string, name: string, to: string, o: { signal: AbortSignal; progress?: (percent: number) => void; source?: Pick<ReturnType<typeof releaseSource>, "fileUrl" | "keys"> }): Promise<void> {
  const source = o.source ?? releaseSource();
  const sums = await text(source.fileUrl(tag, "SHA256SUMS"), o.signal);
  if (!signedByOne(source.keys ?? RELEASE_KEYS, sums, await text(source.fileUrl(tag, "SHA256SUMS.sig"), o.signal))) throw new Error("The release on GitHub isn't signed with Crosstalk's key, so nothing was downloaded.");
  const sha = digestFor(sums, name);
  if (!sha) throw new Error("There's none for this kind of machine.");
  const part = `${to}.part`;
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  let fd: number | null = null;
  try {
    const res = await get(source.fileUrl(tag, name), AbortSignal.any([o.signal, AbortSignal.timeout(15 * 60_000)]));
    const total = Number(res.headers.get("content-length")) || 0;
    const hash = new Bun.CryptoHasher("sha256");
    fd = openSync(part, "w", 0o600);
    let got = 0;
    let said = -1;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      got += chunk.byteLength;
      if (got > FILE_MAX) throw new Error("The download is far bigger than it should be, so it was stopped.");
      hash.update(chunk);
      writeSync(fd, chunk);
      const percent = total ? Math.min(99, Math.floor((got / total) * 100)) : -1;
      if (percent > said) o.progress?.((said = percent));
    }
    closeSync(fd);
    fd = null;
    if (hash.digest("hex") !== sha) throw new Error("The download doesn't match its checksum, so it wasn't used. Try again.");
    chmodSync(part, 0o755);
    renameSync(part, to);
  } catch (e) {
    if (fd !== null) closeSync(fd);
    rmSync(part, { force: true });
    throw e;
  }
}
