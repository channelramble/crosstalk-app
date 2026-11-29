import type { Page } from "@playwright/test";
import { presetsFor, TEXTURES, type Texture } from "../src/theme";
import { test, expect, noHorizontalOverflow } from "./fixtures";

const openTheme = async (page: Page) => {
  await page.goto("/#/settings/device");
  await expect(page.getByRole("radiogroup", { name: "Theme", exact: true })).toBeVisible();
};
const root = (page: Page) => page.evaluate(() => ({ texture: document.documentElement.getAttribute("data-texture"), theme: document.documentElement.getAttribute("data-theme"), backdrop: document.documentElement.hasAttribute("data-backdrop") }));
const textured = TEXTURES.filter((t) => t.id !== "flat");

test("every texture has three looks made for it, and the picker recommends them with it without taking any other away", async ({ page }) => {
  await openTheme(page);
  const themes = page.getByRole("radiogroup", { name: "Theme", exact: true });
  const textures = page.getByRole("radiogroup", { name: "Texture", exact: true });
  // Under Flat nothing is recommended: each made-for look says whose it is, and they're all there to pick.
  await expect(page.locator(".texture-made")).toHaveCount(0);
  for (const t of textured) {
    expect(presetsFor(t.id).length, t.name).toBe(3);
    for (const p of presetsFor(t.id)) await expect(themes.locator(`[data-theme-tile="${p.id}"] .theme-tile-note`)).toHaveText(t.name);
  }
  const plain = await themes.getByRole("radio").count();

  for (const t of textured) {
    await textures.getByRole("radio", { name: new RegExp(`^${t.name}\\.`) }).click();
    expect((await root(page)).texture).toBe(t.id);
    // Choosing a texture changes no theme: it only says what goes with it, under the textures…
    expect((await root(page)).theme).toBeNull();
    const made = page.getByRole("group", { name: `Themes made for ${t.name}`, exact: true });
    await expect(made).toBeVisible();
    await expect(made.getByRole("button")).toHaveText(presetsFor(t.id).map((p) => p.name));
    // …and among the themes, where its own come first in their group, marked.
    const group = themes.locator(".theme-group", { hasText: "Made for a texture" });
    const notes = await group.locator(".theme-tile-note").allTextContents();
    expect(notes.slice(0, 3)).toEqual(["Recommended", "Recommended", "Recommended"]);
    expect(notes.slice(3).every((n) => n !== "Recommended" && n !== t.name)).toBe(true);
    // Every other theme is still there.
    await expect(themes.getByRole("radio")).toHaveCount(plain);
    await noHorizontalOverflow(page);

    // A tap on one puts it on; it has the texture's own background, and says so.
    for (const p of presetsFor(t.id)) {
      await made.locator(`[data-made-for="${p.id}"]`).click();
      await expect(made.locator(`[data-made-for="${p.id}"]`)).toHaveAttribute("aria-pressed", "true");
      await expect(themes.locator(`[data-theme-tile="${p.id}"]`)).toHaveAttribute("aria-checked", "true");
      const r = await root(page);
      expect([r.theme, r.texture, r.backdrop], p.id).toEqual([p.id, t.id, true]);
      await expect(made.locator(".help")).toHaveText(`This theme was made for ${t.name}.`);
    }
    // Another theme under the same texture is as good a choice: nothing puts the recommended one back.
    await themes.locator('[data-theme-tile="charcoal"]').click();
    expect(await root(page)).toMatchObject({ theme: "charcoal", texture: t.id });
    await expect(made.locator(".help")).toContainText("Any other theme works too.");
    // And a look made for it stays when the texture changes: it's a theme like any other.
    await made.locator(`[data-made-for="${presetsFor(t.id)[1].id}"]`).click();
    await textures.getByRole("radio", { name: /^Flat\./ }).click();
    expect(await root(page)).toMatchObject({ theme: presetsFor(t.id)[1].id, texture: null });
    await themes.locator('[data-theme-tile="oled"]').click();
  }
});

test("a look made for a texture is there before the app loads after a reload, under its texture", async ({ page }) => {
  const t: Texture = "aqua";
  const look = presetsFor(t)[0];
  test.skip(!look, "No looks for Aqua yet.");
  await openTheme(page);
  await page.getByRole("radiogroup", { name: "Texture", exact: true }).getByRole("radio", { name: /^Aqua\./ }).click();
  await page.locator(`[data-made-for="${look.id}"]`).click();
  await page.reload();
  expect(await root(page)).toEqual({ texture: t, theme: look.id, backdrop: true });
  await expect(page.locator(`[data-made-for="${look.id}"]`)).toHaveAttribute("aria-pressed", "true");
});
