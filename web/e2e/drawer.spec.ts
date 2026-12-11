import { test, expect } from "./fixtures";
import { given } from "./tourChats";

/*
 * The chats drawer on a phone is a sheet over the screen: what's under its dim can't be reached while it's open,
 * from a keyboard or a screen reader any more than by a finger. The focus goes into it as it opens, stays in it, and
 * goes back to what opened it when it closes.
 */

test("the chats drawer takes the focus as it opens, keeps it from the screen under it, and gives it back as it closes", async ({ page }) => {
  test.skip(!/-(320|390)$/.test(test.info().project.name), "A phone's drawer");
  await page.goto("/#/");
  const t = await given(page);
  await page.waitForLoadState("networkidle");
  await page.reload();
  await page.goto(`/#/room/${t.ids.long}`);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  const show = page.getByRole("button", { name: /^Show chats/ });
  await show.focus();
  await page.keyboard.press("Enter");
  const drawer = page.locator(".chat-sidebar.drawer");
  await expect(drawer).toBeVisible();
  const where = () => page.evaluate(() => (document.querySelector(".chat-sidebar.drawer")?.contains(document.activeElement) ? "drawer" : document.activeElement?.closest(".shell") ? "under" : document.activeElement?.tagName ?? "nothing"));
  await expect.poll(where, { message: "the focus is in the drawer once it's open" }).toBe("drawer");
  // Round the drawer and past its end, forwards and back: never onto the screen under the dim.
  for (const key of [...Array(40).fill("Tab"), ...Array(10).fill("Shift+Tab")]) {
    await page.keyboard.press(key);
    expect(await where(), `after ${key}`).not.toBe("under");
  }
  // A screen reader can't walk onto the screen under it either.
  expect(await page.locator(".shell").evaluate((el) => (el as HTMLElement).inert || !!el.closest("[inert], [aria-hidden=true]"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(show).toBeFocused();
  expect(await page.locator(".shell").evaluate((el) => (el as HTMLElement).inert)).toBe(false);
});
