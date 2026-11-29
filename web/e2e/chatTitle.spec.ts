import type { Page } from "@playwright/test";
import { test, expect, noHorizontalOverflow } from "./fixtures";

const HUB = "http://127.0.0.1:8451";
const nameOnHub = async (request: import("@playwright/test").APIRequestContext, token: string, id: string) =>
  ((await (await request.get(`${HUB}/api/state`, { headers: { authorization: `Bearer ${token}` } })).json()).rooms as { id: string; name: string }[]).find((r) => r.id === id)?.name;
const barHeight = (page: Page) => page.locator(".main > .topbar").evaluate((el) => Math.round(el.getBoundingClientRect().height * 10) / 10);

test("a chat's name is changed where it's shown: a tap on it, type, Enter; Escape puts it back, and leaving the box saves", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "New chat" } })).json();
  try {
    await page.goto(`/#/room/${room.id}`);
    const title = page.getByRole("heading", { level: 1, name: "New chat" });
    await expect(title).toBeVisible();
    const before = await barHeight(page);
    // The name is a button that says what a tap does.
    // (In the chat's own bar: a wide window has the chats list's New chat button beside it.)
    const name = page.locator(".main > .topbar").getByRole("button", { name: "New chat", exact: true });
    await expect(name).toHaveAttribute("title", "Rename this chat");
    await name.click();
    const box = page.getByRole("textbox", { name: "Chat name", exact: true });
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("New chat");
    // All of it selected: typing replaces it.
    expect(await box.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 8]);
    // Nothing in the bar moved to make room for the box.
    expect(await barHeight(page)).toBe(before);
    await noHorizontalOverflow(page);
    await page.keyboard.type("  Fix the login race  ");
    await page.keyboard.press("Enter");
    // At once in the bar, and the machine has it (spaces at its ends dropped).
    await expect(page.getByRole("heading", { level: 1, name: "Fix the login race" })).toBeVisible();
    await expect(box).toHaveCount(0);
    await expect.poll(() => nameOnHub(request, token, room.id)).toBe("Fix the login race");
    expect(await barHeight(page)).toBe(before);
    // A keyboard is back on the name.
    await expect(page.getByRole("button", { name: "Fix the login race", exact: true })).toBeFocused();

    // Escape: as it was, and nothing is sent.
    await page.getByRole("button", { name: "Fix the login race", exact: true }).click();
    await page.keyboard.type("Something else");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { level: 1, name: "Fix the login race" })).toBeVisible();
    await expect(box).toHaveCount(0);
    // An empty box is no name: it stays as it was.
    await page.getByRole("button", { name: "Fix the login race", exact: true }).click();
    await page.keyboard.press("Backspace");
    await expect(box).toHaveValue("");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "Fix the login race" })).toBeVisible();
    expect(await nameOnHub(request, token, room.id)).toBe("Fix the login race");

    // Leaving the box (a tap on the message box) saves what was typed.
    await page.getByRole("button", { name: "Fix the login race", exact: true }).click();
    await page.keyboard.type("Login race, fixed");
    await page.getByRole("textbox", { name: "Message", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Login race, fixed" })).toBeVisible();
    await expect.poll(() => nameOnHub(request, token, room.id)).toBe("Login race, fixed");
    // The chats list has it too.
    const list = page.getByRole("complementary", { name: "Chats", exact: true });
    if (!(await list.isVisible())) await page.getByRole("button", { name: "Show chats", exact: true }).click();
    await expect(list.getByText("Login race, fixed", { exact: true })).toBeVisible();
  } finally {
    await request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
  }
});

test("a long name is cut short in the bar and typed whole in the box; a rename the machine refuses is said, and the name stays", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const long = "A chat with a very long name that can't fit in the bar of a phone at all";
  const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: long } })).json();
  try {
    await page.goto(`/#/room/${room.id}`);
    const name = page.getByRole("button", { name: long, exact: true });
    await expect(name).toBeVisible();
    await noHorizontalOverflow(page);
    await name.click();
    const box = page.getByRole("textbox", { name: "Chat name", exact: true });
    await expect(box).toHaveValue(long);
    await noHorizontalOverflow(page);
    // The machine can't take it: said in plain words, and the bar shows the name the chat still has.
    await page.route(`**/api/rooms/${room.id}`, (route) => (route.request().method() === "PATCH" ? route.fulfill({ status: 500, json: { error: "The disk is full." } }) : route.fallback()));
    await page.keyboard.type("Renamed");
    await page.keyboard.press("Enter");
    await expect(page.getByText("Couldn't rename this chat: The disk is full.")).toBeVisible();
    await expect(page.getByRole("button", { name: long, exact: true })).toBeVisible();
  } finally {
    await request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
  }
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("with navigation at the bottom, the bar stays above the keyboard while the chat's name is typed in it", async ({ page, request, token }) => {
    const headers = { authorization: `Bearer ${token}` };
    const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Thumb chat" } })).json();
    try {
      await page.addInitScript(() => localStorage.setItem("crosstalk.nav.bottom.v1", "1"));
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/#/room/${room.id}`);
      await page.getByRole("button", { name: "Thumb chat", exact: true }).click();
      const box = page.getByRole("textbox", { name: "Chat name", exact: true });
      await expect(box).toBeFocused();
      // The keyboard comes up under the box.
      await page.setViewportSize({ width: 390, height: 508 });
      await expect(page.locator("html")).toContainClass("keyboard-open");
      await expect(page.locator(".main > .topbar")).toBeVisible();
      await expect(box).toBeInViewport();
      await page.keyboard.type("Thumb chat, renamed");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { level: 1, name: "Thumb chat, renamed" })).toBeVisible();
    } finally {
      await request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
    }
  });
});
