import { createHash } from "node:crypto";
import { parseApps, type PublishedApps } from "@crosstalk/shared/native";

/** Reject ambiguous lists, even when one of the two entries has the expected checksum. */
export function digestFor(sums: string, name: string) {
  const lines = sums.split(/\r?\n/).filter(line => line.slice(66) === name);
  return lines.length === 1 && /^[a-f0-9]{64}  /.test(lines[0]) ? lines[0].slice(0, 64) : null;
}

export function verifiedApps(tag: string, sums: string, bytes: Uint8Array): PublishedApps | null {
  if (!/^v\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(tag) ||
      digestFor(sums, "apps.json") !== createHash("sha256").update(bytes).digest("hex")) return null;
  try {
    const manifest = parseApps(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (!manifest || Object.values(manifest.files).some(file => digestFor(sums, file.name) !== file.sha256)) return null;
    return { ...manifest, tag };
  } catch { return null; }
}

/** Release metadata is small. Apply the cap even if the response streams without a Content-Length. */
export async function readMetadata(url: string, limit: number) {
  const response = await fetch(url, { headers: { "User-Agent": "crosstalk-hub" }, signal: AbortSignal.timeout(8000) });
  if (!response.ok || !response.body || new URL(response.url).protocol !== new URL(url).protocol)
    throw Error("App metadata unavailable");
  const bytes = new Uint8Array(limit);
  let n = 0;
  for await (const block of response.body) {
    if (block.byteLength > limit - n) throw Error("App metadata too large");
    bytes.set(block, n);
    n += block.byteLength;
  }
  return bytes.subarray(0, n);
}
