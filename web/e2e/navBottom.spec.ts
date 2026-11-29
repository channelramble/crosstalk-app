import type { Page } from "@playwright/test";
import { test, expect, noHorizontalOverflow } from "./fixtures";

const HUB = "http://127.0.0.1:8451";

/** Where a thing is on the screen, with the screen's own height. */
const place = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const el = [...document.querySelectorAll<HTMLElement>(selector)].find((x) => x.offsetParent !== null || getComputedStyle(x).position === "fixed");
    const r = el?.getBoundingClientRect();
    return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), screen: window.innerHeight } : null;
  }, selector);
const BAR = ".main > .topbar";

test("Navigation at the bottom: off until it's switched on in Settings, then every screen's bar is under the thumb, on this device, until it's switched off", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Bar at the bottom" } })).json();
  try {
    await page.goto("/#/settings/device");
    const toggle = page.getByRole("checkbox", { name: "Navigation at the bottom", exact: true });
    await expect(toggle).not.toBeChecked();
    // As ever: the bar is the first thing on the screen.
    let bar = (await place(page, BAR))!;
    expect(bar.top).toBeLessThanOrEqual(1);

    await toggle.check();
    await expect(page.locator("html")).toHaveAttribute("data-nav", "bottom");
    bar = (await place(page, BAR))!;
    expect(bar.screen - bar.bottom, "the bar is the last thing on the screen").toBeLessThanOrEqual(1);
    await expect(toggle).toBeInViewport();
    await noHorizontalOverflow(page);

    // It's this device's own choice: still so after a reload, and on every screen.
    await page.reload();
    await expect(toggle).toBeChecked();
    for (const where of ["/", "/settings", "/bookmarks", "/terminal", `/room/${room.id}`]) {
      await page.goto(`/#${where}`);
      await expect(page.locator(BAR)).toBeVisible();
      await expect.poll(async () => { const b = await place(page, BAR); return b ? b.screen - b.bottom : 99; }, { message: `the bar at the bottom of ${where}` }).toBeLessThanOrEqual(1);
      await noHorizontalOverflow(page);
    }

    // In a chat: the messages, the message box, then the bar. Nothing of the message box is under it.
    const box = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(box).toBeVisible();
    const composer = (await place(page, ".composer-wrap"))!;
    bar = (await place(page, BAR))!;
    expect(composer.bottom).toBeLessThanOrEqual(bar.top + 1);
    expect(bar.top - composer.bottom, "no gap between them").toBeLessThanOrEqual(1);
    // Its buttons still do what they did.
    await page.getByRole("button", { name: "Chat settings", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Switched off: back at the top, and nothing is kept.
    await page.goto("/#/settings/device");
    await toggle.uncheck();
    await expect(page.locator("html")).not.toHaveAttribute("data-nav", "bottom");
    bar = (await place(page, BAR))!;
    expect(bar.top).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => localStorage.getItem("crosstalk.nav.bottom.v1"))).toBeNull();
  } finally {
    await request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
  }
});

test("Navigation at the bottom: the chats list keeps its chats on top, with Search, New chat and its own bar under them; New chat's menu opens upward", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("crosstalk.nav.bottom.v1", "1"));
  await page.goto("/#/");
  const list = page.getByRole("complementary", { name: "Chats", exact: true });
  // On a phone the list is a drawer; on a computer it's docked beside the screen.
  if (!(await list.isVisible())) await page.getByRole("button", { name: "Show chats", exact: true }).click();
  await expect(list).toBeVisible();
  const top = async (selector: string) => (await place(page, `.chat-sidebar ${selector}`))!;
  const [scroll, search, create, tabs] = [await top(".csb-scroll"), await top(".csb-search"), await top(".csb-new"), await top(".csb-tabs")];
  expect(scroll.top).toBeLessThan(search.top);
  expect(search.bottom).toBeLessThanOrEqual(create.top);
  expect(create.bottom).toBeLessThanOrEqual(tabs.top);
  // The menu: above its button, all of it on the screen.
  await list.getByRole("button", { name: /New chat/ }).click();
  const menu = page.locator(".csb-new-menu");
  await expect(menu).toBeVisible();
  const m = (await place(page, ".csb-new-menu"))!;
  expect(m.bottom).toBeLessThanOrEqual(create.top + 1);
  expect(m.top).toBeGreaterThanOrEqual(0);
  await expect(menu.locator("button").first()).toBeInViewport();
  await noHorizontalOverflow(page);
});

test.describe("on a touch screen", () => {
  // Where the keyboard makes the page shorter, as on Android (viewport.ts): how a browser test can bring it up.
  test.use({ hasTouch: true });

  test("Navigation at the bottom: with the keyboard up the bar steps aside, as Safari's does, and comes back with it gone", async ({ page, request, token }) => {
    const headers = { authorization: `Bearer ${token}` };
    const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Bar and keyboard" } })).json();
    try {
      await page.addInitScript(() => localStorage.setItem("crosstalk.nav.bottom.v1", "1"));
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/#/room/${room.id}`);
      const box = page.getByRole("textbox", { name: "Message", exact: true });
      await expect(box).toBeVisible();
      await expect(page.locator(BAR)).toBeVisible();
      // The keyboard takes the bottom of the screen, and the message box has the focus.
      await page.setViewportSize({ width: 390, height: 508 });
      await box.focus();
      await expect(page.locator("html")).toContainClass("keyboard-open");
      await expect(page.locator(BAR)).toBeHidden();
      // The message box sits on the keyboard, nothing under it.
      await expect.poll(async () => { const c = await place(page, ".composer-wrap"); return c ? c.screen - c.bottom : 99; }).toBeLessThanOrEqual(1);
      await noHorizontalOverflow(page);
      // The keyboard goes: the bar is back, under the message box.
      await box.blur();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator("html")).not.toContainClass("keyboard-open");
      await expect(page.locator(BAR)).toBeVisible();
      await expect.poll(async () => { const b = await place(page, BAR); return b ? b.screen - b.bottom : 99; }).toBeLessThanOrEqual(1);
    } finally {
      await request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
    }
  });
});

test("Navigation at the bottom, on a phone with a home indicator: the bar keeps clear of it without standing on a band of nothing", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Bar and indicator" } })).json();
  try {
    await page.addInitScript(() => localStorage.setItem("crosstalk.nav.bottom.v1", "1"));
    await page.goto(`/#/room/${room.id}`);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    const gaps = () =>
      page.evaluate(() => {
        const bar = document.querySelector(".main > .topbar")!.getBoundingClientRect();
        const words = document.querySelector(".main > .topbar .titles")!.getBoundingClientRect();
        return { above: Math.round(words.top - bar.top), below: Math.round(bar.bottom - words.bottom), under: Math.round(window.innerHeight - bar.bottom) };
      });
    // No inset (a computer, an Android phone with buttons): the same room over the bar's words as under them.
    const plain = await gaps();
    expect(Math.abs(plain.above - plain.below)).toBeLessThanOrEqual(3);
    // An iPhone's: 34 over the home indicator, which itself sits in the lowest 13.
    await page.addStyleTag({ content: ":root { --safe-bottom: 34px !important; }" });
    const phone = await gaps();
    expect(phone.under, "the bar still reaches the bottom of the screen").toBeLessThanOrEqual(1);
    expect(phone.below, "its words end clear of the indicator").toBeGreaterThanOrEqual(18);
    expect(phone.below, "and not on a band as tall as the bar").toBeLessThanOrEqual(plain.below + 14);
  } finally {
    await request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
  }
});
