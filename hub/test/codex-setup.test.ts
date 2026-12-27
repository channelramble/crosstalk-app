// What the person set up for Codex on this machine goes for each of its accounts (providers/codexSetup.ts).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { App } from "../src/app";
import { codexHome } from "../src/local-sessions";
import { shareCodexSetup } from "../src/providers/codexSetup";
import { testHome } from "./test-home";

let root: string;
let main: string;
let dir: string;
const before = process.env.CODEX_HOME;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(testHome, "codex-setup-")));
  main = join(root, "main");
  dir = join(root, "work");
  mkdirSync(main);
  mkdirSync(dir);
  process.env.CODEX_HOME = main;
});
afterEach(() => {
  if (before === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = before;
  rmSync(root, { recursive: true, force: true });
});
const put = (path: string, text = "x") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
};
const text = (path: string) => readFileSync(path, "utf8");
const settings = (folder = dir) => Bun.TOML.parse(text(join(folder, "config.toml"))) as Record<string, any>;

test("no test ever takes the real ~/.codex for the main account's folder", () => {
  delete process.env.CODEX_HOME;
  expect(codexHome().startsWith(testHome)).toBe(true);
});

describe("instructions, skills and plugins", () => {
  test("an extra account reads Main's, and follows as they change", () => {
    put(join(main, "AGENTS.md"), "Always answer in Dutch.");
    put(join(main, "hooks.json"), "{}");
    for (const name of ["rules/default.rules", "prompts/hello.md", "agents/tester.toml", "themes/mine.tmTheme"]) put(join(main, name), name);
    put(join(main, "skills", "browser", "SKILL.md"), "how to browse");
    put(join(main, "skills", ".system", "codex", "SKILL.md")); // these come with each Codex
    put(join(main, "auth.json"), "secret");
    put(join(main, "sessions", "2026", "rollout.jsonl"));
    put(join(main, "state_5.sqlite"));
    shareCodexSetup(dir);
    expect(text(join(dir, "AGENTS.md"))).toBe("Always answer in Dutch.");
    for (const name of ["rules/default.rules", "prompts/hello.md", "agents/tester.toml", "themes/mine.tmTheme"]) expect(text(join(dir, name))).toBe(name);
    expect(text(join(dir, "skills", "browser", "SKILL.md"))).toBe("how to browse");
    for (const own of ["auth.json", "sessions", "state_5.sqlite", "skills/.system", "AGENTS.override.md"]) expect(existsSync(join(dir, own))).toBe(false);
    // Removed from Main: gone here too. Added there: here the next time.
    rmSync(join(main, "AGENTS.md"));
    rmSync(join(main, "skills", "browser"), { recursive: true });
    put(join(main, "skills", "later", "SKILL.md"));
    shareCodexSetup(dir);
    expect(lstatSync(join(dir, "AGENTS.md"), { throwIfNoEntry: false })).toBeUndefined();
    expect(lstatSync(join(dir, "skills", "browser"), { throwIfNoEntry: false })).toBeUndefined();
    expect(existsSync(join(dir, "skills", "later", "SKILL.md"))).toBe(true);
  });

  test("what the account has of its own stays", () => {
    put(join(main, "AGENTS.md"), "Main's");
    put(join(main, "rules", "default.rules"), "Main's");
    put(join(main, "skills", "browser", "SKILL.md"), "Main's");
    put(join(dir, "AGENTS.md"), "Its own");
    put(join(dir, "skills", "browser", "SKILL.md"), "Its own");
    mkdirSync(join(dir, "rules")); // empty, as Codex can leave one
    symlinkSync("/nowhere/else", join(dir, "prompts")); // the person's own, on a drive that isn't there now
    shareCodexSetup(dir);
    expect(text(join(dir, "AGENTS.md"))).toBe("Its own");
    expect(text(join(dir, "skills", "browser", "SKILL.md"))).toBe("Its own");
    expect(text(join(dir, "rules", "default.rules"))).toBe("Main's");
    expect(readlinkSync(join(dir, "prompts"))).toBe("/nowhere/else");
  });

  test("plugins from the marketplaces the person added, never the ones Main's sign-in brought", () => {
    put(join(main, "config.toml"), '[marketplaces.mine]\nsource_type = "local"\nsource = "/somewhere"\n\n[plugins."helper@mine"]\nenabled = true\n');
    put(join(main, "plugins", "cache", "mine", "helper", "1.0.0", "plugin.json"));
    put(join(main, "plugins", "cache", "openai-curated-remote", "mail", "1.0.0", "plugin.json"));
    put(join(dir, "plugins", "cache", "openai-curated-remote", "its-own", "1.0.0", "plugin.json"));
    shareCodexSetup(dir);
    const cache = join(dir, "plugins", "cache");
    expect(existsSync(join(cache, "mine", "helper", "1.0.0", "plugin.json"))).toBe(true);
    expect(existsSync(join(cache, "openai-curated-remote", "mail"))).toBe(false);
    expect(existsSync(join(cache, "openai-curated-remote", "its-own"))).toBe(true);
    expect(settings().plugins).toEqual({ "helper@mine": { enabled: true } });
  });

  test("an account with a plan or an API key gets them; removing it leaves Main's files alone", async () => {
    const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: root, maxHopsDefault: 6 } });
    app.providers.which = () => null; // never the Codex on this computer
    try {
      const mine = [put(join(main, "AGENTS.md")), put(join(main, "skills", "browser", "SKILL.md")), put(join(main, "config.toml"), 'approval_policy = "never"\n')];
      for (const { id } of [app.providers.addAccount("codex", "Work"), await app.providers.setApiKeyAccount("codex", "sk-made-up-0000000000", { label: "Key" })]) {
        const home = app.providers.agentEnv("codex", id).CODEX_HOME;
        expect(home).toBe(app.providers.accountDir("codex", id));
        expect(existsSync(join(home, "skills", "browser", "SKILL.md"))).toBe(true);
        expect(settings(home)).toEqual({ approval_policy: "never" });
        app.providers.removeAccount("codex", id);
        expect(existsSync(home)).toBe(false);
        for (const f of mine) expect(existsSync(f)).toBe(true);
      }
      // Main itself is used as it is.
      app.providers.agentEnv("codex");
      expect(existsSync(join(main, ".crosstalk-shared.json"))).toBe(false);
    } finally {
      await app.shutdown();
    }
  });
});

describe("settings", () => {
  test("Main's go for the account, except what's about a sign-in or its models, and what the account changed", () => {
    put(join(main, "config.toml"), `# my own notes
model = "gpt-6"
model_provider = "proxy"
model_reasoning_effort = "high"
model_reasoning_summary = "detailed"
plan_mode_reasoning_effort = "high"
model_context_window = 400000
model_auto_compact_token_limit = 300000
review_model = "gpt-6"
service_tier = "fast"
profile = "work"
forced_login_method = "chatgpt"
cli_auth_credentials_store = "keyring"
chatgpt_base_url = "https://example.com"
openai_base_url = "https://example.com/v1"
sqlite_home = "/somewhere"
log_dir = "/somewhere/log"
approval_policy = "on-request"
sandbox_mode = "workspace-write"
project_doc_max_bytes = 65536

[model_providers.proxy]
base_url = "https://example.com/v1"
env_key = "PROXY_KEY"

[profiles.work]
model = "gpt-6"

[mcp_servers.browser]
url = "http://127.0.0.1:1"

[mcp_servers.tools]
command = "tools"
args = ["--all"]
env = { LEVEL = "2" }

[projects."/some/project"]
trust_level = "trusted"

[tui]
theme = "mine"
`);
    shareCodexSetup(dir);
    const got = settings();
    expect(got).toEqual({
      model_reasoning_summary: "detailed", approval_policy: "on-request", sandbox_mode: "workspace-write", project_doc_max_bytes: 65536,
      mcp_servers: { browser: { url: "http://127.0.0.1:1" }, tools: { command: "tools", args: ["--all"], env: { LEVEL: "2" } } },
      projects: { "/some/project": { trust_level: "trusted" } }, tui: { theme: "mine" },
    });
    expect(statSync(join(dir, "config.toml")).mode & 0o777).toBe(0o600);
    // The account's own Codex changes one, adds two and trusts a folder; Main changes others.
    put(join(dir, "config.toml"), `model = "gpt-6-mini"\n${text(join(dir, "config.toml")).replace('"on-request"', '"never"')}\n[projects."/its/own"]\ntrust_level = "trusted"\n`);
    put(join(main, "config.toml"), `model = "gpt-7"\napproval_policy = "untrusted"\nsandbox_mode = "read-only"\n[mcp_servers.browser]\nurl = "http://127.0.0.1:2"\n[projects."/some/project"]\ntrust_level = "trusted"\n[projects."/another"]\ntrust_level = "untrusted"\n`);
    shareCodexSetup(dir);
    expect(settings()).toEqual({
      model: "gpt-6-mini", approval_policy: "never", sandbox_mode: "read-only", mcp_servers: { browser: { url: "http://127.0.0.1:2" } },
      projects: { "/some/project": { trust_level: "trusted" }, "/another": { trust_level: "untrusted" }, "/its/own": { trust_level: "trusted" } },
    });
    // Nothing changed since: nothing is written.
    const was = statSync(join(dir, "config.toml")).ino;
    shareCodexSetup(dir);
    expect(statSync(join(dir, "config.toml")).ino).toBe(was);
  });

  test("files named from Main's folder are found from the account's too", () => {
    put(join(main, "config.toml"), `model_instructions_file = "mine.md"
experimental_compact_prompt_file = "~/compact.md"
experimental_instructions_file = "/elsewhere/old.md"

[agents]
max_threads = 4

[agents.tester]
description = "Tests"
config_file = "agents/tester.toml"
`);
    shareCodexSetup(dir);
    expect(settings()).toEqual({
      model_instructions_file: join(main, "mine.md"), experimental_compact_prompt_file: "~/compact.md", experimental_instructions_file: "/elsewhere/old.md",
      agents: { max_threads: 4, tester: { description: "Tests", config_file: join(main, "agents/tester.toml") } },
    });
  });

  test("a hook the person allowed for Main is allowed here, by this account's own name for it", () => {
    put(join(main, "config.toml"), `[hooks.state."${main}/hooks.json:session_start:0:0"]
trusted_hash = "sha256:1"

[hooks.state."${main}/config.toml:stop:0:0"]
trusted_hash = "sha256:2"
enabled = false

[hooks.state."/some/project/.codex/hooks.json:stop:0:0"]
trusted_hash = "sha256:3"

[hooks.state."helper@mine:hooks/hooks.json:stop:0:0"]
trusted_hash = "sha256:4"
`);
    shareCodexSetup(dir);
    expect(settings()).toEqual({ hooks: { state: {
      [`${dir}/hooks.json:session_start:0:0`]: { trusted_hash: "sha256:1" },
      [`${dir}/config.toml:stop:0:0`]: { trusted_hash: "sha256:2", enabled: false },
      "/some/project/.codex/hooks.json:stop:0:0": { trusted_hash: "sha256:3" },
      "helper@mine:hooks/hooks.json:stop:0:0": { trusted_hash: "sha256:4" },
    } } });
  });

  test("one that can't be read now is left for the next time", () => {
    put(join(main, "config.toml"), "approval_policy = ");
    put(join(dir, "config.toml"), 'model = "gpt-6"\n');
    shareCodexSetup(dir);
    expect(text(join(dir, "config.toml"))).toBe('model = "gpt-6"\n');
    put(join(main, "config.toml"), 'approval_policy = "never"\n');
    put(join(dir, "config.toml"), "model = ");
    shareCodexSetup(dir);
    expect(text(join(dir, "config.toml"))).toBe("model = ");
    // A link the person made themselves (to Main's, say) is theirs to keep.
    rmSync(join(dir, "config.toml"));
    symlinkSync(join(main, "config.toml"), join(dir, "config.toml"));
    shareCodexSetup(dir);
    expect(lstatSync(join(dir, "config.toml")).isSymbolicLink()).toBe(true);
  });
});
