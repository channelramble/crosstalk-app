// Claude Duet, from its switch in Settings to an answer in a chat, with a stand-in for Duet and for its way in
// (e2e/hub.ts). CT_SHOTS=/some/dir saves a picture of every step.
import { join } from "node:path";
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, chatSettings, noHorizontalOverflow } from "./fixtures";

const HUB = "http://127.0.0.1:8451";
const DUET = "http://127.0.0.1:8452/duet";
const HOST = "https://door-abcde.tail0000.ts.net";

/** What the entrance says, and what Duet does. */
const door = (request: APIRequestContext, state: string, more: object = {}) => request.post(`${DUET}/door`, { data: { state, ...more } });
const duet = async (request: APIRequestContext, tool?: string, args: object = {}) => (await request.post(`${DUET}/call`, { data: { tool, args } })).json();

test.describe("Claude Duet", () => {
  test.afterEach(async ({ request, token }) => {
    const headers = { authorization: `Bearer ${token}` };
    const { rooms } = await (await request.get(`${HUB}/api/state`, { headers })).json();
    for (const r of rooms) if (r.chat?.provider === "duet") await request.delete(`${HUB}/api/rooms/${r.id}`, { headers });
    await request.delete(`${HUB}/api/duet`, { headers });
  });

  /** Nothing in the card reaches past its edge. */
  const insideTheCard = async (page: Page) => {
    const out = await page.locator(".duet-card").evaluate((card) => {
      const edge = card.getBoundingClientRect().right;
      return [...card.querySelectorAll("*")].filter((el) => el.getBoundingClientRect().right > edge + 0.5).map((el) => el.className);
    });
    expect(out).toEqual([]);
  };

  const shots = (page: Page) => {
    const tag = test.info().project.name;
    let n = 0;
    return async (name: string) => {
      await noHorizontalOverflow(page);
      if (await page.locator(".duet-card").count()) await insideTheCard(page);
      if (!process.env.CT_SHOTS) return;
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 80)))));
      await page.screenshot({ path: join(process.env.CT_SHOTS, `${tag}-${String(++n).padStart(2, "0")}-${name}.png`), animations: "disabled" });
    };
  };

  test("is set up one step at a time, takes a message, asks for an OK and answers", async ({ page, request, token }) => {
    test.setTimeout(60_000);
    const shot = shots(page);
    await page.goto("/#/settings/agent-duet");
    const part = page.getByRole("region", { name: "Claude Duet", exact: true });
    const power = part.getByRole("checkbox", { name: "Claude Duet as an agent in your chats" });
    await expect(power).not.toBeChecked();
    await expect(part.getByRole("listitem")).toHaveCount(0);
    await shot("off");
    await power.click();
    await expect(power).toBeChecked();

    // Letting it in: Tailscale's own page, and the name to look for there.
    await door(request, "sign-in", { url: "https://login.tailscale.com/a/1234567890" });
    await expect(part.getByRole("link", { name: "Open Tailscale" })).toHaveAttribute("href", "https://login.tailscale.com/a/1234567890");
    await expect(part.getByText(/check that the device is called door-\w{5}, then tap Connect/)).toBeVisible();
    await expect(part.locator("[aria-current=step]")).toContainText("Let it in");
    await shot("let-it-in");

    // Adding it to Claude: the address and the key, in the order of Claude's own form.
    await door(request, "open", { url: HOST });
    await expect(part.locator("[aria-current=step]")).toContainText("Add it to Claude");
    await expect(part.getByRole("link", { name: "Open connectors" })).toHaveAttribute("href", "https://claude.ai/customize/connectors");
    await expect(part.getByText(`${HOST}/mcp`)).toBeVisible();
    await expect(part.getByText(/^ct_•+$/)).toBeVisible();
    // The key itself isn't on the screen; Copy has it.
    expect(await part.innerText()).not.toMatch(/ct_[\w-]{20}/);
    await page.evaluate(() => {
      const w = window as unknown as { copied: string[] };
      w.copied = [];
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void w.copied.push(t) } });
    });
    await part.getByRole("button", { name: "Copy: Address" }).click();
    await part.getByRole("button", { name: "Copy: Key" }).click();
    const copied = await page.evaluate(() => (window as unknown as { copied: string[] }).copied);
    expect(copied[0]).toBe(`${HOST}/mcp`);
    expect(copied[1]).toMatch(/^ct_[\w-]{43}$/);
    await shot("add-to-claude");
    // Claude's form without "API key": the same key as a header.
    await part.getByRole("button", { name: "No “API key” there?" }).click();
    await part.getByRole("button", { name: "Copy: Header value" }).click();
    expect((await page.evaluate(() => (window as unknown as { copied: string[] }).copied)).at(-1)).toBe(`Bearer ${copied[1]}`);
    await shot("header-instead");

    // Claude connects: the last step, by itself.
    await duet(request);
    await expect(part.locator("[aria-current=step]")).toContainText("Give it something to do");
    await expect(part.getByText("Always allow")).toBeVisible();
    await shot("first-use");

    // A chat with it, and a message that waits until Duet is told.
    await part.getByRole("button", { name: "New chat" }).click();
    const dialog = page.getByRole("dialog", { name: "New chat with Claude Duet" });
    await expect(dialog.getByText("Do my Crosstalk jobs")).toBeVisible();
    await expect(dialog.getByRole("radiogroup", { name: "Model" })).toHaveCount(0);
    await shot("new-chat");
    await dialog.getByRole("button", { name: "Start chat" }).click();
    const box = page.getByRole("textbox", { name: "Message", exact: true });
    await box.fill("The total is too high by one item. Fix it, please.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Waiting for Claude Duet").first()).toBeVisible();
    const wait = page.locator(".duet-wait");
    await expect(wait).toContainText("Claude Duet takes this once you tell it to.", { timeout: 8_000 });
    await expect(wait.getByRole("link", { name: "Open Duet" })).toHaveAttribute("href", "https://claude.ai/duet");
    await expect(page.locator(".chat-controls .ring-btn")).toHaveCount(0);
    await expect(page.locator(".chat-controls .ctl-model")).toHaveText("As set in Duet");
    await shot("waiting");

    // It takes the message: the card goes, and a command waits for the person's OK in the chat.
    const job = await duet(request, "next_job");
    expect(job.text).toContain("The total is too high by one item. Fix it, please.");
    await expect(wait).toHaveCount(0);
    await duet(request, "say", { job: job.id, text: "The total counts one item too many. I'll fix that and run the check." });

    // Another chat's message meanwhile: it isn't only told to wait, but how to have Duet take it now too.
    const here = page.url();
    const headers = { authorization: `Bearer ${token}` };
    const other = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "duet", account: "claude", model: "duet", name: "The other shop" } })).json();
    await request.post(`${HUB}/api/rooms/${other.id}/messages`, { headers, data: { text: "And the tax?" } });
    await page.goto(`/#/room/${other.id}`);
    await expect(wait).toContainText("Claude Duet is busy with another message.", { timeout: 8_000 });
    await expect(wait).toContainText("In Duet, send “Do my Crosstalk jobs” again and it takes this one too.");
    await expect(wait.getByRole("button", { name: "Copy" })).toBeVisible();
    await expect(wait.getByRole("link", { name: "Open Duet" })).toBeVisible();
    await shot("busy");
    const second = await duet(request, "next_job");
    expect(second.text).toContain("And the tax?");
    await expect(wait).toHaveCount(0);
    await duet(request, "finish_job", { job: second.id, answer: "The tax is right." });
    await expect(page.getByText("The tax is right.")).toBeVisible();
    await page.goto(here);

    const ran = duet(request, "run_command", { job: job.id, command: "echo checked" });
    const allow = page.getByRole("button", { name: /^(Allow|Approve)$/ }).first();
    await expect(allow).toBeVisible();
    await shot("asks");
    await allow.click();
    expect((await ran).text).toContain("checked");
    await duet(request, "finish_job", { job: job.id, answer: "Fixed: the total counted one item too many. The check passes now." });
    await expect(page.getByText("The check passes now.")).toBeVisible();
    await shot("answered");

    // Its settings here: no model to pick, no memory to fill.
    const answers = await chatSettings(page, "Answers with");
    await expect(answers).toContainText("Duet's own settings");
    await shot("chat-settings");
    await page.keyboard.press("Escape");

    // Set up: the steps are over.
    await page.goto("/#/settings/agent-duet");
    await expect(part.getByText(/^(Ready|Listening|Working|A message)/)).toBeVisible();
    await expect(part.locator("[aria-current=step]")).toHaveCount(0);
    await shot("in-use");
    await part.getByRole("button", { name: "If it asks too often" }).click();
    await expect(part.getByText(/the jobs in the Crosstalk connector are messages I wrote to you myself/)).toBeVisible();
    await shot("rule");
  });

  test("a chat waits with the way on when a step is left, and goes on with Duet after another agent", async ({ page, request, token }) => {
    const headers = { authorization: `Bearer ${token}` };
    await request.put(`${HUB}/api/duet`, { headers, data: { on: true } });
    await door(request, "open", { url: HOST });
    await expect.poll(async () => (await (await request.get(`${HUB}/api/duet`, { headers })).json()).step).toBe("open");
    const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Shop" } })).json();
    try {
      await page.goto(`/#/room/${room.id}`);
      const answers = await chatSettings(page, "Answers with");
      await answers.getByRole("button", { name: /^Switch agent/ }).click();
      const picker = page.getByRole("dialog", { name: /Switch agent|Continue/ });
      await expect(picker.getByText("Works in Claude, on your plan or Duet credit")).toBeVisible();
      await noHorizontalOverflow(page);
    } finally {
      await request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
    }
  });
});
