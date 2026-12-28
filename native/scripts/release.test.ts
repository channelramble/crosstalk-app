import { expect, test } from "bun:test";
import { YAML } from "bun";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appFiles, parseApps, type AppTarget } from "../../shared/src/native";
import { assemble, carry, latestTag, plan, priorManifest } from "./release";

const root = join(import.meta.dir, "../..");
const version = readFileSync(join(root, "native/VERSION"), "utf8").trim();
const names = appFiles(version);
type Step = { "continue-on-error"?: boolean; id?: string; shell?: string; env?: Record<string,string>; name?: string; run?: string; uses?: string; with?: Record<string,string> };
type Job = { "runs-on": string; "timeout-minutes"?: number; permissions?: Record<string,string>; env?: Record<string,string>; needs?: string | string[]; if?: string; steps: Step[] };
const { jobs } = YAML.parse(readFileSync(join(root, ".github/workflows/release.yml"), "utf8")) as { jobs: Record<string, Job> };
const script = (stepName: string) => jobs.publish.steps.find(s => s.name === stepName)!.run!;

function run(directory: string, command: string[], variables: Record<string, string> = {}) {
  // The fixture never inherits credentials, a GitHub token or a configured home.
  const result = Bun.spawnSync(command, { cwd: directory, env: {
    PATH: process.env.PATH, HOME: directory, RUNNER_TEMP: directory, GITHUB_REF_NAME: "v0.15.4", ...variables,
  } });
  if (result.exitCode) throw Error("Fixture exited " + result.exitCode + ". " + result.stderr.toString());
}

test("a new native tree or a gap in the last release rebuilds the five clients", async () => {
  const all = async () => true;
  expect(await plan(null, () => false, all)).toEqual({ mode: "build", previous: "" });
  // Apps of other sources never fill a gap.
  expect(await plan("v0.15.3", () => true, all)).toEqual({ mode: "build", previous: "" });
  expect(await plan("v0.15.3", () => false, all)).toEqual({ mode: "carry", previous: "v0.15.3" });
  expect(await plan("v0.15.3", () => false, async () => false)).toEqual({ mode: "build", previous: "v0.15.3" });
  await expect(plan("other", () => false, all)).rejects.toThrow();
  const page = "https://github.com/garden/planner/releases";
  expect(latestTag(page + "/tag/v0.15.3")).toBe("v0.15.3");
  expect(latestTag(page)).toBeNull();
  for (const other of ["https://github.com/login", page + "/tag/v0.15.3/more"]) expect(() => latestTag(other)).toThrow();
  for (const id of ["macos", "ios", "android", "windows", "linux"]) {
    expect(jobs[id].needs).toBe("build");
    expect(jobs[id].if).toBe("needs.build.outputs.mode == 'build'");
  }
});

test("failed app planning and individual package builds are optional", () => {
  const planning = jobs.build.steps.find(s => s.id === "native");
  expect(planning?.["continue-on-error"]).toBe(true);
  for (const platform of ["windows", "linux"]) {
    const steps = jobs[platform].steps.filter(step => step.run?.includes("package."));
    expect(steps).toHaveLength(2);
    for (const step of steps) {
      expect(step["continue-on-error"]).toBe(true);
      // Move only a completed output into the directory sent to the collector.
      expect(step.run).toMatch(/(?:Move-Item|mv) .+dist/);
    }
  }
});

test("the manifest only advertises sizes supported by the installer", () => {
  for (const target of Object.keys(names) as AppTarget[]) {
    const limit = (target === "android" ? 128 : 512) * 1024 ** 2;
    const file = { name: names[target], size: limit, sha256: "a".repeat(64) };
    const manifest = { version, minHub: "0.15.4", files: { [target]: file }, notes: "" };
    expect(parseApps(manifest)).toEqual(manifest);
    file.size++;
    expect(parseApps(manifest)).toBeNull();
  }
});

test("a release waits for the Mac's and iPhone's apps when GitHub had no Mac to build them on", () => {
  const publish = jobs.publish as unknown as { needs: string[]; if: string };
  for (const job of ["hub-app", "macos", "ios"]) {
    expect(publish.needs).toContain(job);
    expect(publish.if).toContain(`needs.${job}.result != 'cancelled'`);
  }
});

test("only the signer handles Android secrets and only publish can write to a release", () => {
  const keys = ["ANDROID_KEYSTORE","ANDROID_KEYSTORE_PASSWORD"];
  const signer = jobs["android-sign"];
  expect(signer.permissions).toEqual({});
  expect(Object.keys(signer.env!).sort()).toEqual(keys);
  for (const key of keys) expect(signer.env![key]).toBe("${{ secrets." + key + " }}");
  for (const [name, job] of Object.entries(jobs)) {
    expect(Object.values(job.permissions ?? {}).includes("write")).toBe(name === "publish");
    if (job !== signer) expect(JSON.stringify(job)).not.toContain("ANDROID_KEYSTORE");
    for (const step of job.steps) {
      if (step.run && step.shell !== "pwsh")
        run(root, ["bash", "-n", "-c", step.run]);
    }
  }
  const signs = signer.steps.filter(s => s.id === "sign");
  expect(signs).toHaveLength(1);
  expect(signs[0].run).toContain('verify --verbose Crosstalk-android.apk');
  for (const step of signer.steps) {
    if (step.uses) expect(step.uses).toMatch(/^actions\/(upload|download)-artifact@[a-f0-9]{40}$/);
    if (step.id !== "sign") for (const key of keys) expect(step.env?.[key]).toBe("");
  }
  const dir = mkdtempSync(join(tmpdir(), "release-unsigned-"));
  try {
    run(dir, ["bash", "-c", signs[0].run!], { ANDROID_KEYSTORE: "", ANDROID_KEYSTORE_PASSWORD: "" });
    expect(readdirSync(dir)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  expect(jobs.publish.steps.filter(s => s.run?.includes("gh release create"))).toHaveLength(1);
  expect(JSON.stringify(jobs)).not.toContain("gh release upload");
});

test("exercise the release collector, final checksums, signing and verified carry-forward offline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "release-sample-"));
  try {
    for (const sub of ["dist", "hub", "meta", "verified", "damaged", "repaired"]) mkdirSync(join(dir, sub));
    writeFileSync(join(dir, "CHANGELOG.md"), "## 0.15.4\n\nApp changes.\n\n## 0.15.3\n\nOlder.\n");
    writeFileSync(join(dir, "hub/package.json"), '{"version":"0.15.4"}');
    writeFileSync(join(dir, "meta/notes.md"), "Test release\n");
    writeFileSync(join(dir, "dist/crosstalk-hub-linux-x64"), "sample hub");
    const tray = "Crosstalk-Hub-macos-arm64.zip";
    const packages: Record<string, string[]> = {
      tray: [tray], macos: [names.macos], ios: [names["ios-unsigned"]], linux: [names.deb, names.flatpak],
      windows: [names["windows-arm64"], names["windows-x64"]], android: [names.android],
    };
    for (const [key, entries] of Object.entries(packages)) {
      const input = join(dir, "packages/package-" + key);
      mkdirSync(input, { recursive: true });
      for (const name of [...entries, "ignore.me"]) writeFileSync(join(input, name), "sample " + name);
    }
    run(dir, [process.execPath, join(import.meta.dir, "release.ts"), "collect", "build", ""]);
    run(dir, ["bash", "-c", script("Add the available apps and their installation notes")]);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const fixtureKey = publicKey.export({ format: "der", type: "spki" }).toString("base64");
    writeFileSync(join(dir, "meta/release-keys"), fixtureKey + "\n");
    run(dir, ["bash", "-c", script("Sign the list of checksums")], {
      RELEASE_SIGNING_KEY: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    });
    const read = (name: string) => readFileSync(join(dir, "dist", name));
    const list = read("SHA256SUMS");
    const signature = read("SHA256SUMS.sig");
    const json = read("apps.json");
    const expected = [...Object.values(names), "apps.json", tray, tray + ".sha256", "crosstalk-hub-linux-x64"];
    expect(list.toString().trimEnd().split("\n").map(line => line.slice(66)).sort()).toEqual(expected.sort());
    expect(() => priorManifest("v0.15.4", list, signature, json)).toThrow();
    expect(() => priorManifest("v0.15.4", list, signature, Buffer.concat([json, Buffer.from(" ")]), [fixtureKey])).toThrow();
    expect(() => priorManifest("v0.15.4", list.subarray(1), signature, json, [fixtureKey])).toThrow();
    const verified = priorManifest("v0.15.4", list, signature, json, [fixtureKey]);
    expect(verified.notes).toBe("App changes.");
    expect(Object.keys(verified.files)).toHaveLength(7);
    const copied = await carry(verified, join(dir, "verified"), async name => (async function* () { yield read(name); })());
    expect(copied).toEqual(JSON.parse(json.toString()));
    expect(readdirSync(join(dir, "verified")).sort()).toEqual(Object.values(names).sort());
    const skipped: string[] = [];
    const missing = await carry(verified, join(dir, "damaged"), async name => (async function* () {
      if (name === names.flatpak) throw Error("Unavailable");
      if (name === names.deb) yield Buffer.from("extra");
      const bytes = read(name);
      if (name === names.macos) bytes[0] ^= 1;
      yield bytes;
    })(), name => skipped.push(name));
    expect(skipped.sort()).toEqual([names.flatpak, names.deb, names.macos].sort());
    expect(Object.keys(missing.files)).toHaveLength(4);
    expect(readdirSync(join(dir, "damaged")).sort()).toEqual(Object.values(missing.files).map(file => file.name).sort());
    // Built again because the APK was missing: what this run made stays, and only what failed now is fetched.
    const fetched: string[] = [];
    const apk = { ...verified.files.android!, sha256: "a".repeat(64) };
    const before = { ...verified, files: { ...verified.files, android: undefined } };
    const repaired = await carry(before, join(dir, "repaired"), async name => (async function* () { fetched.push(name); yield read(name); })(),
      undefined, { android: apk, macos: verified.files.macos });
    expect(repaired.files).toEqual({ ...verified.files, android: apk });
    expect(fetched.sort()).toEqual(Object.values(names).filter(name => name !== names.android && name !== names.macos).sort());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the newest release notes only have whole addresses in their links", () => {
  // Crosstalk shows them too, and there a path is a file in the chat's folder.
  const [, ...sections] = readFileSync(join(root, "CHANGELOG.md"), "utf8").split(/^## /m);
  for (const section of sections.slice(0, 2)) {
    for (const [, link] of section.matchAll(/\]\(([^)]+)\)/g)) expect(link).toMatch(/^https:/);
  }
});

test("absent signed APK and partial platform results never promote a raw build", async () => {
  const dir = mkdtempSync(join(tmpdir(), "partial-apps-"));
  try {
    for (const group of ["unsigned-android", "package-linux", "out"]) mkdirSync(join(dir, group));
    writeFileSync(join(dir, "unsigned-android", names.android), "unsigned");
    writeFileSync(join(dir, "package-linux", names.deb), "small");
    const result = await assemble(dir, join(dir, "out"), "0.15.3", "New");
    expect(Object.keys(result.files)).toEqual(["deb"]);
    expect(readdirSync(join(dir, "out"))).toEqual([names.deb]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("optional jobs are bounded and only started desktop packages can be collected", () => {
  for (const name of ["hub-app", "macos", "ios", "windows", "linux", "android", "android-sign", "collect"]) {
    expect(jobs[name]["timeout-minutes"]).toBe(40);
  }
  const commands = (name: string) => jobs[name].steps.map(s => s.run ?? "").join("\n");
  for (const name of ["macos", "ios"]) expect(commands(name)).toContain("install-xcodegen.sh");
  // The Xcode the apps are made and tested with. GitHub's other Macs have an older one, and were all taken for the hub, too.
  for (const name of ["build", "hub-app", "macos", "ios"]) expect(jobs[name]["runs-on"]).toBe("xcode-27");
  expect(commands("windows")).toMatch(/smoke[.]ps1[^\n]+\nMove-Item/);
  for (const kind of ["deb", "flatpak"]) {
    expect(commands("linux")).toMatch(new RegExp("package-smoke[.]sh " + kind + "[^\\n]*\\nmv stage-" + kind));
  }
  expect(commands("android")).toMatch(/ci-avd[.]sh\nbash \S+ci-emulator[.]sh release/);
  // One emulator for the previews and the release. The release's own once had a narrower screen, with the code's field below it.
  for (const file of ["native.yml", "release.yml"]) {
    expect(readFileSync(join(root, ".github/workflows", file), "utf8")).not.toContain("avdmanager");
  }
  expect(commands("android-sign")).not.toContain("ci-emulator");
});
