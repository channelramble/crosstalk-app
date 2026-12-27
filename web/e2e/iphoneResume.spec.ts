import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { given } from "./tourChats";
import { DEFAULT_SETTINGS, devicePaint, serialize, THEME_KEY } from "../src/theme";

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

/**
 * How many points of two pictures of the same place differ, by more than the eye would notice. A point may be one higher
 * or lower: lines of text land on whole points in each of them on their own.
 */
const differ = (page: Page, a: Buffer, b: Buffer) => page.evaluate(async (pictures) => {
  const [one, two] = await Promise.all(pictures.map(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    canvas.drawImage(image, 0, 0);
    return canvas.getImageData(0, 0, image.width, image.height);
  }));
  if (one.width !== two.width || one.height !== two.height) return Infinity;
  const row = one.width * 4;
  const off = (i: number, j: number) => two.data[j] === undefined ? 255 : Math.max(...[0, 1, 2].map((c) => Math.abs(one.data[i + c] - two.data[j + c])));
  let n = 0;
  for (let i = 0; i < one.data.length; i += 4) if (Math.min(off(i, i), off(i, i - row), off(i, i + row)) > 32) n++;
  return n;
}, [a.toString("base64"), b.toString("base64")]);

/** The keyboard goes and the field with it: the next tap brings both back. */
const putAway = async (page: Page, field: Locator) => {
  await field.blur();
  await page.evaluate(() => (window as unknown as Phone).screenAt(844, 0));
  await expect(page.locator("html")).not.toContainClass("keyboard-open");
};
const copy = (page: Page) => page.locator(".field-copy");
/** The usual look, and those whose fields are drawn the least like it (a line, a gloss, a frame). */
const THEMES = ["oled", "kitkat", "ios6", "windows-8", "xbox360"].map((theme) => ({ ...DEFAULT_SETTINGS, theme }));

// iOS scrolls the page for a field it can see as its keyboard comes up (pageStill.ts): only the iPhone simulator shows that.
test("a tapped field and the picture that stands in for it look the same", async ({ page }) => {
  test.setTimeout(60_000);
  const same = async (field: Locator, words: string, theme: string) => {
    await field.fill(words);
    await field.blur();
    const place = (await field.boundingBox())!;
    const clip = { x: place.x - 6, y: place.y - 6, width: place.width + 12, height: place.height + 12 };
    await field.click();
    await expect(copy(page)).toHaveCount(1);
    await expect(field).toHaveCSS("opacity", "0");
    const picture = await page.screenshot({ clip, animations: "disabled" });
    await expect(copy(page), "the picture was still there when it was taken").toHaveCount(1);
    // A key shows the field itself.
    await page.keyboard.press("Shift");
    await expect(copy(page)).toHaveCount(0);
    const itself = await page.screenshot({ clip, animations: "disabled" });
    expect.soft(await differ(page, itself, picture), `${theme}, ${words ? JSON.stringify(words) : "empty"}`).toBeLessThan(20);
  };
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  const room = page.url();
  await putAway(page, box);
  for (const theme of THEMES) {
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [THEME_KEY, serialize(theme, devicePaint(theme))] as const);
    await page.goto(room);
    await page.reload();
    await page.addStyleTag({ content: "* { caret-color: transparent !important }" });
    const all = theme === THEMES[0];
    for (const words of ["", "Some words that are too long for one line of the box on a phone, so they wrap.\n\nAnd a last line\n", ...(all ? ["Line of text\n".repeat(20)] : [])]) await same(box, words, theme.theme);
    await box.fill("");
    await page.goto("/#/settings");
    for (const words of all ? ["", "machines", "words that are longer than the field, so it shows their end"] : ["machines"]) await same(page.getByRole("searchbox", { name: "Search settings" }), words, theme.theme);
  }
  // Bigger text: what the empty box says doesn't fit in one line anymore, and is cut short instead of wrapped.
  await page.evaluate(() => localStorage.setItem("crosstalk.zoom", "125"));
  await page.goto(room);
  await page.reload();
  await page.addStyleTag({ content: "* { caret-color: transparent !important }" });
  for (const words of ["", "Some words that wrap, drawn bigger.\n\nAnd a last line\n"]) await same(box, words, "125%");
});

test("a tapped field shows again once its keyboard is there, or at the first letter", async ({ page }) => {
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await putAway(page, box);
  await box.click();
  await expect(box).toHaveAttribute("data-unseen");
  await expect(copy(page)).toHaveText(/^Message /);
  await page.evaluate(() => (window as unknown as Phone).screenAt(500, 0));
  // The picture follows its field to where the keyboard leaves room.
  await expect.poll(() => page.evaluate(() => {
    const [field, picture] = [".composer textarea", ".field-copy"].map((s) => document.querySelector(s)?.getBoundingClientRect());
    return !picture || Math.abs(field!.top - picture.top) < 1;
  })).toBe(true);
  await expect(copy(page)).toHaveCount(0);
  await expect(box).not.toHaveAttribute("data-unseen");
  await expect(box).toBeFocused();

  await putAway(page, box);
  await box.click();
  await expect(copy(page)).toHaveCount(1);
  await page.keyboard.type("a");
  expect(await copy(page).count()).toBe(0);
  await expect(box).toHaveValue("a");
});

test("with a real keyboard connected, only the first tap waits for one on the screen", async ({ page }) => {
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await putAway(page, box);
  await box.click();
  await expect(copy(page)).toHaveCount(1);
  await expect(copy(page)).toHaveCount(0);
  await box.blur();
  await box.click();
  await expect(box).toBeFocused();
  expect(await copy(page).count()).toBe(0);
});

for (const comes of [true, false]) test(`back in the app, the chat keeps its place ${comes ? "while the keyboard comes back" : "until it's clear no keyboard comes"}`, async ({ page }) => {
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("A draft");
  const bottom = () => page.evaluate(() => Math.round(document.querySelector(".app")!.getBoundingClientRect().bottom));
  await page.evaluate(() => (window as unknown as Phone).screenAt(500, 0));
  await expect.poll(bottom).toBe(500);
  // Every place the app has from now on, frame by frame.
  await page.evaluate(() => {
    const w = window as unknown as { places: number[] };
    w.places = [];
    const look = () => {
      const at = Math.round(document.querySelector(".app")!.getBoundingClientRect().bottom);
      if (w.places.at(-1) !== at) w.places.push(at);
      requestAnimationFrame(look);
    };
    look();
  });
  const places = () => page.evaluate(() => (window as unknown as { places: number[] }).places);
  await page.evaluate(() => (window as unknown as Phone).screenAt(844, 0, true));
  await page.evaluate(() => (window as unknown as Phone).screenAt(844, 0));
  await expect(box).toHaveAttribute("data-unseen");
  await expect(copy(page)).toHaveText("A draft");
  if (comes) {
    // Safari's own bars come back first, then the keyboard, as high as before.
    await page.evaluate(() => (window as unknown as Phone).screenAt(600, 0));
    await page.waitForTimeout(150);
    await page.evaluate(() => (window as unknown as Phone).screenAt(500, 0));
    await expect(copy(page)).toHaveCount(0);
    expect(await places()).toEqual([500]);
  } else {
    await expect.poll(places).toEqual([500, 844]);
    await expect(copy(page)).toHaveCount(0);
  }
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("A draft");
});
