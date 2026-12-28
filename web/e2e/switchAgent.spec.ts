import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, chatSettings, closeChatSettings, noHorizontalOverflow, pickModel, pickPermission } from "./fixtures";

const hub = "http://127.0.0.1:8451";

/** A chat with one answer in it, and Switch agent open on it. */
async function openSwitch(page: Page, request: APIRequestContext, token: string) {
  const room = await (await request.post(`${hub}/api/chats`, { headers: { authorization: `Bearer ${token}` }, data: { provider: "claude", name: "Weekend trip" } })).json();
  await page.goto(`/#/room/${room.id}`);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Plan a weekend in Ghent.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".msg.agent").first()).toContainText("Done.");
  await (await chatSettings(page, "Answers with")).getByRole("button", { name: /^Switch agent/ }).click();
  return page.getByRole("dialog", { name: "Switch agent", exact: true });
}

test("hide a request, reach a usage limit, and let Codex continue in place", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const room = await (await request.post(`${hub}/api/chats`, { headers, data: { provider: "claude", name: "Build an importer" } })).json();
  await page.goto(`/#/room/${room.id}`);
  const send = async (text: string) => {
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
  };
  await send("Check the private notes first.");
  await expect(page.locator(".msg.agent").first()).toContainText("Done.");
  const first = page.locator(".your-msg").filter({ has: page.locator(".msg.human") }).first();
  await first.locator(".bubble").click();
  await first.getByRole("button", { name: "Hide from other models" }).click();
  await expect(page.locator(".msg-hidden")).toHaveCount(2);
  await first.getByRole("button", { name: "Edit" }).click();
  await expect(page.locator(".edit-note")).toContainText("The new version stays hidden from other models, and so does its answer.");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await first.locator(".bubble").click();
  await send("Finish the importer and run the tests. PLAN_LIMIT");
  const change = page.getByRole("button", { name: "Switch agent", exact: true });
  await expect(change).toBeVisible();
  await noHorizontalOverflow(page);
  // The three ways on stand in one row on a phone, each a finger high.
  const size = page.viewportSize()!;
  for (const width of [390, 393]) {
    await page.setViewportSize({ width, height: 844 });
    // Coming from a computer's width, the list beside the chat goes a moment later.
    await expect(async () => {
      const ways = await page.locator(".limit-wait button").evaluateAll((all) => all.map((b) => b.getBoundingClientRect()).map((r) => ({ top: Math.round(r.top), height: r.height })));
      expect(ways).toHaveLength(3);
      expect(new Set(ways.map((w) => w.top)).size).toBe(1);
      for (const w of ways) expect(w.height).toBeGreaterThanOrEqual(44);
    }).toPass({ timeout: 5_000 });
  }
  await page.setViewportSize(size);
  await change.click();
  const picker = page.getByRole("dialog", { name: "Switch agent", exact: true });
  await picker.getByRole("button", { name: /Codex/ }).click();
  const plan = page.getByRole("dialog", { name: "Switch to Codex?", exact: true });
  await expect(plan).toContainText("Codex is told this chat so far: 2 messages.");
  await expect(plan).toContainText("The 2 messages hidden here stay hidden from it.");
  await expect(plan).toContainText("From here on, this chat goes to OpenAI.");
  await expect(plan.getByRole("checkbox", { name: "Carry on right away" })).toBeChecked();
  await noHorizontalOverflow(page);
  if (process.env.CT_SHOTS && page.viewportSize()?.width === 390) await page.screenshot({ path: `${process.env.CT_SHOTS}/switch-confirm.png`, animations: "disabled" });
  await plan.getByRole("button", { name: "Switch and carry on", exact: true }).click();
  await expect(plan).toHaveCount(0);
  await expect(page.locator(".msg.agent").last()).toContainText("Done.");
  await expect(page.locator(".msg.agent .vendor").last()).toHaveText("Codex");
  await expect(page.locator(".msg.agent .vendor").first()).toHaveText("Claude Code");
  await expect(page).toHaveURL(new RegExp(room.id));
  await page.reload();
  await expect(page.locator(".msg-hidden")).toHaveCount(2);
  await noHorizontalOverflow(page);
  if (process.env.CT_SHOTS && page.viewportSize()?.width === 390) await page.screenshot({ path: `${process.env.CT_SHOTS}/switch-chat.png`, animations: "disabled" });
  // Crosstalk's own line about the switch is nobody's message: there's nothing to hide.
  const line = page.locator(".agent-reply").filter({ has: page.locator(".msg.system") }).last();
  await line.getByText(/^Switched from Claude Code/).click();
  await expect(line.getByRole("button", { name: "Hide from other models" })).toHaveCount(0);
  await first.locator(".bubble").click();
  await first.getByRole("button", { name: "Show to other models" }).click();
  await expect(page.locator(".msg-hidden")).toHaveCount(0);
  const settings = await chatSettings(page, "Answers with");
  await settings.getByRole("button", { name: /^Switch agent/ }).click();
  await picker.getByRole("button", { name: /Claude Code/ }).click();
  await page.getByRole("button", { name: "Switch", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".msg.system").last()).toContainText("to Claude Code");
});

test("another model starts a new conversation without the reply that was hidden", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const room = await (await request.post(`${hub}/api/chats`, { headers, data: { provider: "claude", name: "Import columns" } })).json();
  await page.route("**/api/providers/claude/models**", (r) => r.fulfill({ json: {
    provider: "claude", live: true, models: [
      { id: "claude-test", label: "First model", isDefault: true, efforts: ["high"] },
      { id: "claude-other", label: "Second model", isDefault: false, efforts: ["low"] },
    ],
  } }));
  await page.goto(`/#/room/${room.id}`);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Review these columns");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const reply = page.locator(".agent-reply").first();
  await expect(reply).toContainText("Done.");
  await reply.getByText(/Looking at the files/).click();
  await reply.getByRole("button", { name: "Hide from other models" }).click();
  await expect(page.locator(".msg-hidden")).toHaveCount(1);
  await pickModel(await chatSettings(page, "Answers with"), "Second model");
  const confirm = page.getByRole("dialog", { name: "Change the model?" });
  await expect(confirm).toContainText("Something here is hidden from other models, so Claude Code starts a new conversation on Second model.");
  await expect(confirm).toContainText("The message hidden here stays hidden from it.");
  await noHorizontalOverflow(page);
  await confirm.getByRole("button", { name: "Change model", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".ctl-model")).toContainText("Second model");
});

test("when what goes along can't be looked up, the dialog says so and asks again, on a tap and by itself", async ({ page, request, token }) => {
  let down = true;
  await page.route("**/api/members/*/switch?**", (r) => (down ? r.fulfill({ status: 500, json: { error: "The machine is busy." } }) : r.continue()));
  const picker = await openSwitch(page, request, token);
  await picker.getByRole("button", { name: /^Codex/ }).click();
  const plan = page.getByRole("dialog", { name: "Switch to Codex?", exact: true });
  const problem = plan.getByRole("alert");
  const go = plan.getByRole("button", { name: "Switch", exact: true });
  await expect(problem).toHaveText("Couldn't look up what goes along. The machine is busy.");
  await expect(go).toBeDisabled();
  await noHorizontalOverflow(page);
  if (process.env.CT_SHOTS && page.viewportSize()?.width === 390) await page.screenshot({ path: `${process.env.CT_SHOTS}/switch-no-preview.png`, animations: "disabled" });
  // Asked again and still down: it says so again, and the keyboard keeps its place.
  const again = plan.getByRole("button", { name: "Try again", exact: true });
  await again.press("Enter");
  await expect(plan.getByRole("button", { name: "Trying…", exact: true })).toBeFocused();
  await expect(again).toBeFocused();
  down = false;
  await again.press("Enter");
  await expect(go).toBeEnabled();
  await expect(problem).toHaveCount(0);
  await expect(plan).toContainText("Codex is told this chat so far: 2 messages");

  // With nobody tapping anything.
  await plan.getByRole("button", { name: "Back", exact: true }).click();
  down = true;
  await picker.getByRole("button", { name: /^Codex/ }).click();
  await expect(problem).toBeVisible();
  down = false;
  await expect(go).toBeEnabled({ timeout: 15_000 });
});

test("with a keyboard, each step says where it is, Change goes to the models, and a switch that fails can be tried again", async ({ page, request, token }) => {
  const picker = await openSwitch(page, request, token);
  await picker.getByRole("button", { name: /^Codex/ }).press("Enter");
  const plan = page.getByRole("dialog", { name: "Switch to Codex?", exact: true });
  const model = plan.locator(".cs-part-title", { hasText: /^Model$/ });
  await expect(plan.getByRole("heading", { name: "Switch to Codex?", exact: true })).toBeFocused();
  await expect(model).toHaveCount(1);
  await plan.getByRole("button", { name: "Change the model or effort", exact: true }).press("Enter");
  await expect(plan.locator('[role="menuitemradio"][aria-checked="true"]')).toBeFocused();
  // One heading and one name for it, now that they're picked from.
  await expect(model).toHaveCount(1);
  await expect(plan.locator(".sw-model-name")).toHaveCount(0);
  await page.route("**/api/members/*/switch", (r) => r.fulfill({ status: 500, json: { error: "The machine is busy." } }));
  const go = plan.getByRole("button", { name: "Switch", exact: true });
  await go.press("Enter");
  await expect(plan.getByRole("alert")).toHaveText("The machine is busy.");
  await expect(go).toBeFocused();
  await expect(go).toBeEnabled();
  await plan.getByRole("button", { name: "Back", exact: true }).press("Enter");
  await expect(picker.getByRole("heading", { name: "Switch agent", exact: true })).toBeFocused();
});

test("with a keyboard, Hide and Bookmark leave you where you were", async ({ page, request, token }) => {
  const picker = await openSwitch(page, request, token);
  await picker.getByRole("button", { name: "Cancel", exact: true }).click();
  await closeChatSettings(page);
  const reply = page.locator(".agent-reply").first();
  const hide = reply.getByRole("button", { name: "Hide from other models", exact: true });
  await reply.getByText(/Looking at the files/).click();
  await hide.press("Enter");
  await expect(reply.getByRole("button", { name: "Show to other models", exact: true })).toBeFocused();
  await expect(page.locator(".toast")).toContainText("Hidden from other models. Only the model that wrote it keeps it.");
  await reply.getByRole("button", { name: "Show to other models", exact: true }).press("Enter");
  await expect(hide).toBeFocused();
  const bookmark = reply.getByRole("button", { name: /^Bookmark/ });
  await bookmark.press("Enter");
  await expect(bookmark).toHaveText("Bookmarked");
  await expect(bookmark).toBeFocused();
  await bookmark.press("Enter");
  await expect(bookmark).toHaveText("Bookmark");
});

test("how much of a limit is used keeps its bar and one line on the narrowest phone", async ({ page, request, token }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.route("**/api/state", async (r) => {
    const state = await (await r.fetch()).json();
    const windows = [{ label: "Weekly", usedPercent: 35, resetsAt: Date.now() + 2.5 * 3600_000 }];
    await r.fulfill({ json: { ...state, usage: [{ provider: "codex", accountId: "default", account: "person@example.com", plan: "Test plan", windows, credits: null, note: null, updatedAt: Date.now() }] } });
  });
  const picker = await openSwitch(page, request, token);
  const line = picker.getByRole("button", { name: /^Codex/ }).locator(".usage-line");
  await expect(line).toContainText(/35% · 2 h (29|30) min/);
  expect((await line.locator(".meter").boundingBox())!.width).toBeGreaterThanOrEqual(24);
  expect((await line.boundingBox())!.height).toBeLessThan(24);
  await noHorizontalOverflow(page);
});

test("Codex auto-accept is off by default, survives reload, and resets when leaving Full access", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const room = await (await request.post(`${hub}/api/chats`, { headers, data: { provider: "codex", name: "Importer tests", permissionMode: "full" } })).json();
  await page.goto(`/#/room/${room.id}`);
  const may = await chatSettings(page, "May do");
  const toggle = may.locator('label.switch[aria-label="Auto-accept commands"]');
  const input = toggle.locator("input");
  await expect(input).not.toBeChecked();
  await toggle.click();
  await expect(input).toBeChecked();
  await expect.poll(async () => {
    const state = await (await request.get(`${hub}/api/state`, { headers })).json();
    return state.members.find((m: { roomId: string }) => m.roomId === room.id)?.autoAcceptCommands;
  }).toBe(true);
  await page.reload();
  await chatSettings(page, "May do");
  await expect(input).toBeChecked();
  await expect(may).toContainText("Auto-accept commands stays off in new chats.");
  await toggle.scrollIntoViewIfNeeded();
  await noHorizontalOverflow(page);
  if (process.env.CT_SHOTS && page.viewportSize()?.width === 390) await page.screenshot({ path: `${process.env.CT_SHOTS}/auto-accept.png`, animations: "disabled" });
  await closeChatSettings(page);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("ASK_RUN:make");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".msg.agent").last()).toContainText("Decision: accept");
  await chatSettings(page, "May do");
  await pickPermission(may, "auto");
  await expect(toggle).toHaveCount(0);
  await pickPermission(may, "full");
  await page.getByRole("button", { name: "Give full access", exact: true }).click();
  await expect(toggle).toBeVisible();
  await expect(input).not.toBeChecked();
});
