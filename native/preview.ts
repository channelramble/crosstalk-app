// A preview is served on loopback from a disposable home. No agent, provider or user sign-in is needed.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { Provider } from "@crosstalk/shared";

const scratch = tmpdir();
if (!process.env.CT_NATIVE_PREVIEW || resolve(process.env.CT_NATIVE_PREVIEW) !== resolve(scratch)) throw Error("Start this with native/test_hub.py.");
const home = mkdtempSync(join(scratch, "ct-fixture-"));
const assets = join(home, "web");
cpSync(join(import.meta.dir, "../web/dist"), assets, { recursive: true });
for (const key of Object.keys(process.env)) if (/^(CROSSTALK_|CLAUDE|CODEX_|ANTHROPIC_|OPENAI_|GOOGLE_|GEMINI_)/.test(key)) delete process.env[key];
for (const key of ["GITHUB_API","HF_URL","OLLAMA_REGISTRY","PRICES_URL","FEATHERLESS_URL","NANOGPT_URL","REFUSELESS_URL","ANTHROPIC_API_URL"]) {
  process.env["CROSSTALK_" + key] = "http://127.0.0.1:9";
}
Object.assign(process.env, {
  CROSSTALK_UPDATE_URL: "http://127.0.0.1:9", CROSSTALK_HOME: home, CROSSTALK_WORKSPACES: join(home, "projects"), CROSSTALK_WEB_DIR: assets,
  CROSSTALK_TAILSCALE_BIN: join(home,"no-tailscale"), CROSSTALK_TAILSCALE_APP_DIR: join(home,"no-app"),
  CROSSTALK_TEST_FREE_GB: "200", CROSSTALK_LOCAL_SERVER_PORTS: "", CROSSTALK_LOCAL_PROGRAMS: "",
  CLAUDE_CONFIG_DIR: join(home,"claude"), CODEX_HOME: join(home,"codex"),
});
const { App } = await import("../hub/src/app");
const { startServer } = await import("../hub/src/server");
const port = process.platform === "darwin" ? 18451 : 8451;
const app = new App({ dbPath: ":memory:", config: { host: "127.0.0.1", port, publicUrl: null, workspaceRoot: home, maxHopsDefault: 5 } });
app.machineName = () => "Studio";
const info = app.hubInfo.bind(app);
app.hubInfo = () => ({ ...info(), hostname: "studio", workspaceRoot: "Projects" });
const now = Date.now();
const services = (["claude","codex"] as Provider[]).map(provider => ({ provider, installed: true, signedIn: true, version: "1", binPath: null,
  account: "Studio", plan: "Standard", authMethod: null, error: null, checkedAt: now }));
app.providers.which = () => null;
app.providers.list = () => services;
app.providers.accounts = () => services.map(s => ({ ...s, id: "default", label: "Main" }));
app.providers.refreshAll = async () => services as never;
app.providers.refreshUsage = async () => {};
app.providers.refresh = async provider => services.find(s => s.provider === provider)!;
app.providers.models = async provider => ({ provider, live: true, models: [{ id: "default", label: "Default", isDefault: true, efforts: ["low","high"] }] });
await app.start();

let garden = "";
const stories = [
  ["Garden planner", 1, "Can you make a planting calendar for the balcony?", "I grouped the herbs by how much sun they need. Put **basil and thyme** on the sunny rail and keep the parsley in partial shade.\n\nThe first reminder will be a week before the last frost.\n\n```js\nconst sow = addDays(lastFrost, -7)\ncalendar.add(sow, 'Plant basil')\n```\n\nI can save the calendar as an importable file."],
  ["Weekend by the lake", 4, "Which walks have a view of the water?", "The south loop follows the shore for two miles."],
  ["Lemon tart", 28, "Scale the recipe to six servings.", "Use three lemons and a 20 cm tin."],
  ["Kitchen shelves", 96, "Can the jars fit on two shelves?", "Two 80 cm shelves leave room for four more jars."],
  ["Night train to the coast", 360, "What should I pack for the overnight train?", "Bring a light blanket, water and earplugs."],
  ["Tomato seedlings", 1440, "When should I thin the seedlings?", "Once they have their first true leaves."],
  ["Picnic shopping list", 2890, "Make a shopping list for Saturday.", "Bread, tomatoes, olives and a small watermelon."],
  ["Wildflower journal", 4350, "Group the flowers by season.", "The poppies and cornflowers bloom in early summer."],
  ["Family recipes", 6240, "Organize the recipe cards.", "I grouped them into mains, breads and desserts."],
  ["Trail map", 8700, "Find the shortest loop.", "The meadow trail is a gentle walk."],
] as const;
for (const [i, [name, age, question, answer]] of stories.entries()) {
  const provider = i % 2 ? "claude" : "codex";
  const room = app.chats.create({ provider, name, permissionMode: "ask" });
  const member = app.chats.member(room.id)!;
  const at = now - age * 60000;
  for (const agent of [false, true]) {
    const when = agent ? at : at - 60000;
    app.store.insertMessage({ id: "m_" + i + (agent ? "_a" : "_q"), roomId: room.id, authorKind: agent ? "agent" : "human",
      memberId: agent ? member.id : null, authorName: agent ? member.handle : "You", text: agent ? answer : question,
      mentions: [], turnId: null, status: "done", createdAt: when, updatedAt: when });
  }
  app.store.touchRoom(room.id, at);
  app.store.noteReply(room.id, at);
  if (i !== 4) app.store.markRead(room.id, at);
  if (i === 2) app.store.setPin(room.id, { at, order: 1 });
  if (i === 1) app.store.updateMember(member.id, { status: "working", statusDetail: "Comparing walking routes" });
  if (!i) {
    garden = room.id;
    app.store.updateMember(member.id, { status: "approval" });
    app.store.insertApproval({ id: "ap_calendar", roomId: room.id, memberId: member.id, turnId: null, kind: "file_change",
      title: "Save planting-calendar.ics", detail: "", status: "pending", decision: null, decidedBy: null, createdAt: at + 5000, decidedAt: null, always: null });
  }
}
if (process.env.CT_NATIVE_SPEED === "1") {
  // Same disposable workload for a browser and every native renderer.
  for (let i = stories.length; i < 300; i++) {
    const room = app.chats.create({provider: "codex", name: "Garden plot " + i});
    app.store.touchRoom(room.id, now - (i+60) * 60000);
  }
  const member = app.chats.member(garden)!;
  for (let i = 0; i < 200; i++) {
    const when = now - (400-i)*60000;
    app.store.insertMessage({ id: "history_" + i, roomId: garden, authorKind: "agent", memberId: member.id,
      authorName: member.handle, text: "Plot " + i + ". **Garden journal**\n\n" + "Water in the morning. ".repeat(20),
      mentions: [], turnId: null, status: "done", createdAt: when, updatedAt: when });
  }
  let text = "Today's planting notes";
  app.store.insertMessage({id:"running",roomId:garden,authorKind:"agent",memberId:member.id,authorName:member.handle,
    text, mentions:[],turnId:null,status:"streaming",createdAt:now,updatedAt:now});
  setInterval(() => {
    const delta = " · sage";
    const offset = text.length;
    text += delta;
    app.store.updateMessage("running",{ text });
    app.bus.emit({ t:"message.delta", messageId:"running", roomId:garden, delta, offset });
  }, 200).unref();
}
// Add the test controller exclusively to this copy of the production page. The hub's content policy is unchanged.
const page = join(assets,"index.html");
writeFileSync(join(assets, "preview.js"), "window.ctGarden=" + JSON.stringify(garden) + ";\n" + readFileSync(join(import.meta.dir, "preview.js"), "utf8"));
writeFileSync(page, readFileSync(page, "utf8").replace("</head>", '<script defer src="/preview.js"></script></head>'));
const device = await app.auth.pair((await app.auth.createPairingCode()).code, "Studio", "Web");
writeFileSync(join(scratch, `crosstalk-browser-state-${port}.json`), JSON.stringify({ token: device!.token, workspaceRoot: home }), { mode: 0o600 });
const server = startServer(app);
process.on("SIGTERM", async () => { server.stop(true); await app.shutdown(); process.exit(0); });
