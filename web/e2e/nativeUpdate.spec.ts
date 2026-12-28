import { test, expect } from "./fixtures";
import { appFiles, type AppTarget, type Platform } from "@crosstalk/shared/native";

const targets: [Platform, AppTarget][] = [
  ["ios", "ios-unsigned"], ["macos", "macos"], ["android", "android"],
  ["windows", "windows-arm64"], ["windows", "windows-x64"], ["linux", "deb"], ["linux", "flatpak"],
];

for (const [platform, target] of targets) test("manual app update for " + target, async ({ page, token }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per engine at phone width");
  const version = "1.1.0";
  const file = { name: appFiles(version)[target], size: 300, sha256: "a".repeat(64) };
  const offer = { version, minHub: "0.1.0", tag: "v0.19.2", notes: "- **Faster startup.** [The guide](https://example.com/guide)\n  has the steps.", files: { [target]: file } };
  let response = { ...offer, version: "1.0.0", files: {} };
  let refresh = false;
  await page.route("**/api/native*", async route => {
    refresh ||= new URL(route.request().url()).searchParams.get("refresh") === "1";
    await route.fulfill({ json: response });
  });
  await page.addInitScript(({ token, platform, target }) => {
    const actions: unknown[] = [];
    Object.defineProperty(window, "updateActions", { value: actions });
    Object.defineProperty(window, "crosstalkNative", { value: {
      platform, protocol: 1, draws: ["bar", "list", "tabs"], can: ["update." + target],
      app: { version: "1.0.0", build: 1 }, device: { name: "Studio", os: "Test" },
      look: { scheme: "light", textScale: 1, contrast: false, reduceMotion: true, reduceTransparency: false },
      post(json: string) {
        const msg = JSON.parse(json);
        if (msg.t === "setting") actions.push(msg);
      },
    } });
    window.crosstalkNativeSession = { t: "session", machines: [{ key: "", url: location.origin, token, name: "Studio", home: true }] };
  }, { token, platform, target });
  await page.goto("/");
  await page.waitForFunction(() => !!window.crosstalkNativeReceive);
  await page.evaluate(() => window.crosstalkNativeReceive!(JSON.stringify({ t: "go", url: "#/settings/device" })));
  const area = page.locator("#this-app + .list-group");
  const check = area.getByRole("button", { name: "Check now" });
  await expect(area.getByRole("status")).toHaveText("Up to date");
  response = { ...offer, minHub: "9.9.9" };
  await check.click();
  await expect(area.getByRole("status")).toContainText(/^A newer app is out\. Update Crosstalk on .+ to 9\.9\.9 first/);
  expect(refresh).toBe(true);
  response = { ...offer, files: {} };
  await check.click();
  await expect(area.getByRole("status")).toHaveText("A newer version is out, but not for this device yet.");
  response = { ...offer, files: { [target]: { ...file, name: "../other" } } };
  await check.click();
  await expect(area.getByRole("status")).toContainText("Couldn't look for a newer app.");
  response = offer;
  await check.click();
  await expect(area.getByRole("status")).toContainText("Crosstalk 1.1.0");
  // The notes read like the hub's own, without their formatting marks.
  const notes = area.getByRole("group", { name: "What's new in 1.1.0" });
  await expect(notes).toContainText("Faster startup. The guide has the steps.");
  await expect(notes.getByRole("link", { name: "The guide" })).toHaveAttribute("href", "https://example.com/guide");
  // They run under the button, as wide as the row, and the words of the last row line up with the others'.
  const place = await area.evaluate((el) => {
    const words = (text: string) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) if (node.textContent === text) {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect();
      }
      throw Error("No " + text);
    };
    const [box, button] = [".machine-update-notes", ".btn.primary"].map((s) => el.querySelector(s)!.getBoundingClientRect());
    return { below: box.top - button.bottom, right: box.right - button.right, indent: words("Sign out of this app").left - words("Crosstalk").left };
  });
  expect(place.below).toBeGreaterThanOrEqual(0);
  expect(Math.abs(place.right)).toBeLessThanOrEqual(1);
  expect(Math.abs(place.indent)).toBeLessThanOrEqual(2);
  const actions = () => page.evaluate(() => Reflect.get(window, "updateActions"));
  expect(await actions()).toEqual([]);
  await area.getByRole("button", { name: "Update", exact: true }).click();
  expect(await actions()).toEqual([{ t: "setting", act: "native.update", value: offer.tag }]);
});

test("an app that updates itself is told of a newer version, says how far it is, and can go in at once", async ({ page, token }) => {
  test.skip(!/-(320|390)$/.test(test.info().project.name), "Phone widths");
  const version = "1.1.0";
  const release = { version, minHub: "0.1.0", tag: "v0.19.2", notes: "- **Faster startup.**", files: { macos: { name: appFiles(version).macos, size: 300, sha256: "a".repeat(64) } } };
  let known: object = { ...release, version: "1.0.0", files: {} };
  await page.route("**/api/native*", (route) => route.fulfill({ json: known }));
  await page.clock.install();
  await page.addInitScript(({ token }) => {
    const actions: unknown[] = [];
    Object.defineProperty(window, "updateActions", { value: actions });
    localStorage.setItem("crosstalk.native.version.v1", "0.9.0");
    Object.defineProperty(window, "crosstalkNative", { value: {
      platform: "macos", protocol: 1, draws: ["bar", "list"], can: ["update.macos", "update.self"],
      app: { version: "1.0.0", build: 1 }, device: { name: "Studio", os: "Test" },
      look: { scheme: "dark", textScale: 1, contrast: false, reduceMotion: true, reduceTransparency: false },
      post(json: string) {
        const msg = JSON.parse(json);
        if (msg.t === "setting") actions.push([msg.act, msg.value]);
      },
    } });
    window.crosstalkNativeSession = { t: "session", machines: [{ key: "", url: location.origin, token, name: "Studio", home: true }] };
  }, { token });
  const say = (update: object) => page.evaluate((m) => window.crosstalkNativeReceive!(JSON.stringify({ t: "update", auto: true, step: "none", ...m })), update);
  const actions = () => page.evaluate(() => (Reflect.get(window, "updateActions") as unknown[]).splice(0));
  await page.goto("/");
  await page.waitForFunction(() => !!window.crosstalkNativeReceive);
  // The version before this one opened here last: it says once that it changed.
  await expect(page.locator(".toast")).toContainText("The app updated itself to version 1.0.0.");
  await say({});
  await page.evaluate(() => window.crosstalkNativeReceive!(JSON.stringify({ t: "go", url: "#/settings/device" })));
  const area = page.locator("#this-app + .list-group");
  await expect(area.getByRole("status")).toHaveText("Up to date");
  const auto = area.getByRole("checkbox", { name: /^Update by itself/ });
  await expect(auto).toBeChecked();
  // Nothing newer: the app hears nothing. Then there is something, and it hears of it once, without anyone looking.
  await page.clock.runFor(21_000);
  expect(await actions()).toEqual([]);
  known = release;
  await page.clock.runFor(31 * 60_000);
  await expect.poll(actions).toEqual([["native.update.found", "v0.19.2"]]);
  await page.clock.runFor(61 * 60_000);
  expect(await actions()).toEqual([]);

  await say({ step: "getting", version, percent: 40 });
  await expect(area.getByRole("status")).toHaveText("Getting Crosstalk 1.1.0…");
  await expect(area.locator(".upload-bar > span")).toHaveCSS("transform", /matrix\(0\.4,/);
  await say({ step: "ready", version });
  await expect(area.getByRole("status")).toContainText("Crosstalk 1.1.0 is here");
  await expect(area.getByRole("status")).toContainText("It starts by itself when you aren't using the app.");
  if (process.env.CT_SHOTS) await page.screenshot({ path: `${process.env.CT_SHOTS}/${test.info().project.name}-own-update.png` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await area.getByRole("button", { name: "Restart now" }).click();
  await auto.click();
  expect(await actions()).toEqual([["native.update.now", undefined], ["native.update.auto", false]]);
  // The switch shows what the app says.
  await say({ step: "ready", version, auto: false });
  await expect(auto).not.toBeChecked();

  await say({ step: "failed", version, why: "It didn’t start on this Mac, so the version before it is back." });
  await expect(area.getByRole("status")).toContainText("Crosstalk 1.1.0 didn't install");
  await expect(area.getByRole("status")).toContainText("the version before it is back");
  await area.getByRole("button", { name: "Try again" }).click();
  expect(await actions()).toEqual([["native.update", "v0.19.2"]]);
});

test("an app about to restart hears whether that would take something away", async ({ page, token, request }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per engine at phone width");
  // (What a test leaves behind, the fixtures take away.)
  const chat = await (await request.post("http://127.0.0.1:8451/api/chats", { headers: { authorization: `Bearer ${token}` }, data: { provider: "claude", name: "Half a thought" } })).json();
  await page.addInitScript((token) => {
    Object.defineProperty(window, "crosstalkNative", { value: {
      platform: "macos", protocol: 1, draws: [], can: ["update.macos", "update.self"], app: { version: "1.0.0", build: 1 }, device: { name: "Studio", os: "Test" },
      look: { scheme: "dark", textScale: 1, contrast: false, reduceMotion: true, reduceTransparency: false }, post() {},
    } });
    window.crosstalkNativeSession = { t: "session", machines: [{ key: "", url: location.origin, token, name: "Studio", home: true }] };
  }, token);
  await page.goto("/");
  await page.waitForFunction(() => !!window.crosstalkNativeBusy);
  const busy = () => page.evaluate(() => window.crosstalkNativeBusy!());
  await expect(page.locator(".topbar")).toBeVisible();
  expect(await busy()).toBe(false);
  await page.evaluate((id) => { location.hash = "#/room/" + id; }, chat.id);
  const box = page.locator(".composer textarea");
  await expect(box).toBeVisible();
  // Words are kept as they're typed, so they don't hold it up.
  await box.fill("half a thought");
  await expect.poll(busy).toBe(false);
  // A file that waits to be sent would be gone.
  await page.locator('.composer input[type="file"]').first().setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
  await expect.poll(busy).toBe(true);
});

test("an app from TestFlight leaves its updates to TestFlight", async ({ page, token }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per engine at phone width");
  let asked = 0;
  await page.route("**/api/native*", (route) => (asked++, route.fulfill({ status: 503, json: { error: "offline" } })));
  await page.addInitScript((token) => {
    Object.defineProperty(window, "crosstalkNative", { value: {
      platform: "ios", protocol: 1, draws: ["bar", "list", "tabs"], can: ["update.testflight"],
      app: { version: "1.0.1", build: 1 }, device: { name: "Phone", os: "Test" },
      look: { scheme: "light", textScale: 1, contrast: false, reduceMotion: true, reduceTransparency: false }, post() {},
    } });
    window.crosstalkNativeSession = { t: "session", machines: [{ key: "", url: location.origin, token, name: "Studio", home: true }] };
  }, token);
  await page.goto("/");
  await page.waitForFunction(() => !!window.crosstalkNativeReceive);
  await page.evaluate(() => window.crosstalkNativeReceive!(JSON.stringify({ t: "go", url: "#/settings/device" })));
  const area = page.locator("#this-app + .list-group");
  await expect(area).toContainText("Version 1.0.1");
  await expect(area).toContainText("Updates come through TestFlight.");
  await expect(area.getByRole("button", { name: "Check now" })).toHaveCount(0);
  expect(asked).toBe(0);
});

const browsers = {
  Mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  Windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
};

test("a browser downloads its device's app from the newest release in one tap", async ({ page }) => {
  test.skip(!/-(390|1440)$/.test(test.info().project.name), "A phone and a computer");
  const names = appFiles("1.0.0");
  const file = (target: AppTarget) => ({ name: names[target], size: 12_400_000, sha256: "a".repeat(64) });
  let answer: object | null = { version: "1.0.0", minHub: "0.1.0", tag: "v0.17.0", notes: "", files: { "windows-x64": file("windows-x64"), "windows-arm64": file("windows-arm64") } };
  let asked = 0;
  await page.route("**/api/native*", (route) => (asked++, answer ? route.fulfill({ json: answer }) : route.fulfill({ status: 503, json: { error: "offline" } })));
  const open = async (device: keyof typeof browsers) => {
    await page.addInitScript((ua) => {
      Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => ua });
      Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 0 });
    }, browsers[device]);
    await page.goto("/#/settings/device");
    await page.reload();
    const offer = page.locator("details.get-app");
    await expect(offer).toHaveText(new RegExp(`^Get the app for ${device}`));
    const before = asked;
    await offer.locator("summary").click();
    await expect.poll(() => asked).toBe(before + 1);
    return offer;
  };
  let offer = await open("Windows");
  const links = offer.getByRole("link");
  await expect(links).toHaveText(["Download for Intel or AMD (12 MB)", "Download for Arm (12 MB)"]);
  expect(await links.evaluateAll((all) => all.map((a) => a.getAttribute("href")))).toEqual([
    "https://github.com/channelramble/crosstalk-app/releases/download/v0.17.0/Crosstalk-windows-x64-setup.exe",
    "https://github.com/channelramble/crosstalk-app/releases/download/v0.17.0/Crosstalk-windows-arm64-setup.exe",
  ]);
  // They look like buttons, not like underlined links.
  expect(await links.first().evaluate((a) => getComputedStyle(a).textDecorationLine)).toBe("none");
  // Never wider than the page, and nothing cut off.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  // The newest version has none for this device: it says so instead of a link that leads nowhere.
  offer = await open("Mac");
  await expect(offer).toContainText("The newest version has no app for Mac yet.");
  await expect(offer.getByRole("link")).toHaveCount(0);
  // The machine can't say: the page with all the files, and which one it is.
  answer = null;
  offer = await open("Mac");
  await expect(offer).toContainText("Choose Crosstalk-macos.zip on Crosstalk's download page.");
  await expect(offer.getByRole("link")).toHaveAttribute("href", "https://github.com/channelramble/crosstalk-app/releases/latest");
});
