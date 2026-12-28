// An isolated real hub. Agent/provider operations are stand-ins: browser tests never
// run an installed agent, change sign-ins, or consume the owner's subscriptions.
import { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Provider } from "@crosstalk/shared";

const dir = mkdtempSync(join(tmpdir(), "crosstalk-browser-"));
for (const key of Object.keys(process.env)) if (key.startsWith("CROSSTALK_")) delete process.env[key];
// This hub asks about itself (Settings' checklist, the image editor's link, Local models): it must never run this
// Mac's real Tailscale (a path that isn't there reads as "not installed") or reach GitHub and Hugging Face (nothing
// listens on port 9, so a request fails at once).
// Some tests stand this hub in for another machine: the dev server's page then calls it directly, on its own port.
process.env.CROSSTALK_DEV_ORIGINS = "http://127.0.0.1:5198";
// Plenty of free space, whatever this machine has: a "storage is low" line would change what every screen draws.
process.env.CROSSTALK_TEST_FREE_GB = "200";
// The caches Settings → Storage clears are looked for in this folder, never in the real home folder.
process.env.CROSSTALK_CACHES_HOME = dir;
process.env.CROSSTALK_TAILSCALE_BIN = join(dir, "no-tailscale");
process.env.CROSSTALK_TAILSCALE_APP_DIR = join(dir, "no-tailscale-app");
process.env.CROSSTALK_GITHUB_API = "http://127.0.0.1:9";
process.env.CROSSTALK_HF_URL = "http://127.0.0.1:9";
// Settings → AI services scans this machine's own model-server ports (Ollama, LM Studio, llama.cpp): never in a test hub.
process.env.CROSSTALK_LOCAL_SERVER_PORTS = "";
// Settings → Local models never finds this machine's own ollama or llama-server, or asks Ollama's real library.
process.env.CROSSTALK_LOCAL_PROGRAMS = "";
process.env.CROSSTALK_OLLAMA_REGISTRY = "http://127.0.0.1:9";
process.env.CROSSTALK_PRICES_URL = "http://127.0.0.1:9/prices.json";
// Nor is Featherless's real catalogue ever asked for its 22,406 models: a test hub reaches no AI service.
process.env.CROSSTALK_FEATHERLESS_URL = "http://127.0.0.1:9";
// Nor NanoGPT's model list, its prices or anyone's balance (nanogpt.ts, prices.ts).
process.env.CROSSTALK_NANOGPT_URL = "http://127.0.0.1:9";
// Nor Refuseless's balances (refuseless.ts).
process.env.CROSSTALK_REFUSELESS_URL = "http://127.0.0.1:9";
// An API-key account's Claude models are never asked of Anthropic (its Models API) from a test hub.
process.env.CROSSTALK_ANTHROPIC_API_URL = "http://127.0.0.1:9";
process.env.CLAUDE_CONFIG_DIR = join(dir, "claude");
process.env.FAKE_CLAUDE_MAIN_DIR = process.env.CLAUDE_CONFIG_DIR;
// It keeps its conversations, one folder per sign-in, as Claude Code does.
process.env.FAKE_CLAUDE_KEEPS = "1";
process.env.CODEX_HOME = join(dir, "codex");
const nativeWeb = process.env.CT_NATIVE_TEST_WEB;
if (nativeWeb) {
  process.env.CROSSTALK_WEB_DIR = nativeWeb;
  process.env.CROSSTALK_UPDATE_URL = "http://127.0.0.1:9";
}
process.env.CROSSTALK_HOME = join(dir, "home");
mkdirSync(process.env.CROSSTALK_HOME);
process.env.CROSSTALK_WORKSPACES = join(dir, "workspaces");
const { App } = await import("../../hub/src/app");
const { startServer } = await import("../../hub/src/server");
const { registerDriver } = await import("../../hub/src/agents");
const { ClaudeDriver } = await import("../../hub/src/agents/claude");
// The phone login can run end to end against fake-claude. Only its local auth status check is needed.
const { registerProvider } = await import("../../hub/src/providers");
const { claudeProvider } = await import("../../hub/src/providers/claude");
registerProvider({ id: "claude", binNames: [], extraPaths: [], versionArgs: [], installCommand: null, checkAuth: claudeProvider.checkAuth });
const { CodexDriver } = await import("../../hub/src/agents/codex");
registerDriver("claude", (ctx) => new ClaudeDriver(ctx, join(import.meta.dir, "../../hub/test/fixtures/fake-claude")));
registerDriver("codex", (ctx) => new CodexDriver(ctx, join(import.meta.dir, "../../hub/test/fixtures/fake-codex-app")));
const statePath = join(tmpdir(), "crosstalk-browser-state-8451.json");
// Claude Duet's way in is a stand-in that says what a test has it say, and so is Duet (screenControl's /duet/…): no test
// opens anything to the internet or fetches the program for it.
const { standInDoor, standInDuet } = await import("../../hub/test/fixtures/stand-in-duet");
const door = standInDoor();
const app = new App({
  dbPath: ":memory:",
  config: { port: 8451, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 5 },
  duet: { door: { program: async () => door.program, lookup: async () => true }, jobs: { holdMs: 300 } },
});
const duet = standInDuet(() => ({ port: app.duet.port, key: app.duet.key() ?? "" }));
const statuses = (["claude", "codex", "mock"] as Provider[]).map((provider) => ({ provider, installed: true, signedIn: true, version: "test", binPath: null, account: "Browser fixture", plan: "test", authMethod: null, error: null, checkedAt: Date.now() }));
app.providers.which = (p) => p === "claude" || p === "codex" ? join(import.meta.dir, "../../hub/test/fixtures", p === "claude" ? "fake-claude" : "fake-codex-app") : null;
app.providers.list = () => statuses;
const duetModels = app.providers.models.bind(app.providers);
app.providers.models = async (provider, ...rest) => provider === "duet" ? duetModels(provider, ...rest) : ({ provider, live: true, models: [{ id: `${provider}-model`, label: `${provider} model`, isDefault: true, efforts: ["low", "high"] }] });
app.providers.refreshAll = async () => statuses as never;
app.providers.refreshUsage = async () => {};
app.providers.refresh = async (provider) => statuses.find((s) => s.provider === provider)!;
// Account creation/removal must never touch the owner's real sign-in folders.
app.providers.accountDir = (provider, account) => join(dir, "accounts", provider, account);
const actualAccounts = app.providers.accounts.bind(app.providers);
app.providers.accounts = () => [
  ...statuses.filter((s) => s.provider !== "mock").map((s) => ({ ...s, id: "default", label: "Main" })),
  ...actualAccounts().filter((a) => a.id !== "default"),
];
// The machine's screen is a small screen-sharing server of the test's own (never this Mac's real screen): the Screen
// page signs in to it through the hub. A second port lets a spec paint on it and read the clicks and keys it was sent.
const { fakeVnc } = await import("../../hub/test/fixtures/fake-vnc");
const screen = fakeVnc({ password: "screen-pw", width: 640, height: 400 });
process.env.CROSSTALK_SCREEN_PORT = String(screen.port);
screen.paint(0, 0, 640, 400, [20, 60, 140]);
screen.paint(40, 30, 200, 120, [240, 240, 240]);
let restarting = false;
let revision = 1;
const screenControl = Bun.serve({
  hostname: "127.0.0.1",
  port: 8452,
  async fetch(req) {
    const url = new URL(req.url);
    if (nativeWeb && url.pathname === "/api/test/restart" && req.method === "POST") {
      if (req.headers.has("origin") || url.hostname !== "127.0.0.1") return new Response(null, { status: 403 });
      if (restarting) return new Response(null, { status: 409 });
      const index = join(nativeWeb, "index.html");
      const html = readFileSync(index, "utf8");
      const entry = html.match(/assets\/index-[\w-]+\.js/)?.[0];
      if (!entry) throw new Error("No production bundle in the restart fixture");
      const next = "assets/index-test" + (++revision) + ".js";
      // A copied Vite entry would start React twice. The bridge chunk imports the original
      // entry by its hash, so the replacement entry must share that same module identity.
      writeFileSync(join(nativeWeb, next), 'import "./' + entry.slice("assets/".length) + '";\n');
      restarting = true;
      setTimeout(async () => {
        await server.stop(true);
        writeFileSync(index, html.replace(entry, next).replace(/<html(?: data-native-revision="\d+")?/, '<html data-native-revision="' + revision + '"'));
        await Bun.sleep(3000);
        server = startServer(app);
        restarting = false;
      }, 100);
      return Response.json({ revision }, { status: 202 });
    }
    const cors = { "access-control-allow-origin": "*" };
    if (url.pathname === "/events") {
      const events = screen.events.splice(0);
      return Response.json({ events, clients: screen.clients() }, { headers: cors });
    }
    // The entrance says how it stands ({ state, url, … }); Duet asks for something ({ tool, args }), its first word a hello.
    if (url.pathname === "/duet/door" && req.method === "POST") {
      const { state, ...more } = (await req.json()) as { state: string };
      door.says(state, more);
      return Response.json({ ok: true }, { headers: cors });
    }
    if (url.pathname === "/duet/call" && req.method === "POST") {
      const { tool, args } = (await req.json()) as { tool?: string; args?: unknown };
      return Response.json(tool === "next_job" ? await duet.next() : tool ? await duet.call(tool, args) : await duet.ask("ping"), { headers: cors });
    }
    if (url.pathname === "/paint" && req.method === "POST") {
      const b = (await req.json()) as { x: number; y: number; w: number; h: number; rgb: [number, number, number] };
      screen.paint(b.x, b.y, b.w, b.h, b.rgb);
      return Response.json({ ok: true }, { headers: cors });
    }
    return new Response("not found", { status: 404 });
  },
});
const device = (await app.auth.pair((await app.auth.createPairingCode()).code, "Browser tests", "Web"))!;
writeFileSync(statePath, JSON.stringify({ token: device.token, workspaceRoot: dir }), { mode: 0o600 });
await app.start();
let server = startServer(app);

async function close() {
  server.stop(true);
  screenControl.stop(true);
  screen.stop();
  await app.duet.shutdown();
  door.gone();
  await app.engine.shutdown();
  app.store.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(app.computers.dir, { recursive: true, force: true });
  rmSync(statePath, { force: true });
  process.exit(0);
}
process.on("SIGTERM", close);
process.on("SIGINT", close);
