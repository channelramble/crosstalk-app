import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { given } from "./tourChats";
import { contrast, DEFAULT_SETTINGS, isEra, luminance, over, PRESETS, TEXTURES, type Rgb, type Rgba, type ThemeSettings } from "../src/theme";

// The system themes (consoles, Android, iOS, Windows) draw the app's controls their own way. Whatever they draw, a person
// has to see what waits for them, what is on, where the keyboard is and what can be pressed. Each test goes through all
// of them on one page. (themes.spec.ts holds every theme's words to 4.5:1 and every box to its place.)

test.beforeEach(({}, info) => test.skip(!info.project.name.endsWith("-390"), "Once per engine, on a phone (390 px)."));

const ERAS = PRESETS.filter((p) => isEra(p.group)).map((p) => p.id);
const CONSOLES = PRESETS.filter((p) => p.group === "Consoles").map((p) => p.id);
const WINDOWS = PRESETS.filter((p) => p.group === "Windows").map((p) => p.id);
const PLUS = `<svg class="lucide" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M12 5v14"/></svg>`;

/** A screen on the made-up chats (tourChats.ts). Nothing fades here, so a look can be read as soon as it's on. */
async function open(page: Page, screen: "home" | "settings/appearance" | "work" | "long" | "failed") {
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: "*, *::before, *::after { transition: none !important; }" }))));
  await page.goto("/#/");
  const t = await given(page);
  // In your own words: a quote and a block of code. Beside the request: a question.
  t.histories[t.ids.long].messages.filter((m) => m.authorKind === "human").at(-1)!.text = "Looks right:\n\n> It keeps no state between rows.\n\nRun `import` for real.\n\n```ts\nconst rows = await importRows(file);\n```";
  t.histories[t.ids.work].approvals.push({ ...t.approvals[0], id: "tour-q", kind: "question", title: "Which branch?", detail: "", questions: [{ id: "q", header: "Branch", question: "Which branch should this go on?", options: [{ label: "main", description: "The one people get" }, { label: "next", description: "Tried first" }], multiSelect: false, allowOther: false, preselected: "main" }] } as (typeof t.approvals)[0]);
  const chat = (t.ids as Record<string, string>)[screen];
  await page.goto(chat ? `/#/room/${chat}` : screen === "home" ? "/#/" : `/#/${screen}`);
  await page.reload();
  await expect(page.locator(chat ? ".composer" : ".topbar h1").first()).toBeVisible();
}

/** Puts a theme on, as a tap on its tile does. (A system's look is there once its styles are.) */
const wear = (page: Page, theme: string, more: Partial<ThemeSettings> = {}) =>
  page.evaluate(async (settings) => {
    const device = await import("/src/themeDevice.ts" as string);
    device.setTheme(settings);
    await device.lookReady();
    await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
  }, { ...DEFAULT_SETTINGS, theme, ...more });

/** Looks at the same thing in each of these themes, and says all that's wrong with it at once. */
async function inEach(page: Page, ids: string[], wrong: (id: string) => Promise<(string | false)[]>, more?: Partial<ThemeSettings>) {
  const found: string[] = [];
  for (const id of ids) {
    await wear(page, id, more);
    for (const what of await wrong(id)) if (what) found.push(`${id}: ${what}`);
  }
  expect(found).toEqual([]);
}

/** Controls of the app on a strip of their own, over the top of the page. */
const bench = (page: Page, html: string) =>
  page.evaluate((html) => {
    const strip = Object.assign(document.createElement("div"), { id: "bench", innerHTML: html });
    strip.style.cssText = "position:fixed;inset:0 0 auto;height:200px;z-index:99;background:var(--bg)";
    document.querySelector(".app")!.append(strip);
  }, html);

/** What is drawn on the page: the colour of any of its pixels. */
async function photo(page: Page, height = page.viewportSize()!.height) {
  const { width } = page.viewportSize()!;
  const png = (await page.screenshot({ clip: { x: 0, y: 0, width, height }, animations: "disabled" })).toString("base64");
  const raw = await page.evaluate(async (png) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height });
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let text = "";
    for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
    return btoa(text);
  }, png);
  const data = Buffer.from(raw, "base64");
  return (x: number, y: number): Rgb => {
    const i = (Math.floor(y) * width + Math.floor(x)) * 4;
    return { r: data[i], g: data[i + 1], b: data[i + 2] };
  };
}
const apart = (a: Rgb, b: Rgb) => Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
const span = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
/** Which colour it is, in degrees round the colour wheel: orange about 30, blue about 210. */
function hue({ r, g, b }: Rgb) {
  const [hi, lo] = [Math.max(r, g, b), Math.min(r, g, b)];
  const at = hi === r ? (g - b) / (hi - lo) : hi === g ? 2 + (b - r) / (hi - lo) : 4 + (r - g) / (hi - lo);
  return Math.round(at * 60 + 360) % 360;
}

/** The words in `where` that read under 4.5:1 against what is drawn behind them. */
async function faint(page: Page, where: string) {
  const words = await page.evaluate((where) => {
    const brush = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
    const found: { text: string; ink: Rgba; box: number[] }[] = [];
    for (const part of document.querySelectorAll(where)) {
      const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const el = node.parentElement!;
        if (!node.textContent!.trim()) continue;
        brush.clearRect(0, 0, 1, 1);
        brush.fillStyle = getComputedStyle(el).color;
        brush.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = brush.getImageData(0, 0, 1, 1).data;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const line of range.getClientRects()) {
          const at = document.elementFromPoint((line.left + line.right) / 2, (line.top + line.bottom) / 2);
          if (at && (el.contains(at) || at.contains(el))) found.push({ text: node.textContent!.trim().slice(0, 30), ink: { r, g, b, a: a / 255 }, box: [line.left, line.top, line.right, line.bottom] });
        }
      }
    }
    return found;
  }, where);
  expect(words.length, `words in ${where}`).toBeGreaterThan(0);
  const hide = await page.addStyleTag({ content: "*, *::before, *::after { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; } svg, .jump-latest { visibility: hidden !important; }" });
  const drawn = await photo(page);
  await hide.evaluate((el) => (el as HTMLElement).remove());
  return words.map(({ text, ink, box: [left, top, right, bottom] }) => {
    const worst = Math.min(...span(Math.ceil(top) + 1, Math.floor(bottom)).flatMap((y) => span(Math.ceil(left), Math.floor(right)).map((x) => contrast(over(ink, drawn(x, y)), drawn(x, y)))));
    return worst < 4.5 && `"${text}" reads at ${worst.toFixed(2)}`;
  });
}

test("a drop-down has its arrow, and a field shows that the keyboard is in it", async ({ page }) => {
  await open(page, "home");
  await bench(page, `<select class="select" style="position:absolute;left:0;top:0;width:200px;height:44px"><option>main</option></select><input class="input" style="margin-top:60px" value="Words"><textarea class="textarea">Words</textarea>`);
  await inEach(page, ERAS, async () => {
    const drawn = await photo(page, 44);
    const marks = span(4, 41).flatMap((y) => span(160, 197).filter((x) => contrast(drawn(x, y), drawn(110, 22)) >= 3)).length;
    const still = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("#bench > *")].filter((field) => {
        const face = () => { const s = getComputedStyle(field); return [s.borderTopColor, s.boxShadow, s.outline].join(); };
        const before = face();
        field.focus();
        return face() === before;
      }).map((field) => `${field.className} looks the same with the keyboard in it`));
    return [marks < 10 && `no arrow (${marks})`, ...still];
  });
});

test("what waits for you is orange, a question isn't a request, and a notice of trouble has its colour", async ({ page }) => {
  await open(page, "work");
  await bench(page, `<div class="card needs-you"></div>`);
  await page.evaluate(async () => {
    const { toast } = (await import("/src/store.ts" as string)).useStore.getState();
    for (const level of ["error", "warn"]) toast(level, `A notice (${level})`, { ms: 600_000 });
  });
  await expect(page.locator(".toast")).toHaveCount(2);
  await inEach(page, ERAS, () => page.evaluate(() => {
    const brush = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
    const ink = (color: string) => { brush.clearRect(0, 0, 1, 1); brush.fillStyle = color; brush.fillRect(0, 0, 1, 1); return [...brush.getImageData(0, 0, 1, 1).data]; };
    const look = (where: string) => getComputedStyle(document.querySelector(where)!);
    const is = (color: string, name: string) => { const [a, b] = [ink(color), ink(look("html").getPropertyValue(name))]; return a[3] > 128 && [0, 1, 2].every((i) => Math.abs(a[i] - b[i]) < 5); };
    const dot = look(".topbar .avatar .state.approval");
    const [request, question, steps] = ["div.approval:not(.question)", ".approval.question", ".activity"].map(look);
    return [
      !is(dot.backgroundColor, "--orange") && "the dot on the agent's picture isn't orange",
      dot.borderTopLeftRadius !== "50%" && "the dot isn't round",
      !is(look(".chat-status.attention").borderTopColor, "--orange") && "the line that says it waits has no orange edge",
      !is(look(".needs-you").borderTopColor, "--orange") && "what needs you has no orange edge",
      !is(request.borderTopColor, "--orange") && "a request has no orange edge",
      !is(question.borderTopColor, "--accent") && "a question has no edge in the theme's colour",
      new Set([request, question, steps].map((s) => s.borderTopColor + s.backgroundColor + s.backgroundImage)).size < 3 && "a request, a question and the steps look alike",
      !is(look(".toast.error").borderLeftColor, "--red") && "an error has no red edge",
      !is(look(".toast.warn").borderLeftColor, "--orange") && "a warning has no orange edge",
    ];
  }));
});

test("your own message reads, with its quote, its code and the code's labels, in every theme and texture", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 1700 });
  await open(page, "long");
  const own = () => faint(page, ".msg.human .bubble:has(blockquote)");
  await inEach(page, ERAS, own);
  for (const { id } of TEXTURES) await inEach(page, PRESETS.filter((p) => !isEra(p.group)).map((p) => p.id), own, { texture: id });
});

test("small words read: helpers, what's chosen and the error label", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 1700 });
  await open(page, "work");
  await inEach(page, ERAS, () => faint(page, ".hchip, .q-option.on, .q-header, div.approval .a-head"));
  await page.getByRole("button", { name: "Chat settings", exact: true }).click();
  await page.getByRole("dialog").getByRole("region", { name: "May do", exact: true }).locator("> .cs-fold-head").click();
  await inEach(page, ERAS, () => faint(page, ".cs-card.on"));
  await open(page, "failed");
  await inEach(page, ERAS, () => faint(page, ".pill.red"));
});

test("what lies over words hides them, and with less see-through every console panel is solid", async ({ page }) => {
  await open(page, "home");
  const OVER = ["msg-actions", "jump-latest-btn", "csb-new-menu", "ctl-pop", "mention-pop", "toast"];
  const PANELS = ["card", "helpers", "chat-status", "activity"];
  const all = [...OVER, ...PANELS];
  await bench(page, `<div class="your-msg open in-reach">${all.map((name, i) => `<div class="${name}" style="position:absolute;left:${i * 38}px;top:0;width:36px;height:40px;transform:none"></div>`).join("")}</div>`);
  /** How much of what's behind each comes through: the difference between white and black behind it. */
  const through = async (names: string[], most: number) => {
    const [onWhite, onBlack] = [await on("#fff"), await on("#000")];
    return names.map((name) => {
      const x = all.indexOf(name) * 38 + 18;
      const share = apart(onWhite(x, 20), onBlack(x, 20)) / 255;
      return share > most && `${Math.round(share * 100)}% of what's behind .${name} shows`;
    });
  };
  const on = async (ground: string) => {
    await page.evaluate((ground) => { document.querySelector<HTMLElement>("#bench")!.style.background = ground; }, ground);
    return photo(page, 40);
  };
  // The actions of a message lie on the message itself, in every theme and texture.
  await inEach(page, PRESETS.map((p) => p.id), () => through(["msg-actions"], 0.01));
  for (const { id } of TEXTURES) await inEach(page, ["nebula"], () => through(["msg-actions"], 0.01), { texture: id });
  // (The app's own small menus are 93% solid.)
  await inEach(page, ERAS, () => through(OVER, 0.08));
  await inEach(page, CONSOLES, () => through(all, 0.01), { calm: true });
});

test("a button answers the mouse, and Deny has the shape of the buttons beside it", async ({ page }) => {
  await open(page, "home");
  await bench(page, `<button class="btn">Cancel</button><button class="btn danger">Deny</button><button class="btn primary">Allow</button><button class="icon-btn">${PLUS}</button><button class="cs-step">High</button><div class="chat-controls"><button class="ctl">Asks first</button></div>`);
  await inEach(page, ERAS, async () => {
    const looks = () =>
      page.evaluate(() => [...document.querySelectorAll("#bench button")].map((el) => {
        const [s, box] = [getComputedStyle(el), el.getBoundingClientRect()];
        return { name: el.className, face: [s.filter, s.backgroundColor, s.backgroundImage, s.boxShadow, s.borderTopColor].join(), corners: s.borderRadius, x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }));
    await page.mouse.move(195, 600);
    const still = await looks();
    const wrong: (string | false)[] = [still[1].corners !== still[0].corners && `Deny's corners are ${still[1].corners}, its neighbours' ${still[0].corners}`];
    for (const [i, { name, face, x, y }] of still.entries()) {
      await page.mouse.move(x, y);
      wrong.push((await looks())[i].face === face && `.${name} is the same under the mouse`);
    }
    return wrong;
  });
});

test("a switch that's on, a spending limit and the memory ring show how things stand", async ({ page }) => {
  await open(page, "home");
  await bench(page, `${["checked", ""].map((on, i) => `<span class="switch" style="position:absolute;left:${10 + i * 280}px;top:10px"><input type="checkbox" ${on}><span></span></span>`).join("")}
    ${["warn", "full"].map((state, i) => `<div class="meter ${state}" style="position:absolute;left:${80 + i * 100}px;top:30px;width:90px;margin:0"><i style="--fill:1"></i></div>`).join("")}
    <div class="chat-controls" style="position:absolute;left:10px;top:80px;display:flex;gap:8px">${["", "warn", "full"].map((state) => `<button class="ctl ring-btn"><svg width="36" height="36" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7" class="ring-track" /><circle cx="9" cy="9" r="7" class="ring-fill ${state}" stroke-dasharray="22 44" transform="rotate(-90 9 9)" /></svg></button>`).join("")}</div>`);
  await inEach(page, ERAS, async (id) => {
    const drawn = await photo(page, 140);
    // Across the middle of a switch that's on, and of one that's off.
    const [on, off] = await Promise.all((await page.locator("#bench .switch").all()).map(async (el) => {
      const { x, y, width, height } = (await el.boundingBox())!;
      return span(0, width).map((dx) => drawn(x + dx, y + height / 2));
    }));
    const alike = Math.max(...on.map((dot, i) => apart(dot, off[i]))) < 80;
    const [spare, none] = [hue(drawn(125, 33)), hue(drawn(225, 33))];
    // Each ring is half full: its right side against its left, which is there but well behind.
    const rings = await Promise.all((await page.locator("#bench svg").all()).map(async (svg) => {
      const { x, y } = (await svg.boundingBox())!;
      const [full, empty, face] = [drawn(x + 32, y + 18), drawn(x + 4, y + 18), drawn(x + 18, y + 18)];
      return { full: hue(full), stands: contrast(full, empty), track: contrast(empty, face) };
    }));
    return [
      alike && "a switch that's on looks as one that's off",
      /^ios[36]$/.test(id) && (hue(on[9]) < 200 || hue(on[9]) > 225) && `a switch that's on isn't the blue of its time (${hue(on[9])})`,
      (spare < 15 || spare > 50) && `little left to spend isn't orange (${spare})`,
      (none > 12 && none < 340) && `nothing left to spend isn't red (${none})`,
      (rings[1].full < 15 || rings[1].full > 50) && `a memory that's filling up isn't orange (${rings[1].full})`,
      (rings[2].full > 12 && rings[2].full < 340) && `a full memory isn't red (${rings[2].full})`,
      ...rings.map(({ stands }) => stands < 2.5 && `how full the memory ring is stands out by ${stands.toFixed(2)}`),
      rings[0].track < 1.15 && `an empty memory ring can't be seen (${rings[0].track.toFixed(2)})`,
    ];
  });
});

/** Whatever can be seen with round corners that isn't a circle (a dot, a round button). */
const rounded = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("body *")].filter((el) => {
      const [corner, { width, height }] = [getComputedStyle(el).borderTopLeftRadius, el.getBoundingClientRect()];
      if (!width || parseFloat(corner) === 0 || el.closest(".tp, .xp, .switch")) return false;
      const circle = corner === "50%" || parseFloat(corner) >= Math.min(width, height) / 2;
      return !circle || Math.abs(width - height) > 2;
    }).map((el) => `.${el.className} has round corners`));

test("a sheet's head follows its corners, a chosen card keeps its own, and the Windows themes have none", async ({ page }) => {
  await open(page, "work");
  await page.getByRole("button", { name: "Chat settings", exact: true }).click();
  await page.getByRole("dialog").getByRole("region", { name: "May do", exact: true }).locator("> .cs-fold-head").click();
  const corner = (where: string) => page.locator(where).first().evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
  await inEach(page, ERAS, async (id) => [
    (await corner(".dialog-head")) !== (await corner(".dialog")) && "the sheet's head has corners of its own",
    id === "material-you" && (await corner(".cs-card.on")) !== (await corner(".cs-card:not(.on)")) && "a chosen card is a pill",
  ]);
  await inEach(page, WINDOWS, () => rounded(page));
});

test("Windows: square Settings, the system's own cobalt, and a preview with the bar the app has", async ({ page }) => {
  await open(page, "settings/appearance");
  await inEach(page, WINDOWS, () => rounded(page));
  const ground = (where: string) => page.locator(where).first().evaluate((el) => getComputedStyle(el).backgroundColor);
  await wear(page, "windows-8");
  expect(await ground('[data-theme-tile="windows-8"] .tp-bar')).toBe(await ground(".app .topbar"));
  await wear(page, "windows-phone");
  await bench(page, `<button class="btn primary">Allow</button>`);
  expect([await ground("#bench .btn"), await ground('[data-theme-tile="windows-phone"] .tp-you')]).toEqual(["rgb(0, 80, 239)", "rgb(0, 80, 239)"]);
});

test("beside a home indicator the bar under the chats goes on to the edge of the screen, its tabs clear of it", async ({ page }) => {
  await open(page, "work");
  await page.getByRole("button", { name: /^Show chats/ }).click();
  await expect(page.locator(".chat-sidebar.drawer .csb-foot")).toBeVisible();
  await page.evaluate(() => document.documentElement.style.setProperty("--safe-bottom", "34px"));
  await inEach(page, ERAS, () => page.evaluate(() => {
    const end = (where: string) => Math.max(...[...document.querySelectorAll(where)].map((el) => el.getBoundingClientRect().bottom));
    return [end(".csb-foot") < innerHeight && `the bar ends ${innerHeight - end(".csb-foot")}px above the edge`, end(".csb-foot .csb-tab") > innerHeight - 34 && "a tab lies under the indicator"];
  }));
});

test("iOS 27: plain chevrons in the list, a pressed button that looks it, and replies without a frame inside", async ({ page }) => {
  await open(page, "long");
  await wear(page, "ios27");
  const reply = (await page.locator(".msg.agent .bubble").last().boundingBox())!;
  const drawn = await photo(page);
  // From the page into the reply, short of its words: one step in colour, at its edge.
  const steps = span(reply.x - 8, reply.x + 9).filter((x) => apart(drawn(x, reply.y + reply.height / 2), drawn(x + 1, reply.y + reply.height / 2)) > 8);
  expect(steps, "where the reply's colour begins").toHaveLength(1);
  await page.getByRole("button", { name: /^Show chats/ }).click();
  await bench(page, `<div class="screen-bar"><button class="icon-btn">${PLUS}</button><button class="icon-btn on">${PLUS}</button></div>`);
  const face = (where: string) => page.locator(where).evaluate((el) => { const s = getComputedStyle(el); return [s.backgroundColor, s.backgroundImage, s.boxShadow]; });
  expect(await page.locator(".csb-fold").first().evaluate((el) => { const s = getComputedStyle(el); return [s.backgroundImage, s.boxShadow]; })).toEqual(["none", "none"]);
  expect(await face("#bench .on")).not.toEqual(await face("#bench .icon-btn:not(.on)"));
});

test("iOS 3 and iOS 6 are two systems", async ({ page }) => {
  await open(page, "work");
  const looks = [];
  for (const id of ["ios3", "ios6"]) {
    await wear(page, id);
    looks.push(await photo(page));
  }
  const { width, height } = page.viewportSize()!;
  const dots = span(0, height / 10).flatMap((y) => span(0, width / 10).map((x) => apart(looks[0](x * 10, y * 10), looks[1](x * 10, y * 10))));
  expect(dots.reduce((a, b) => a + b, 0) / dots.length, "how far apart the two screens are, dot for dot").toBeGreaterThan(5);
});

test("console wallpapers: Xbox's orb is whole and the brightest thing, Xbox 360's tabs keep to the margin, PS2's lights aren't cut", async ({ page }) => {
  await open(page, "home");
  await wear(page, "ps2");
  const bar = (await page.locator(".topbar").boundingBox())!;
  const lights = await photo(page, 90);
  const lit = (y: number) => Math.max(...span(56, 116).map((x) => luminance(lights(x, y))));
  // They shine at the foot of the bar, and have faded out before its edge.
  const foot = bar.y + bar.height;
  expect(Math.max(...span(foot - 14, foot).map(lit))).toBeGreaterThan(0.5);
  expect(Math.max(...span(foot - 2, foot).map(lit))).toBeLessThan(0.1);
  // The wallpaper by itself.
  await page.addStyleTag({ content: "#root, #root * { visibility: hidden !important; }" });
  await wear(page, "xbox");
  const { width, height } = page.viewportSize()!;
  const reactor = await photo(page);
  const [, x, y] = span(0, height).flatMap((y) => span(0, width).map((x) => [luminance(reactor(x, y)), x, y])).reduce((a, b) => (b[0] > a[0] ? b : a));
  // Dark on both sides of it: no part of the orb is off the screen.
  expect([luminance(reactor(1, y)), luminance(reactor(width - 2, y))].map((edge) => edge < luminance(reactor(x, y)) / 4), `the brightest dot, at ${x}, ${y}`).toEqual([true, true]);
  await wear(page, "xbox360");
  const blades = await photo(page);
  // The tabs stick out of the sides by the page's margin and no more: nothing sharp lies under the words.
  const edges = span(0, height).flatMap((y) => span(14, width - 15).filter((x) => apart(blades(x, y), blades(x + 1, y)) > 6).map((x) => `${x},${y}`));
  expect(edges.slice(0, 10), `${edges.length} sharp dots between the margins`).toEqual([]);
});
