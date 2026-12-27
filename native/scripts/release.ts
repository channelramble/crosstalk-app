// Only read-only jobs run this code. The final job takes the resulting files,
// computes the complete list of checksums and signs it without a checkout.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { open } from "node:fs/promises";
import { appFiles, appSizeLimit, parseApps, type AppFile, type AppRelease, type AppTarget } from "../../shared/src/native";
import { readMetadata, verifiedApps } from "../../hub/src/appRelease";
import { RELEASE_KEYS, signedByOne } from "../../hub/src/selfUpdate";

const tagPattern = /^v(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})$/;
const version = readFileSync(join(import.meta.dir, "../VERSION"), "utf8").trim();
const names = appFiles(version);
const group: Record<AppTarget, string> = {
  macos: "macos", "ios-unsigned": "ios", android: "android",
  "windows-x64": "windows", "windows-arm64": "windows", deb: "linux", flatpak: "linux",
};
const targets = Object.keys(names) as AppTarget[];

/** Changed sources are built. Unchanged ones reuse the signed apps of the last release. If one is missing there, all are
 * built once more, and that release fills in for a build that fails now. */
export async function plan(tag: string | null, changed: (tag: string) => boolean, complete: (tag: string) => Promise<boolean>) {
  if (tag === null) return { mode: "build", previous: "" };
  if (!tagPattern.test(tag)) throw Error("Invalid previous release tag");
  if (changed(tag)) return { mode: "build", previous: "" };
  return { mode: await complete(tag) ? "carry" : "build", previous: tag };
}

function repository() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw Error("Invalid repository");
  return repo;
}

const releases = () => "https://github.com/" + repository() + "/releases/";

/** This job has no token, and GitHub's API often refuses shared machines without one. The release page has no such limit. */
export function latestTag(address: string) {
  const page = /\/releases(?:\/tag\/([^/]+))?$/.exec(new URL(address).pathname);
  if (!page) throw Error("Could not identify the previous release");
  return page[1] ?? null;
}

async function latest() {
  const response = await fetch(releases() + "latest", { method: "HEAD", signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error("Could not identify the previous release");
  return plan(latestTag(response.url), previous => {
    // fetch-depth: 0 makes this comparison against an actual release tag possible
    // even when there were several intervening tags with no GitHub release.
    const tree = (ref: string) => execFileSync("git", ["rev-parse", "--verify", ref + ":native"], { encoding: "utf8" });
    return tree("refs/tags/" + previous) !== tree("HEAD");
  }, previous => published(previous).then(({ files }) => targets.every(target => files[target]), () => false));
}

export function priorManifest(tag: string, list: Uint8Array, signature: Uint8Array, manifest: Uint8Array, keys = RELEASE_KEYS) {
  const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const sums = decode.decode(list);
  if (!signedByOne(keys, sums, decode.decode(signature))) throw Error("Previous release has no trusted signature");
  const release = verifiedApps(tag, sums, manifest);
  if (!release || release.version !== version) throw Error("Previous app list does not match this version");
  return release;
}

async function published(tag: string) {
  if (!tagPattern.test(tag)) throw Error("Invalid tag");
  const base = releases() + "download/" + tag + "/";
  const [list, signature, manifest] = await Promise.all([
    readMetadata(base + "SHA256SUMS", 131072), readMetadata(base + "SHA256SUMS.sig", 1024), readMetadata(base + "apps.json", 32768),
  ]);
  return priorManifest(tag, list, signature, manifest);
}

async function prior(tag: string, directory: string, built: AppRelease["files"]) {
  return await carry(await published(tag), directory, async name => {
    const source = await fetch(releases() + "download/" + tag + "/" + name, { signal: AbortSignal.timeout(180000) });
    if (!source.ok || !source.url.startsWith("https://") || !source.body) throw Error("Download failed");
    return source.body;
  }, undefined, built);
}

async function inspect(path: string, name: string, max = 1024 ** 3): Promise<AppFile> {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size < 1 || stat.size > max) throw Error("Invalid app artifact");
  const hash = createHash("sha256");
  for await (const block of createReadStream(path)) hash.update(block);
  return { name, size: stat.size, sha256: hash.digest("hex") };
}

/** A file enters the publish directory only after its exact byte count and hash match the signed release.
 * What this run has built already stays. */
export async function carry(verified: AppRelease, out: string,
  download: (name: string) => Promise<AsyncIterable<Uint8Array>>,
  skipped: (name: string) => void = name => console.warn("::warning::Leaving out unverified previous asset " + name),
  built: AppRelease["files"] = {}) {
  const files = { ...built };
  for (const target of targets) {
    const asset = verified.files[target];
    if (!asset || files[target]) continue;
    const name = names[target];
    if (asset.name !== name) throw Error("Unexpected release filename");
    const temp = join(out, "." + name + ".part");
    try {
      const stream = await download(name);
      const hash = createHash("sha256");
      let received = 0;
      const file = await open(temp, "wx");
      try {
        for await (const block of stream) {
          received += block.byteLength;
          if (received > asset.size) throw Error("Unexpected download size");
          hash.update(block);
          await file.writeFile(block);
        }
      } finally { await file.close(); }
      if (received !== asset.size || hash.digest("hex") !== asset.sha256) throw Error("Unexpected download contents");
      renameSync(temp, join(out, name));
      files[target] = asset;
    } catch {
      skipped(name);
    } finally { rmSync(temp, { force: true }); }
  }
  return { files, version, minHub: verified.minHub, notes: verified.notes };
}

export async function assemble(input: string, out: string, minHub: string, notes: string): Promise<AppRelease> {
  const files: AppRelease["files"] = {};
  for (const target of targets) {
    const name = names[target];
    const source = join(input, "package-" + group[target], name);
    if (!existsSync(source)) continue;
    try {
      const asset = await inspect(source, name, appSizeLimit(target));
      renameSync(source, join(out, name));
      files[target] = asset;
    } catch { console.warn("::warning::Invalid or incomplete app artifact " + name); }
  }
  return { version, minHub, notes: notes.trim().slice(0, 4096), files };
}

async function collect(mode: string, previous: string) {
  const out = "extras";
  mkdirSync(out);
  const minHub = JSON.parse(readFileSync("hub/package.json", "utf8")).version;
  let release: AppRelease = { version, minHub, notes: "", files: {} };
  if (mode === "build") {
    const log = readFileSync("CHANGELOG.md", "utf8").split(/^## /m);
    const section = log.find(s => s.startsWith(minHub + "\n"));
    release = await assemble("packages", out, minHub, section?.slice(minHub.length) || "Crosstalk for your device.");
  }
  // Named only when its sources are the same as these.
  if (previous) {
    try { release = await prior(previous, out, release.files); }
    catch { console.warn("::warning::Unable to authenticate the previous release. No apps were copied."); }
  }
  if (!parseApps(release)) throw Error("Invalid app release");
  writeFileSync(join(out, "apps.json"), JSON.stringify(release, null, 2) + "\n");
  // Older Mac hub installers also read this companion checksum.
  const name = "Crosstalk-Hub-macos-arm64.zip";
  const app = join("packages/package-tray", name);
  if (existsSync(app)) {
    const file = await inspect(app, name);
    renameSync(app, join(out, name));
    writeFileSync(join(out, name + ".sha256"), file.sha256 + "  " + name + "\n");
  }
}

if (import.meta.main) {
  if (!tagPattern.test("v" + version)) throw Error("Expected a version in native/VERSION");
  const [command, mode, previous] = process.argv.slice(2);
  if (command === "plan") {
    try {
      const result = await latest();
      console.log("mode=" + result.mode + "\nprevious=" + result.previous);
    } catch {
      // Building once too often costs a few minutes. Skipping would publish a release without any apps.
      console.error("::warning::Unable to compare with the previous release. Building all apps.");
      console.log("mode=build\nprevious=");
    }
  } else if (command === "collect") await collect(mode, previous);
  else throw Error("Use plan or collect");
}
