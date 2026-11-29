// Pictures to look at while a texture is drawn: the app's main screens under a theme and a texture, with a made-up
// chat (a reply with code, steps, a request waiting, the status line). Not a test: it runs only when asked.
//
//   CT_LOOK=/tmp/look LOOK_TEXTURE=skeuo LOOK_THEME=charcoal npx playwright test textureLook --project=chromium-390
//
// LOOK_THEME is a preset's id (oled, charcoal, light, nebula, skeuo-grey, …); LOOK_TEXTURE one of flat, skeuo, aqua,
// glass, aero. The files are <texture>-<theme>-<width>-<screen>.png. chromium-1440 gives the wide layout.
import type { Activity, Approval, Member, Message, Room, Turn } from "@crosstalk/shared";
import { test, expect } from "./fixtures";
const HUB = "http://127.0.0.1:8451";
const OUT = process.env.CT_LOOK ?? "";
const THEME = process.env.LOOK_THEME ?? "oled";
const TEXTURE = process.env.LOOK_TEXTURE ?? "flat";
test("pictures of the main screens under a theme and a texture", async ({ page, request, token }, info) => {
  test.skip(!OUT, "Only when CT_LOOK names a folder for the pictures.");
  test.setTimeout(90_000);
  const headers = { authorization: `Bearer ${token}` };
  const room: Room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Website redesign" } })).json();
  const name = (what: string) => `${OUT}/${TEXTURE}-${THEME}-${info.project.name.replace("chromium-", "")}-${what}.png`;
  try {
    const snapshot = await (await request.get(`${HUB}/api/state`, { headers })).json();
    snapshot.hub = { ...snapshot.hub, name: "Mac mini" };
    const member: Member = snapshot.members.find((m: Member) => m.roomId === room.id);
    Object.assign(member, { status: "approval", statusDetail: "rm -rf build" });
    let seq = 0;
    const base = Date.now() - 600_000;
    const msg = (kind: "human" | "agent", text: string, extra: Partial<Message> = {}): Message => ({ id: `s-${++seq}`, seq, roomId: room.id, authorKind: kind, authorName: kind === "human" ? "Phone" : member.handle, memberId: kind === "agent" ? member.id : null, text, mentions: [], turnId: null, status: "done", createdAt: base + seq * 1000, updatedAt: base + seq * 1000, ...extra }) as Message;
    const ask = msg("human", "What would you change on the home page?");
    const plan = msg("agent", "Three things:\n\n1. Move the hero **above the fold**.\n2. Replace the carousel with plain cards.\n3. One field on the sign-up form.\n\n```ts\nexport const hero = { title: \"Ship faster\", cta: \"Start\" };\n```\n\nSee `src/pages/index.tsx` and [the brief](https://example.com/brief).", { turnId: "t1" });
    const go = msg("human", "Go ahead with it.");
    const live = msg("agent", "On it: cleaning the old build first.", { turnId: "t2", status: "streaming" });
    const turn = (id: string, patch: Partial<Turn>): Turn => ({ id, roomId: room.id, memberId: member.id, triggerMessageId: null, replyMessageId: null, hop: 0, chainId: id, origin: "human", status: "running", error: null, usage: null, createdAt: base, startedAt: Date.now() - 40_000, endedAt: null, ...patch }) as Turn;
    const step = (id: string, turnId: string, title: string, status: Activity["status"], detail = ""): Activity => ({ id, roomId: room.id, turnId, memberId: member.id, kind: "command", title, detail, status, createdAt: Date.now() - 30_000, updatedAt: Date.now() - 20_000 }) as Activity;
    const approval = { id: "ap-1", roomId: room.id, memberId: member.id, turnId: "t2", kind: "command", title: "rm -rf build", detail: "rm -rf build", status: "pending", decision: null, decidedBy: null, createdAt: Date.now() - 5000, decidedAt: null } as unknown as Approval;
    const history = { room, messages: [ask, plan, go, live], turns: [turn("t1", { status: "done", endedAt: base + 5000, triggerMessageId: ask.id, replyMessageId: plan.id }), turn("t2", { triggerMessageId: go.id, replyMessageId: live.id })], activities: [step("a1", "t1", "ls src/pages", "done", "index.tsx\nabout.tsx\n"), step("a2", "t1", "cat src/pages/index.tsx", "done"), step("b1", "t2", "npm run lint", "done"), step("b2", "t2", "npm test", "error", "1 failed\n")], approvals: [approval], tasks: {}, totals: null, hasMore: false };
    await page.routeWebSocket("**/api/ws?**", (ws) => { ws.onMessage((d) => { if (JSON.parse(String(d)).t === "ping") ws.send(JSON.stringify({ t: "pong" })); }); });
    await page.route("**/api/state", (r) => r.fulfill({ json: snapshot }));
    await page.route(`**/api/rooms/${room.id}/history**`, (r) => r.fulfill({ json: history }));
    await page.addInitScript(([theme, texture]) => localStorage.setItem("crosstalk.theme.v1", JSON.stringify({ v: 1, theme, texture })), [THEME, TEXTURE]);
    const shot = async (what: string) => { await page.waitForTimeout(700); await page.screenshot({ path: name(what) }); };
    await page.goto(`/#/room/${room.id}`);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await shot("chat");
    // The first reply's steps opened, and its row of actions.
    await page.locator(".messages .activity > summary").first().click();
    await page.locator('[data-mid="s-2"] p').first().click();
    await page.locator(".messages").evaluate((el) => (el.scrollTop = 0));
    await shot("chat-top");
    await page.getByRole("button", { name: "Chat settings", exact: true }).click();
    await shot("chat-settings");
    await page.keyboard.press("Escape");
    if (info.project.name.endsWith("390")) {
      await page.getByRole("button", { name: "Show chats", exact: true }).click();
      await shot("chats");
      await page.keyboard.press("Escape");
    }
    await page.goto("/#/");
    await shot("home");
    await page.goto("/#/settings");
    await shot("settings");
    await page.goto("/#/settings/device");
    await shot("device");
    await page.locator("#display").scrollIntoViewIfNeeded();
    await shot("device-2");
    await page.goto("/#/settings/usage");
    await shot("usage");
    await page.goto("/#/settings/accounts");
    await shot("accounts");
  } finally {
    await request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
  }
});
