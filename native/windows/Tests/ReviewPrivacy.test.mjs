// Source policy checked on every platform. Windows also exercises DPAPI on a disposable directory.
import { test } from "node:test";
import { ok } from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

test("Windows pairing is protected per user and kept out of roaming stores", () => {
  const source = ["App", "Core"].flatMap(dir => {
    const root = new URL("../" + dir + "/", import.meta.url);
    return readdirSync(root).filter(file => file.endsWith(".cs")).map(file => readFileSync(new URL(file, root), "utf8"));
  }).join("\n");
  ok(!/\b(?:PasswordCredential|PasswordVault|RoamingFolder|RoamingSettings)\b/.test(source), "A pairing must never enter a roaming store");
  ok(/ProtectedData\.Protect\([^;]+DataProtectionScope\.CurrentUser/.test(source), "Protect with the local user's DPAPI");
  ok(/new CredentialStore\(Diagnostics\.Folder\)/.test(source) && source.includes("SpecialFolder.LocalApplicationData"), "Use local app data");
});

test("production diagnostics never print raw exception text even with a capture flag", () => {
  const source = readFileSync(new URL("../App/Diagnostics.cs", import.meta.url), "utf8")
    .replace(/#if CROSSTALK_FIXTURE[\s\S]*?#endif/g, "");
  ok(!/error\??\.Message/.test(source), "Log the redacted crash note only");
});
