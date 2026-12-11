import { test, expect } from "./fixtures";
import { given } from "./tourChats";

/*
 * With the keyboard up and little room above it (a folded phone's cover screen, a phone held sideways, a big text size),
 * a chat at work has the most above its message box: a group chat an agent's status line and who will answer, a chat
 * with helpers its steps and a request waiting. The message box, what's typed in it and Send stay above the keyboard
 * all the same.
 */

test.use({ hasTouch: true });

// The screen, what the keyboard leaves of it (the page gets shorter, as on Android) and the text size.
const CASES = [
  { width: 352, height: 400, above: 200, zoom: 100, what: "a folded phone's cover screen" },
  { width: 844, height: 390, above: 170, zoom: 100, what: "a phone held sideways" },
  { width: 390, height: 844, above: 420, zoom: 150, what: "a phone at 150%" },
  { width: 320, height: 568, above: 300, zoom: 125, what: "a small phone at 125%" },
];

test("with the keyboard up and little room, a chat at work keeps its message box and Send above the keyboard", async ({ page }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Sizes are set by the test itself.");
  test.setTimeout(60_000);
  await page.goto("/#/");
  const t = await given(page);
  const found: string[] = [];
  for (const c of CASES) for (const chat of ["group", "work"] as const) {
    await page.evaluate((zoom) => localStorage.setItem("crosstalk.zoom", String(zoom)), c.zoom);
    await page.setViewportSize({ width: c.width, height: c.height });
    await page.goto(`/#/room/${t.ids[chat]}`);
    await page.reload();
    const box = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(box).toBeVisible();
    await expect(page.locator(".composer-work .chat-status").first()).toBeVisible();
    await page.setViewportSize({ width: c.width, height: c.above });
    await box.focus();
    await box.fill(`${chat === "group" ? "@codex " : ""}what do you think of the second step? And a second line of words.`);
    await expect(page.locator("html")).toContainClass("keyboard-open");
    if (chat === "group") await expect(page.locator(".group-answers")).toBeVisible();
    // Settled: where the box and Send are, against the bottom of what the keyboard leaves.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
    const at = await page.evaluate(() => {
      const bottom = (s: string) => document.querySelector(s)?.getBoundingClientRect().bottom ?? Infinity;
      return { screen: innerHeight, box: Math.round(bottom(".composer textarea")), send: Math.round(bottom(".composer .send")), composer: Math.round(bottom(".composer")) };
    });
    for (const [part, bottom] of Object.entries({ "the message box": at.box, Send: at.send, "the box's frame": at.composer })) {
      if (bottom > at.screen + 1) found.push(`${c.what}, ${chat}: ${part} ends at ${bottom}, under the keyboard (${at.screen})`);
    }
    await box.fill("");
    await box.blur();
  }
  await page.evaluate(() => localStorage.removeItem("crosstalk.zoom"));
  expect(found).toEqual([]);
});
