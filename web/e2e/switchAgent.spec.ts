import { test, expect, chatSettings, closeChatSettings, noHorizontalOverflow, pickModel, pickPermission } from "./fixtures";

const hub = "http://127.0.0.1:8451";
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
  await first.locator(".bubble").click();
  await send("Finish the importer and run the tests. PLAN_LIMIT");
  const change = page.getByRole("button", { name: "Switch agent", exact: true });
  await expect(change).toBeVisible();
  await noHorizontalOverflow(page);
  await change.click();
  const picker = page.getByRole("dialog", { name: "Switch agent", exact: true });
  await picker.getByRole("button", { name: /Codex/ }).click();
  const plan = page.getByRole("dialog", { name: "Switch to Codex?", exact: true });
  await expect(plan).toContainText("2 hidden messages");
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

test("changing models after hiding one reply asks for a fresh, filtered session", async ({ page, request, token }) => {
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
  await expect(confirm).toContainText("1 hidden message stays out");
  await expect(confirm).toContainText("Second model");
  await noHorizontalOverflow(page);
  await confirm.getByRole("button", { name: "Change model", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".ctl-model")).toContainText("Second model");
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
