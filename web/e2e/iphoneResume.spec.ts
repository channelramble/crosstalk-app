import { test, expect } from "./fixtures";
import { given } from "./tourChats";

// A home-screen app. The page keeps its full height as the keyboard changes the visible area.
test.use({ hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" });

type Phone = Window & { screenAt(height: number, top: number, hidden?: boolean, silent?: boolean): void; pan(y: number): void; corrections: number };

test.beforeEach(async ({ page }) => {
  test.skip(!/-390$/.test(test.info().project.name), "The screen size is set by the test.");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const w = window as unknown as Phone;
    const vv = window.visualViewport!;
    let height = 844, top = 0, away = false;
    Object.defineProperties(vv, {
      height: { get: () => height },
      width: { get: () => height === 0 ? 0 : 390 },
      offsetTop: { get: () => top },
    });
    Object.defineProperties(document, { hidden: { get: () => away }, visibilityState: { get: () => away ? "hidden" : "visible" } });
    w.screenAt = (h, t, hidden = false, silent = false) => {
      height = h;
      top = t;
      if (away !== hidden) {
        away = hidden;
        document.dispatchEvent(new Event("visibilitychange"));
      }
      if (!silent) vv.dispatchEvent(new Event("resize"));
    };
    // The browser can pan the page again as it reveals the caret. Count the app's attempts to undo that pan.
    const scroll = window.scrollTo.bind(window);
    w.pan = (y) => {
      scroll(0, y);
      vv.dispatchEvent(new Event("scroll"));
    };
    w.corrections = 0;
    window.scrollTo = ((...args: [number, number]) => {
      w.corrections++;
      scroll(...args);
    }) as typeof window.scrollTo;
  });
  await page.goto("/#/");
  const t = await given(page);
  await page.goto(`/#/room/${t.ids.long}`);
  await page.reload();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.focus();
  await page.evaluate(() => (window as unknown as Phone).screenAt(500, 24));
  await expect(page.locator("html")).toContainClass("keyboard-open");
});

test("returning to a focused draft keeps the whole chat steady as the browser reveals the caret", async ({ page }) => {
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("Draft ");
  // Give desktop test engines some real page scroll range, like the extra space below the page on iOS.
  await page.addStyleTag({ content: "body::after { content: ''; position: absolute; top: 100%; height: 100px; width: 1px }" });
  const geometry = () => page.evaluate(() => {
    const r = document.querySelector(".app")!.getBoundingClientRect();
    return [Math.round(r.top), Math.round(r.bottom)];
  });
  await expect.poll(geometry).toEqual([24, 524]);
  await page.evaluate(() => (window as unknown as Phone).screenAt(844, 0, true));
  const tick = () => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await tick();
  expect.soft(await geometry()).toEqual([24, 524]);
  await page.evaluate(() => (window as unknown as Phone).screenAt(500, 24));
  await tick();
  const positions = [];
  for (const c of "abc") {
    positions.push(await page.evaluate(() => {
      (window as unknown as Phone).pan(48);
      return [scrollY, Math.round(document.querySelector(".app")!.getBoundingClientRect().top)];
    }));
    await page.keyboard.type(c);
    await tick();
    expect(await geometry()).toEqual([24, 524]);
  }
  expect.soft(positions).toEqual([[48, 24], [48, 24], [48, 24]]);
  expect(await page.evaluate(() => (window as unknown as Phone).corrections)).toBe(0);
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("Draft abc");
  // During dismissal a previous offset can outlive the keyboard by several frames.
  await page.evaluate(() => (window as unknown as Phone).screenAt(844, 24));
  await expect.poll(geometry).toEqual([0, 844]);
  await expect(page.locator("html")).not.toContainClass("keyboard-open");
});

for (const fallback of [false, true]) test(`a long draft expands before the next letter (${fallback ? "manual sizing" : "default sizing"})`, async ({ page }) => {
  if (fallback) await page.addStyleTag({ content: ".composer textarea { field-sizing: fixed !important }" });
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("Line of text\n".repeat(20));
  const height = async () => Math.round((await box.boundingBox())!.height);
  await expect.poll(height).toBe(167);
  await page.evaluate(() => (window as unknown as Phone).screenAt(844, 0));
  await expect.poll(height).toBe(281);
  await page.keyboard.type("a");
  expect(await height()).toBe(281);
  await box.fill("short");
  await expect.poll(height).toBeLessThan(60);
});

test("the zoomed chat keeps its width and handles a transient zero size and a late keyboard change", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("crosstalk.zoom", "125"));
  await page.reload();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.focus();
  await page.evaluate(() => (window as unknown as Phone).screenAt(510, 20));
  const layout = () => page.evaluate(() => {
    const r = document.querySelector(".app")!.getBoundingClientRect();
    return [Math.round(r.width), Math.round(r.top), Math.round(r.height)];
  });
  await expect.poll(layout).toEqual([390, 20, 510]);
  await page.evaluate(() => (window as unknown as Phone).screenAt(0, 0, true));
  await page.evaluate(() => (window as unknown as Phone).screenAt(0, 0));
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await layout()).toEqual([390, 20, 510]);
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--zoom"))).toBe("1.25");
  await page.evaluate(() => (window as unknown as Phone).screenAt(460, 0, false, true));
  await expect.poll(layout).toEqual([390, 0, 460]);
  const r = (await box.boundingBox())!;
  expect(r.y + r.height).toBeLessThanOrEqual(461);
});
