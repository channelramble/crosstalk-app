import type { Page } from "@playwright/test";
import type { ChatList, Chrome, Host, ToPage, ToApp } from "@crosstalk/shared/native";
import { SETTINGS_PAGES } from "@crosstalk/shared";
import { test, expect } from "./fixtures";

declare global {
  interface Window {
    nativeEvents: ToApp[];
  }
}

const HUB = "http://127.0.0.1:8451";
async function launch(page: Page, token: string, protocol = 1, draws = ["bar","tabs","list","menus","alerts","future"], compact = false, more: Partial<Host> = {}) {
  await page.addInitScript(({ token, protocol, draws, compact, more }) => {
    localStorage.removeItem("crosstalk.conn.v1");
    window.nativeEvents = [];
    Object.defineProperty(window, "crosstalkNative", { value: Object.freeze({
      platform: "ios", protocol, draws, can: ["share","save","preview","resizes","badge","haptics","later",...(compact ? ["listOutlines"] : [])],
      app: { version: "1.0", build: 1, settings: [{ act: "launch", label: "Start when I sign in" }] },
      device: { name: "Phone", os: "Test" },
      look: { scheme: "light", textScale: 1, contrast: false, reduceMotion: true, reduceTransparency: false },
      ...more,
      post(json: string) {
        const value = JSON.parse(json);
        if (value.t === "session") for (const m of value.machines) delete m.token;
        window.nativeEvents.push(value);
      },
    }) });
    window.crosstalkNativeSession = { t: "session", machines: [{ key: "", url: location.origin, token, name: "Phone", home: true }] };
  }, { token, protocol, draws, compact, more });
  await page.goto("/");
  await page.waitForFunction(() => window.nativeEvents?.some(m => m.t === "chrome" && m.screen.id === "home"), undefined, { polling: 100 });
}
function last<T extends ToApp["t"]>(page: Page, t: T) {
  return page.evaluate(t => window.nativeEvents.findLast(m => m.t === t), t) as Promise<Extract<ToApp, { t: T }> | undefined>;
}
const send = (page: Page, value: ToPage) => page.evaluate(v => window.crosstalkNativeReceive!(JSON.stringify(v)), value);
const act = (page: Page, act: string, value?: string) => send(page, { t: "act", act, value });
const rows = (list?: ChatList) => list?.sections.flatMap(s => s.rows) ?? [];
async function screen(page: Page, id: string): Promise<Chrome> {
  await expect.poll(async () => { const now = (await last(page, "chrome"))?.screen; return now && !now.modal ? now.id : null; }).toBe(id);
  return (await last(page, "chrome"))!;
}
/** One of the page's sheets stands over the screen. */
async function covered(page: Page): Promise<Chrome> {
  await expect.poll(async () => (await last(page, "chrome"))?.screen.modal).toBe(true);
  return (await last(page, "chrome"))!;
}
const headers = (token: string) => ({ authorization: "Bearer " + token });
test.beforeEach(() => test.skip(!/-390$/.test(test.info().project.name), "Once per engine at phone width"));

test("native navigation, sheets, reversible controls and secure sign-out", async ({ page, token, request }) => {
  const room = await (await request.post(HUB + "/api/chats", { headers: headers(token), data: { provider: "codex", name: "Garden" } })).json();
  try {
    await launch(page, token);
    expect(await page.evaluate(() => [window.nativeEvents[0].t, "crosstalkNativeSession" in window, localStorage.getItem("crosstalk.machines.v1"), localStorage.getItem("crosstalk.conn.v1")])).toEqual(["ready", false, null, null]);
    await expect(page.locator(".topbar")).toBeHidden();
    await expect(page.locator(".chat-sidebar")).toHaveCount(0);
    await expect.poll(async () => rows(await last(page, "list")).some(r => r.title === "Garden")).toBe(true);
    const list = (await last(page, "list"))!;
    const section = list.sections.find(s => s.rows.some(r => r.title === "Garden"))!;
    if (section.act) {
      await act(page, section.act);
      await expect.poll(async () => (await last(page, "list"))?.sections.find(s => s.id === section.id)?.folded).toBe(true);
      await act(page, section.act);
    }
    await act(page, list.search.act, "nonexistent title");
    await expect.poll(async () => rows(await last(page, "list")).length).toBe(0);
    await act(page, list.search.act, "");
    await expect.poll(async () => rows(await last(page, "list")).length).toBeGreaterThan(0);
    const row = rows(list).find(r => r.title === "Garden")!;
    await act(page, row.swipe.start[0].act);
    await expect.poll(async () => rows(await last(page, "list")).find(r => r.id === row.id)?.pinned).toBe(true);
    await act(page, row.act);
    const chat = await screen(page, "room");
    await expect.poll(async () => (await last(page, "chrome"))?.screen.titleAct).toBeTruthy();
    const bar = (await last(page, "chrome"))!;
    await act(page, bar.screen.titleAct!);
    const cancel = (await last(page, "alert"))!;
    await send(page, { t: "reply", id: cancel.id, value: null });
    expect((await last(page, "chrome"))?.screen.title).toBe("Garden");
    await act(page, bar.screen.titleAct!);
    const save = (await last(page, "alert"))!;
    await send(page, { t: "reply", id: save.id, value: { button: "save", text: "Window garden" } });
    await expect.poll(async () => (await last(page, "chrome"))?.screen.title).toBe("Window garden");
    await act(page, bar.more.find(i => i.label.includes("Share"))!.act);
    expect(await last(page, "share")).toMatchObject({ url: "http://127.0.0.1:5198/#/room/" + room.id });
    await send(page, { t: "compose", room: room.id, attachments: [], text: "A draft" });
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("A draft");
    await act(page, chat.trailing.find(i => i.label === "Chat settings")!.act);
    const sheet = await covered(page);
    // The sheet has its title and buttons itself, and ends below the app's bar however long it is.
    const card = page.getByRole("dialog", { name: "Chat settings" });
    await expect(card.getByRole("heading", { name: "Chat settings" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Close" })).toBeVisible();
    await send(page, { t: "state", active: true, width: 390, insets: { top: 100, bottom: 34, left: 0, right: 0 } });
    await card.locator(".dialog-body").evaluate(el => { const long = document.createElement("div"); long.style.height = "3000px"; el.append(long); });
    const { height } = page.viewportSize()!;
    await expect.poll(async () => { const box = await card.boundingBox(); return !!box && box.y >= 108 && Math.abs(box.y + box.height - height) < 1; }).toBe(true);
    // Behind it the chat stays in the app's bar, everything off but the way back.
    expect(sheet.screen).toMatchObject({ id: "room", title: "Window garden", modal: true });
    expect(sheet.back).toMatchObject({ label: "Close" });
    const behind = [...sheet.trailing, ...sheet.more, ...sheet.commands.flatMap(g => g.items)];
    expect(behind.length).toBeGreaterThan(3);
    expect(behind.filter(i => !i.off)).toEqual([]);
    await act(page, chat.trailing.find(i => i.label === "Chat settings")!.act);
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await act(page, sheet.back!.act);
    await screen(page, "room");
    await act(page, bar.back!.act);
    await screen(page, "home");
    for (const id of ["bookmarks", "terminal", "screen", "settings"]) {
      const item = list.foot.find(i => i.act === "view." + id);
      if (item) { await act(page, item.act); await screen(page, id); }
    }
    await page.evaluate(async () => (await import("/src/store.ts")).useStore.getState().disconnect());
    await expect.poll(async () => (await last(page, "session"))?.machines).toEqual([]);
  } finally { await request.delete(HUB + "/api/rooms/" + room.id, { headers: headers(token) }); }
});

test("future capabilities, system changes, customized colours and a full web theme", async ({ page, token }) => {
  await launch(page, token, 9);
  // As the web app looks everywhere else, until the person picks the system's own look.
  expect(await last(page, "look")).toMatchObject({ mode: "theme", scheme: "dark", colors: { page: "#000000" } });
  await send(page, { t: "go", url: "#/settings/device" });
  await page.getByRole("button", { name: "Follow system appearance" }).click();
  expect(await last(page, "look")).toMatchObject({ mode: "platform", scheme: "light" });
  await send(page, { t: "look", scheme: "dark", contrast: false, reduceMotion: true, reduceTransparency: false, textScale: 1 });
  expect(await last(page, "look")).toMatchObject({ mode: "platform", scheme: "dark" });
  const theme = (name: string) => page.evaluate(async id => {
    const { currentTheme, setTheme } = await import("/src/themeDevice.ts");
    setTheme({ ...currentTheme(), theme: id });
  }, name);
  await theme("paper");
  expect(await last(page, "look")).toMatchObject({ mode: "theme", scheme: "light" });
  await theme("ios6");
  expect(await last(page, "look")).toMatchObject({ mode: "web" });
  await expect(page.locator(".topbar")).toBeVisible();
  await theme("oled");
  await expect(page.locator(".topbar")).toBeHidden();
  expect(await page.locator("html").getAttribute("data-native-draws")).not.toContain("future");
});

test("an older app drawing just the bar keeps the browser list", async ({ page, token }) => {
  await launch(page, token, 1, ["bar"]);
  const chrome = await screen(page, "home");
  await act(page, chrome.trailing.find(i => i.label.startsWith("Show chats"))!.act);
  await expect(page.locator(".chat-sidebar")).toBeVisible();
  expect(await last(page, "list")).toBeUndefined();
});

test("a busy list of 300 chats stays still while typing", async ({ page, token, request }) => {
  const room = await (await request.post(HUB + "/api/chats", { headers: headers(token), data: { provider: "codex", name: "Garden" } })).json();
  try {
    await page.route("**/api/state", async route => {
      const s = await (await route.fetch()).json();
      const member = s.members.find((m: { roomId: string }) => m.roomId === room.id);
      s.rooms = Array.from({ length: 300 }, (_, i) => i === 0 ? room : { ...room, id: "garden" + i, name: "Plot " + i });
      s.members = s.rooms.map((r: { id: string }, i: number) => i === 0 ? member : { ...member, id: "member" + i, roomId: r.id, status: i % 3 === 0 ? "working" : "idle" });
      await route.fulfill({ json: s });
    });
    await launch(page, token, 1, undefined, true);
    await expect.poll(async () => rows(await last(page, "list")).length).toBe(300);
    const compact = (await last(page, "list"))!;
    expect(compact.outlines?.codex.path).toMatch(/^M/);
    expect(rows(compact).every(row => row.mark?.name === "codex" && !row.mark.path)).toBe(true);
    expect(JSON.stringify(compact).length).toBeLessThan(350000);
    await act(page, rows(await last(page, "list")).find(r => r.title === "Garden")!.act);
    await screen(page, "room");
    const box = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(box).toBeVisible();
    await expect.poll(async () => rows(await last(page, "list")).some(r => r.selected)).toBe(true);
    const result = await box.evaluate(async (el: HTMLTextAreaElement) => {
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      await frame(); await frame();
      const initial = window.nativeEvents.filter(m => m.t === "list").length;
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      const times = [];
      for (let i = 0; i < 40; i++) {
        const start = performance.now();
        set.call(el, el.value + "a");
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: "a", inputType: "insertText" }));
        times.push(performance.now() - start);
        await frame();
      }
      return { extraLists: window.nativeEvents.filter(m => m.t === "list").length - initial, msPerInputP95: times.sort((a, b) => a - b)[37] };
    });
    console.log("300 chats, 40 input events", result);
    await expect(box).toHaveValue("a".repeat(40));
    expect(result.extraLists).toBe(0);
  } finally { await request.delete(HUB + "/api/rooms/" + room.id, { headers: headers(token) }); }
});

test("native menus accept only current items, dismiss cleanly and ignore unknown frames", async ({ page, token }) => {
  await launch(page, token);
  await expect.poll(async () => (await last(page, "list"))?.new.some(i => i.label === "Codex")).toBe(true);
  const command = (await last(page, "chrome"))!.commands.find(group => group.id === "file")!.items[0];
  await act(page, command.act);
  const menu = (await last(page, "menu"))!;
  const choice = menu.items.find(i => i.label === "Codex")!;
  expect(choice).toBeTruthy();
  await send(page, { t: "reply", id: menu.id, value: "view.settings" });
  await send(page, { t: "reply", id: menu.id, value: choice.act });
  await page.evaluate(() => {
    window.crosstalkNativeReceive!("not-json");
    window.crosstalkNativeReceive!(JSON.stringify({ t: "future", action: "open" }));
    window.crosstalkNativeReceive!(JSON.stringify({ t: "go", url: "javascript:void(0)" }));
  });
  expect((await last(page, "chrome"))?.screen.id).toBe("home");
  await act(page, command.act);
  const again = (await last(page, "menu"))!;
  expect(again.id).not.toBe(menu.id);
  await send(page, { t: "reply", id: again.id, value: choice.act });
  const sheet = await covered(page);
  await act(page, "view.settings");
  expect((await last(page, "chrome"))?.screen.modal).toBe(true);
  await act(page, sheet.back!.act);
  await screen(page, "home");
});

test("settings, app controls, an agent and navigation from a notification", async ({ page, token }) => {
  await launch(page, token);
  await send(page, { t: "go", url: "#/settings/device" });
  await screen(page, "settings");
  await expect(page.getByRole("heading", { name: "This app" })).toBeVisible();
  await expect(page.getByText("Version 1.0", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Start when I sign in" }).click();
  expect(await last(page, "setting")).toMatchObject({ act: "launch" });
  // The app says what its rows are now: a switch follows it, and one about notifications is with them.
  await expect(page.getByText("This app can't show notifications.")).toBeVisible();
  const alerts = { act: "alerts", label: "Notifications on this device", hint: "Sounds and the lock screen", about: "notifications" as const };
  await send(page, { t: "settings", items: [{ act: "launch", label: "Start when I sign in", on: false }, { ...alerts, on: false }] });
  const start = page.getByRole("checkbox", { name: "Start when I sign in" });
  await expect(start).not.toBeChecked();
  const notes = page.getByRole("checkbox", { name: alerts.label });
  await page.getByText(alerts.label).click();
  await expect(notes).toBeChecked();
  expect(await last(page, "setting")).toMatchObject({ act: "alerts", value: true });
  // Refused in the system's own question: the app puts it back.
  await send(page, { t: "settings", items: [{ act: "launch", label: "Start when I sign in", on: true }, { ...alerts, on: false }] });
  await expect(notes).not.toBeChecked();
  await expect(start).toBeChecked();
  const under = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".settings-heading, label.settings-page-row")].map(e => e.textContent!.trim()));
  expect(under.findIndex(t => t.startsWith("Notifications on this device"))).toBe(under.indexOf("Notifications") + 1);
  // The app draws the bar, and has its own place for it.
  await expect(page.getByText("Navigation at the bottom")).toHaveCount(0);
  const settings = await screen(page, "settings");
  await act(page, settings.back!.act);
  await expect.poll(async () => (await last(page, "chrome"))?.screen.title).toBe("Settings");
  await page.evaluate(async () => (await import("/src/store.ts")).useStore.getState().openAgent("codex"));
  expect((await screen(page, "agent")).screen.title).toBe("Codex");
});

test("a covered web view can drive the list and distinguish OLED from system colors", async ({ page, token }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => document.hidden ? 0 : frame(callback);
  });
  await launch(page, token);
  await expect.poll(async () => !!(await last(page, "list"))?.foot.length).toBe(true);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await send(page, { t: "go", url: "#/settings/device" });
  const system = page.getByRole("button", { name: "Follow system appearance" });
  await expect(system).toHaveAttribute("aria-pressed", "false");
  const black = { mode: "theme", scheme: "dark", colors: { page: "#000000" } };
  expect(await last(page, "look")).toMatchObject(black);
  await system.click();
  await expect(system).toHaveAttribute("aria-pressed", "true");
  expect(await last(page, "look")).toMatchObject({ mode: "platform", scheme: "light" });
  await page.locator('[data-theme-tile="oled"]').click();
  await expect(system).toHaveAttribute("aria-pressed", "false");
  expect(await last(page, "look")).toMatchObject(black);
});

test("an app's list has the agents, their limits, the counts and the pictures of the page's first screen", async ({ page, token, request }) => {
  const group = await (await request.post(HUB + "/api/chats/group", {
    headers: headers(token), data: { name: "Greenhouse", members: [{ provider: "claude" }, { provider: "codex" }] },
  })).json();
  try {
    await page.route("**/api/state", async route => {
      const state = await (await route.fetch()).json();
      const at = Date.now();
      state.usage = [{ provider: "codex", accountId: "default", account: null, plan: null, credits: null, note: null, updatedAt: at,
        windows: [{ label: "5-hour limit", usedPercent: 74, resetsAt: at + 2 * 3600_000 }, { label: "Weekly", usedPercent: 93.4, resetsAt: null }] }];
      state.members.find((m: { roomId: string; provider: string }) => m.roomId === group.id && m.provider === "codex").status = "working";
      await route.fulfill({ json: state });
    });
    await launch(page, token);
    await expect.poll(async () => rows(await last(page, "list")).find(r => r.title === "Greenhouse")?.state).toBe("working");
    const list = (await last(page, "list"))!;
    for (const s of list.sections) expect(s.count).toBe(s.rows.length);
    expect(list.agents?.map(a => a.title)).toEqual(["Claude Code", "Codex"]);
    // As on the page: a number near its end is said in another colour.
    expect(list.agents![1].limits).toEqual([
      { label: "5-hour limit", percent: 74, level: "warn", line: expect.stringMatching(/^(2 h|1 h 59 min)/) },
      { label: "Weekly", percent: 93, level: "full", line: "" },
    ]);
    // The pictures come in the look's colours, a group's from its first two agents.
    const row = rows(list).find(r => r.title === "Greenhouse")!;
    const color = expect.stringMatching(/^#[0-9a-f]{6}$/i);
    expect(row.marks?.map(m => m.name)).toEqual(["claude", "codex"]);
    for (const mark of [...row.marks!, ...list.agents!.map(a => a.mark)]) expect(mark.tile).toEqual({ ink: color, fill: color, edge: color });
    await send(page, { t: "go", url: "#/settings/device" });
    await page.locator('[data-theme-tile="light"]').click();
    await expect.poll(async () => (await last(page, "list"))?.agents?.[1].mark.tile?.fill !== list.agents![1].mark.tile?.fill).toBe(true);
    await act(page, list.agents![1].act);
    expect((await screen(page, "agent")).screen.title).toBe("Codex");
    // What's searched for stands alone.
    await act(page, list.search.act, "Greenhouse");
    await expect.poll(async () => (await last(page, "list"))?.agents === undefined).toBe(true);
  } finally { await request.delete(HUB + "/api/rooms/" + group.id, { headers: headers(token) }); }
});

test("an older room, a missing chat and the setup and devices links use the current bar", async ({ page, token, request }) => {
  const room = await (await request.post(HUB + "/api/rooms", {
    headers: headers(token), data: { name: "Seed library", mode: "direct" },
  })).json();
  try {
    // Current hubs promote every room to a group chat. Emulate an old hub's state response.
    await page.route("**/api/state", async route => {
      const state = await (await route.fetch()).json();
      delete state.rooms.find((r: { id: string }) => r.id === room.id).chat;
      await route.fulfill({ json: state });
    });
    await page.route(`**/api/rooms/${room.id}/history**`, async route => {
      const history = await (await route.fetch()).json();
      delete history.room.chat;
      await route.fulfill({ json: history });
    });
    await launch(page, token);
    await send(page, { t: "go", url: "#/room/" + room.id });
    const bar = await screen(page, "room");
    expect(bar.screen.title).toBe("Seed library");
    expect(bar.trailing.map(i => i.label)).toContain("Team and permissions");
    await act(page, bar.back!.act);
    await screen(page, "home");
    await send(page, { t: "go", url: "#/room/no-such-chat" });
    await screen(page, "missing");
    await act(page, bar.trailing.find(i => i.label === "Team and permissions")!.act);
    expect((await last(page, "chrome"))?.screen.id).toBe("missing");
    for (const destination of ["setup", "devices"]) {
      await send(page, { t: "go", url: "#/" + destination });
      await screen(page, "settings");
      await expect.poll(async () => (await last(page, "chrome"))?.back?.label).toBe("Back to Settings");
      await act(page, (await last(page, "chrome"))!.back!.act);
      await expect.poll(async () => (await last(page, "chrome"))?.screen.title).toBe("Settings");
    }
  } finally { await request.delete(HUB + "/api/rooms/" + room.id, { headers: headers(token) }); }
});

test("native commands use real marks, keep root tabs out of rooms and preserve shares during a sheet", async ({ page, request, token }) => {
  const make = async (name: string) => (await request.post(HUB + "/api/chats", { headers: headers(token), data: { provider: "codex", name } })).json();
  const a = await make("Planter");
  const b = await make("Herbs");
  try {
    await launch(page, token);
    await expect.poll(async () => (await last(page,"chrome"))?.tabs.some(t => t.act === "view.rooms" && t.on)).toBe(true);
    const row = rows(await last(page,"list")).find(row => row.title === "Planter")!;
    expect(row.mark?.box).toBe("0 0 24 24");
    expect(row.mark?.path).toContain("a 6.105 6.105 0 0 1 3.046 -.415");
    await act(page,row.act);
    const room = await screen(page,"room");
    expect(room.tabs).toEqual([]);
    const chat = room.trailing.find(item => item.label === "Chat settings")!;
    expect(chat.icon?.path?.split("M").length).toBeGreaterThan(2);
    await expect.poll(async () => (await last(page,"chrome"))!.commands.flatMap(g => g.items.map(i => i.label))).toEqual(
      expect.arrayContaining(["Next chat","Previous chat","Find in this chat","Search chats","Pin","Rename chat","Duplicate chat","Larger text","Smaller text","Reload"]));
    await act(page,chat.act);
    await covered(page);
    for (const text of ["Keep basil","and thyme"]) await send(page, {t:"compose", text, room:a.id, attachments:[]});
    const box = page.getByRole("textbox",{name:"Message",exact:true});
    await act(page,(await last(page,"chrome"))!.back!.act);
    await screen(page,"room");
    await expect(box).toHaveValue("Keep basil\nand thyme");
    await act(page,chat.act);
    await covered(page);
    await send(page,{t:"go", url:"#/room/"+b.id, machine:""});
    await expect.poll(async () => (await last(page,"chrome"))?.screen.title).toBe("Herbs");
    await expect(box).toHaveValue("");
    await send(page,{t:"go",url:"#/room/"+a.id});
    await expect(box).toHaveValue("Keep basil\nand thyme");
    await act(page,(await last(page,"chrome"))!.back!.act);
    await screen(page,"home");
    await expect.poll(async () => rows(await last(page,"list")).some(row => row.selected)).toBe(false);
  } finally {
    for (const room of [a,b]) await request.delete(HUB + "/api/rooms/" + room.id, {headers:headers(token)});
  }
});

test("a covered chat leaves replies unread until visible, and list Back leaves the room", async ({page,request,token}) => {
  const room = await (await request.post(HUB + "/api/chats", { headers: headers(token), data: {provider:"codex",name:"Seed trays"} })).json();
  const reads: number[] = [];
  await page.route("**/api/rooms/"+room.id+"/read", async route => {
    const at = route.request().postDataJSON().at;
    reads.push(at);
    await route.fulfill({json:{...room, readAt:at}});
  });
  await launch(page, token);
  const visible = (active: boolean) => send(page, {t:"state", active, width:390, insets:{top:72,left:0,right:0,bottom:30}});
  const reply = (at: number) => page.evaluate(async ({id,at}) => {
    const {hubStore} = await import("/src/store.ts");
    hubStore("")!.setState(s => ({rooms:{...s.rooms,[id]:{...s.rooms[id],lastReplyAt:at,readAt:0}}}));
  }, {id:room.id,at});
  await send(page,{t:"go",url:"#/room/"+room.id});
  const bar = await screen(page,"room");
  await visible(false);
  await reply(100);
  await expect.poll(async () => rows(await last(page,"list")).some(r => r.unread)).toBe(true);
  expect(reads).toEqual([]);
  await visible(true);
  await expect.poll(() => reads).toEqual([100]);
  await act(page,bar.back!.act);
  await screen(page,"home");
  await reply(200);
  await expect.poll(async () => rows(await last(page,"list")).some(r => r.unread)).toBe(true);
  expect(reads).toEqual([100]);
});

test("the hub hears when the app goes behind others, though its page still shows", async ({page,token}) => {
  const told: boolean[] = [];
  await page.routeWebSocket("**/api/ws?**", ws => {
    const hub = ws.connectToServer();
    ws.onMessage(data => {
      const event = JSON.parse(String(data));
      if (event.t === "presence") told.push(event.visible);
      hub.send(data);
    });
  });
  await launch(page,token);
  const inFront = (active: boolean) => send(page,{t:"state",active,width:390,insets:{top:0,left:0,right:0,bottom:0}});
  await expect.poll(() => told).toEqual([true]);
  await inFront(false);
  await expect.poll(() => told).toEqual([true,false]);
  // A connection made meanwhile says the same.
  await page.evaluate(async () => (await import("/src/store.ts")).useStore.getState().reconnectNow());
  await inFront(true);
  await expect.poll(() => told.at(-1)).toBe(true);
});

test("shared text is safe with the page at once, waits for its chat and a message on its way, and comes through a reload", async ({page,request,token}) => {
  const make = async (name: string) => (await request.post(HUB + "/api/chats", { headers: headers(token), data: { provider: "codex", name } })).json();
  const [a,b] = [await make("Compost"), await make("Orchard rows")];
  const box = page.getByRole("textbox",{name:"Message",exact:true});
  const receipt = async (id: string) => page.evaluate(id => window.nativeEvents.find(m => m.t === "composed" && m.id === id), id) as Promise<{ok: boolean} | undefined>;
  const share = (id: string, text: string, more: Partial<Extract<ToPage,{t:"compose"}>> = {}) => send(page,{t:"compose",id,text,room:null,attachments:[],...more});
  try {
    await launch(page,token);
    // No chat is open: it's kept, said to be safe, and goes into the next chat opened.
    await share("one","Turn the heap");
    expect((await receipt("one"))?.ok).toBe(true);
    await expect(page.getByText("Open a chat to add your shared draft.")).toBeVisible();
    // A machine that isn't paired: the app keeps its copy.
    await share("two","Nowhere",{machine:"https://unknown.invalid"});
    expect((await receipt("two"))?.ok).toBe(false);
    await page.reload();
    await page.waitForFunction(() => window.nativeEvents?.some(m => m.t === "chrome" && m.screen.id === "home"), undefined, { polling: 100 });
    await expect(page.getByText("Open a chat to add your shared draft.")).toBeVisible();
    // An app that wasn't told (the page went away first) offers it again: that's the same one.
    await share("one","Turn the heap");
    expect((await receipt("one"))?.ok).toBe(true);
    await send(page,{t:"go",url:"#/room/"+a.id});
    await screen(page,"room");
    await expect(box).toHaveValue("Turn the heap");
    // Also once it's in its chat, and after the page was loaded again.
    await page.reload();
    await expect(box).toHaveValue("Turn the heap");
    await share("one","Turn the heap");
    await expect.poll(async () => (await receipt("one"))?.ok).toBe(true);
    await page.waitForTimeout(100);
    await expect(box).toHaveValue("Turn the heap");
    // In a chat it's simply added, and nothing says to open one.
    await share("three","and water it");
    await expect(box).toHaveValue("Turn the heap\nand water it");
    expect(await page.evaluate(() => localStorage.getItem("crosstalk.native.waiting.v1"))).toBeNull();
    // While a message is on its way the box is taken: it's added once that message has gone.
    let letGo = () => {};
    const held = new Promise<void>(resolve => { letGo = resolve; });
    await page.route("**/api/rooms/"+a.id+"/messages", async route => { await held; await route.continue(); });
    await page.getByRole("button",{name:/^Send/}).click();
    await expect(box).toHaveValue("");
    await share("four","Then rest it");
    expect((await receipt("four"))?.ok).toBe(true);
    await page.waitForTimeout(200);
    await expect(box).toHaveValue("");
    letGo();
    await expect(box).toHaveValue("Then rest it");
    // For another chat: it opens that one, and this one's box is left alone.
    await share("five","Prune in March",{room:b.id});
    await expect.poll(async () => (await last(page,"chrome"))?.screen.title).toBe("Orchard rows");
    await expect(box).toHaveValue("Prune in March");
  } finally { for (const room of [a,b]) await request.delete(HUB + "/api/rooms/" + room.id, {headers:headers(token)}); }
});

test("the number on the app's icon, the chat on screen and its own commands don't need the list to say them", async ({page,request,token}) => {
  const make = async (name: string) => (await request.post(HUB + "/api/chats", { headers: headers(token), data: { provider: "codex", name } })).json();
  const [a,b] = [await make("Greenhouse"), await make("Water butt")];
  try {
    await launch(page,token);
    await expect.poll(async () => rows(await last(page,"list")).filter(r => ["Greenhouse","Water butt"].includes(r.title)).length).toBe(2);
    await page.evaluate(async ids => {
      const {hubStore} = await import("/src/store.ts");
      hubStore("")!.setState(s => ({rooms:Object.fromEntries(Object.entries(s.rooms).map(([id,r]) => [id,{...r,lastReplyAt:ids.includes(id) ? 100 : null,readAt:0}]))}));
    }, [a.id,b.id]);
    await expect.poll(async () => (await last(page,"badge"))?.count).toBe(2);
    // Searching the chats doesn't change what waits in them.
    await act(page,(await last(page,"list"))!.search.act,"greenh");
    await expect.poll(async () => rows(await last(page,"list")).map(r => r.title)).toEqual(["Greenhouse"]);
    expect((await last(page,"badge"))?.count).toBe(2);
    await act(page,(await last(page,"list"))!.search.act,"");
    // Previous and Next go to the same chat of two, each as a command of its own.
    await send(page,{t:"go",url:"#/room/"+a.id+"/home"});
    await expect.poll(async () => (await last(page,"chrome"))?.screen.title).toBe("Greenhouse");
    const commands = (await last(page,"chrome"))!.commands.flatMap(g => g.items);
    expect(new Set(commands.map(i => i.act)).size).toBe(commands.length);
    await act(page,commands.find(i => i.label === "Next chat")!.act);
    await expect.poll(async () => (await last(page,"chrome"))?.screen.title).not.toBe("Greenhouse");
    await send(page,{t:"go",url:"#/room/"+b.id+"/home",machine:""});
    // In a theme the page draws all of, the app gets no list: it still hears which chat is open, and can start one.
    await page.evaluate(async () => {
      const { currentTheme, setTheme } = await import("/src/themeDevice.ts");
      setTheme({ ...currentTheme(), theme: "ios6" });
    });
    await expect.poll(async () => (await last(page,"connection"))?.room).toBe(b.id);
    await act(page,"chat.new");
    await expect(page.getByRole("menu").getByText("Codex",{exact:true}).first()).toBeVisible();
    await page.keyboard.press("Escape");
    // Pulled down: the chats are loaded again.
    const again = page.waitForRequest("**/api/state");
    await act(page,"chats.refresh");
    await again;
  } finally { for (const room of [a,b]) await request.delete(HUB + "/api/rooms/" + room.id, {headers:headers(token)}); }
});

test("the system's text size reaches every word once: the whole page on a Mac, all words on an iPhone", async ({page,token,browser,browserName}) => {
  const look = {t:"look" as const,scheme:"light" as const,contrast:false,reduceMotion:true,reduceTransparency:false};
  const parts = [".settings-heading", ".list-row .title", ".btn", ".help"];
  // As drawn: the height of a word in it.
  const sizes = (on: Page) => on.evaluate(parts => parts.map(part => {
    const word = document.createElement("span");
    word.textContent = "Xg";
    word.style.cssText = "display:inline-block;line-height:1;white-space:nowrap";
    [...document.querySelectorAll(part)].find(e => e.getClientRects().length)!.append(word);
    const { height } = word.getBoundingClientRect();
    word.remove();
    return height;
  }), parts);
  async function grown(on: Page, textScale: number, by = parts.map(() => textScale)) {
    await send(on,{t:"go",url:"#/settings/device"});
    await expect(on.getByRole("heading",{name:"Theme"})).toBeVisible();
    const was = await sizes(on);
    await send(on,{...look,textScale});
    await expect.poll(async () => (await sizes(on)).map((now,i) => Math.abs(now / was[i] - by[i]) < .07)).toEqual(parts.map(() => true));
    await send(on,{...look,textScale:1});
    await expect.poll(() => sizes(on)).toEqual(was);
  }
  await launch(page,token,1,undefined,false,{platform:"macos"});
  await grown(page,1.3);
  // Settings still says the size chosen there.
  await send(page,{...look,textScale:1.3});
  await expect(page.locator(".zoom-stepper")).toContainText("100%");
  // Of the browsers here only Chrome's phone sizes words as an iPhone does.
  if (browserName !== "chromium") return;
  const phone = await (await browser.newContext({isMobile:true,hasTouch:true})).newPage();
  await launch(phone,token);
  await grown(phone,1.2);
  // Past the largest ordinary size, what's read and chosen goes on growing.
  await grown(phone,2.2,[1.35,2.2,1.35,1.35]);
  await phone.context().close();
});

test("files and cross-machine actions stay on their machine, including after a sign-out", async ({page,request,token}) => {
  const room = await (await request.post(HUB + "/api/chats", {headers:headers(token),data:{provider:"codex",name:"Kitchen"}})).json();
  await page.addInitScript(() => localStorage.setItem("crosstalk.native.system-look","1"));
  await launch(page,token);
  // A second address for the disposable hub, reached directly instead of via the web server.
  await page.evaluate(async ({token,hub}) => {
    const {useStore} = await import("/src/store.ts");
    await useStore.getState().addMachine({baseUrl:hub, deviceName:"Orchard",token});
  },{token,hub:HUB});
  await expect.poll(async () => (await last(page,"session"))?.machines.length).toBe(2);
  await send(page,{t:"go",url:"#/room/"+room.id,machine:HUB});
  await screen(page,"room");
  await expect.poll(async () => page.evaluate(hub => window.nativeEvents.some(e => e.t === "connection" && e.active && e.machine === hub && e.state === "open"),HUB)).toBe(true);
  const path = "/api/rooms/"+room.id+"/uploads/notes.txt";
  const save = () => page.evaluate(async ({hub,path}) => {
    const {native} = await import("/src/nativeHost.ts");
    return native!.file("save",path,"notes.txt",hub);
  },{hub:HUB,path});
  expect(await save()).toBe(true);
  expect(await last(page,"save")).toEqual({t:"save",url:HUB+path,name:"notes.txt"});
  await page.evaluate(async () => (await import("/src/store.ts")).useStore.getState().disconnect());
  await expect.poll(async () => (await last(page,"session"))?.machines.length).toBe(1);
  expect(await save()).toBe(false);
  await send(page,{t:"compose",machine:HUB,room:room.id,text:"Do not deliver",attachments:[]});
  await send(page,{t:"go",url:"#/room/"+room.id,machine:""});
  await expect(page.getByRole("textbox",{name:"Message",exact:true})).toHaveValue("");
  await page.getByLabel("Choose attachments").setInputFiles({name:"seed.txt",mimeType:"text/plain",buffer:Buffer.from("Basil")});
  await expect(page.locator(".composer-files")).toContainText("seed.txt");
  await page.getByRole("button",{name:"Attach files or a folder"}).click();
  await expect(page.getByRole("button",{name:"Take a photo"})).toBeVisible();
  await expect(page.getByRole("button",{name:"Photo library"})).toBeVisible();
  // A choice of several lines isn't a pill: its corners would cut into the words.
  const folder = page.getByRole("button",{name:/^A folder/});
  await expect(folder).not.toContainText("browser");
  expect(await folder.evaluate(e => parseFloat(getComputedStyle(e).borderTopLeftRadius))).toBe(18);
});

test("native terminal takes hardware keys and phone shortcuts without opening a real shell", async ({page,token}) => {
  const info = {id:"fixture-term",title:"Garden",purpose:"shell",command:"",provider:null,alive:true,exitCode:null,createdAt:1};
  await page.route("**/api/pty",r => r.fulfill({json:info}));
  await page.route("**/api/pty/fixture-term",r => r.fulfill({json:{info,scrollback:"Ready\r\n"}}));
  await launch(page,token);
  await page.evaluate(async () => {
    const {useStore} = await import("/src/store.ts");
    const received: string[] = [];
    Object.assign(window,{received});
    useStore.setState({sendPty:(id:string,text:string) => { if (id === "fixture-term") received.push(text); }});
  });
  await act(page,"view.terminal");
  await screen(page,"terminal");
  await page.getByRole("button",{name:"Open a shell"}).click();
  const field = page.locator(".xterm-helper-textarea");
  await field.focus();
  await page.keyboard.type("a");
  await page.getByRole("button",{name:"Tab",exact:true}).click();
  await page.getByRole("button",{name:"Up arrow"}).click();
  await expect.poll(async () => page.evaluate(() => Reflect.get(window,"received").join(""))).toBe("a\t\x1b[A");
});

test("the native Screen tab draws the live noVNC fixture", async ({page,token,request}) => {
  const service = HUB+"/api/screen";
  const headersForTest = headers(token);
  try {
    const ready = await request.put(service, {headers:headersForTest,data:{password:"screen-pw",agents:false,username:""}});
    expect(ready.ok()).toBe(true);
    await launch(page,token);
    await act(page,"view.screen");
    await screen(page,"screen");
    const canvas = page.locator(".screen-view canvas");
    await expect(canvas).toBeVisible();
    await expect.poll(async () => canvas.evaluate((c:HTMLCanvasElement) => [...c.getContext("2d")!.getImageData(400,300,1,1).data.slice(0,3)])).toEqual([20,60,140]);
  } finally {
    await request.put(service,{headers:headersForTest,data:{password:null,agents:false,username:""}});
  }
});

test("a revoked sign-in clears the host session even when the socket cannot reopen", async ({page, token}) => {
  let expired = false;
  let disconnect: () => void;
  // The home machine only: another one this app is paired with goes on.
  await page.route(url => url.pathname.startsWith("/api/") && url.origin !== HUB, route => expired
    ? route.fulfill({status:401,json:{error:"unauthorized",code:"signed_out_idle"}}) : route.fallback());
  await page.routeWebSocket(url => url.pathname === "/api/ws" && url.origin !== HUB.replace("http","ws"), ws => {
    disconnect = () => { void ws.close({code:1008,reason:"This device has been signed out."}); };
    if (expired) disconnect();
    else ws.onMessage(data => {
      if (JSON.parse(String(data)).t === "ping") ws.send(JSON.stringify({t:"pong"}));
    });
  });
  await launch(page,token);
  await expect.poll(async () => (await last(page,"connection"))?.state).toBe("open");
  await page.evaluate(async ({hub,token}) => {
    const {useStore} = await import("/src/store.ts");
    void useStore.getState().addMachine({baseUrl:hub,deviceName:"Garden shed",token});
  },{hub:HUB,token});
  await expect.poll(async () => (await last(page,"session"))?.machines.length).toBe(2);
  // A draft that waits for its chat waits on: nobody asked to sign out.
  const draft = {t:"compose",id:"kept",room:"elsewhere",machine:"",text:"Water the beds",attachments:[]} as const;
  await send(page,draft);
  await expect.poll(async () => (await last(page,"composed"))?.id).toBe("kept");
  expired = true;
  disconnect!();
  // The home machine did it, so the app keeps all else: it's told why, in words for the person.
  await expect.poll(async () => (await last(page,"session"))?.machines,{timeout:10000}).toEqual([]);
  expect((await last(page,"session"))?.ended).toMatch(/^This device was signed out of .+ because it sent no message for 30 days\. Pair it again with a new code\.$/);
  await expect(page.getByText(/signed out|no longer paired/i).first()).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage).some(k => localStorage.getItem(k)?.includes("Water the beds")))).toBe(true);
});

for (const platform of ["ios","android"] as const) test(`the page's own notices sit under the ${platform} app's bar, and an outage is left to the app`, async ({page,token,request}) => {
  const room = await (await request.post(HUB+"/api/chats",{headers:headers(token),data:{provider:"codex",name:"Notices"}})).json();
  try {
    await launch(page,token,1,undefined,false,{platform});
    await send(page,{t:"state",active:true,width:390,insets:{top:104,bottom:34,left:0,right:0}});
    await send(page,{t:"go",url:"#/room/"+room.id});
    await screen(page,"room");
    const top = (selector:string) => page.locator(selector).first().evaluate(el => el.getBoundingClientRect().top);
    expect(await top(".main > .messages")).toBe(0);
    // In the machine's own store: the app's mirrors it, and would take its word again a moment later.
    const set = (state:object) => page.evaluate(async state => {
      const {hubStore} = await import("/src/store.ts");
      hubStore("")!.setState(state);
    },state);
    // With an attachment waiting the page doesn't load itself again: it asks.
    await page.route("**/uploads?name=*", r => r.fulfill({json:{filename:"seeds.txt"}}));
    await page.locator('input[aria-label="Choose attachments"]').setInputFiles({name:"seeds.txt",mimeType:"text/plain",buffer:Buffer.from("beans")});
    await expect(page.locator(".composer-file")).toContainText("Ready");
    await set({updateReady:true});
    const strip = page.locator(".conn-strip.update-banner");
    await expect(strip.getByRole("button",{name:"Reload"})).toBeVisible();
    expect(await top(".conn-strip")).toBe(104);
    // The chat starts right under it, and still ends where it did.
    const box = (await strip.boundingBox())!;
    const starts = await page.locator(".main > .messages").evaluate(el => el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop));
    expect(Math.abs(starts - box.y - box.height - 12)).toBeLessThan(1);
    expect(await page.locator(".composer").first().evaluate(el => el.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
    await page.screenshot({path:test.info().outputPath("notice.png"),animations:"disabled",timeout:5000});
    await set({updateReady:false,status:"closed",downSince:Date.now()-30_000});
    await expect(page.locator(".conn-strip")).toHaveCount(0);
  } finally {
    await request.delete(HUB+"/api/rooms/"+room.id,{headers:headers(token)});
  }
});

test("dropped and pasted files, microphone refusal and dictated text stay in an editable draft", async ({page,request,token}) => {
  const room = await (await request.post(HUB+"/api/chats", {headers:headers(token),data:{provider:"codex",name:"Herb garden"}})).json();
  // The real speech service can send audio to a third party. Exercise its local
  // interface without accessing a microphone, speech server or system clipboard.
  await page.addInitScript(() => {
    let denied = true;
    Object.defineProperty(window,"SpeechRecognition",{value:class {
      onerror!: (e: unknown) => void;
      onresult!: (e: unknown) => void;
      onend!: () => void;
      start() {
        queueMicrotask(() => {
          if (denied) this.onerror({error:"not-allowed"});
          else this.onresult({resultIndex:0,results:[{isFinal:true,0:{transcript:"Repot the basil"}}]});
          denied = false;
          this.onend();
        });
      }
      abort() {}
      stop() { this.onend(); }
    }});
  });
  try {
    await launch(page,token);
    await send(page,{t:"go",url:"#/room/"+room.id});
    const input = page.getByRole("textbox",{name:"Message",exact:true});
    await expect(input).toBeVisible();
    await input.evaluate(el => {
      for (const type of ["paste","drop"]) {
        const data = new DataTransfer();
        data.items.add(new File(["seedlings"],type+".txt",{type:"text/plain"}));
        const event = new Event(type,{bubbles:true,cancelable:true});
        Object.defineProperty(event,type === "drop" ? "dataTransfer" : "clipboardData",{value:data});
        el.dispatchEvent(event);
      }
    });
    const files = page.locator(".composer-files");
    await expect(files).toContainText("paste.txt");
    await expect(files).toContainText("drop.txt");
    const dictate = page.getByRole("button",{name:"Dictate",exact:true});
    await dictate.click();
    await expect(page.getByText(/dictation needs microphone permission/i)).toBeVisible();
    await expect(input).toHaveValue("");
    await dictate.click();
    await expect(input).toHaveValue("Repot the basil");
    await expect(files).toContainText("drop.txt");
  } finally { await request.delete(HUB+"/api/rooms/"+room.id,{headers:headers(token)}); }
});

test("on an iPhone a swipe back works from anywhere on a page of Settings, and closes a sheet", async ({page,request,token}) => {
  test.setTimeout(120_000);
  const room = await (await request.post(HUB+"/api/chats",{headers:headers(token),data:{provider:"codex",name:"Balcony"}})).json();
  /** A finger across the page at each of these places, let go or taken off the glass: where it did nothing. */
  const swipe = (spots: { x: number; y: number }[], lets: "touchend" | "touchcancel") => page.evaluate(async ({ spots, lets }) => {
    const nothing: string[] = [];
    const at = (el: Element, type: string, x: number, y: number) => {
      const e = new Event(type,{bubbles:true,cancelable:true});
      Object.defineProperty(e,"touches",{value:type === lets ? [] : [{clientX:x,clientY:y}]});
      el.dispatchEvent(e);
    };
    for (const { x, y } of spots) {
      const el = document.elementFromPoint(x,y);
      // A slider, a switch and a text box take the finger themselves.
      if (!el || el.closest('input[type="range"], .switch, textarea')) continue;
      at(el,"touchstart",x,y);
      for (const by of [20,80,170]) { at(el,"touchmove",x+by,y); await new Promise(r => setTimeout(r,8)); }
      if (lets === "touchcancel" && !document.querySelector("[data-swiped]")) nothing.push(`${el.tagName.toLowerCase()}.${[...el.classList].join(".")} in ${el.parentElement?.className} at ${x}, ${y}`);
      at(el,lets,x+170,y);
      while (lets === "touchcancel" && document.querySelector("[data-swiped]")) await new Promise(r => setTimeout(r,8));
    }
    return nothing;
  }, { spots, lets });
  try {
    await launch(page,token);
    await send(page,{t:"go",url:"#/settings"});
    await screen(page,"settings");
    for (const { id, label } of SETTINGS_PAGES) {
      await page.locator(".main > .page .settings-page-row",{ hasText: label }).first().click();
      await expect.poll(async () => (await last(page,"chrome"))?.back?.label).toBe("Back to Settings");
      const tall = await page.locator(".main > .page").evaluate(el => el.scrollHeight);
      for (let top = 0; top < tall; top += 700) {
        await page.locator(".main > .page").evaluate((el,top) => { el.scrollTop = top; }, top);
        const spots = [90,220,350,480,610,740].flatMap(y => [8,120,300].map(x => ({ x, y })));
        expect(await swipe(spots,"touchcancel"),id).toEqual([]);
      }
      // Under the finger lies the list it goes back to, only to be seen.
      const under = page.locator(".main > .page-before");
      await page.evaluate(() => {
        const el = document.elementFromPoint(120,300)!;
        for (const [type,x] of [["touchstart",120],["touchmove",150],["touchmove",220]] as const) {
          const e = new Event(type,{bubbles:true}); Object.defineProperty(e,"touches",{value:[{clientX:x,clientY:300}]}); el.dispatchEvent(e);
        }
      });
      await expect(under).toContainText("Agents together");
      expect(await under.evaluate(el => [el.inert,el.querySelectorAll("[id]").length])).toEqual([true,0]);
      await page.evaluate(() => { const e = new Event("touchcancel",{bubbles:true}); Object.defineProperty(e,"touches",{value:[]}); document.elementFromPoint(300,300)!.dispatchEvent(e); });
      await expect(under).toHaveCount(0);
      await swipe([{ x: 120, y: 300 }],"touchend");
      await expect.poll(async () => { const now = await last(page,"chrome"); return [now?.screen.title,now?.back ?? null]; }).toEqual(["Settings",null]);
    }
    await send(page,{t:"go",url:"#/room/"+room.id});
    await screen(page,"room");
    await act(page,(await last(page,"chrome"))!.trailing.find(i => i.label === "Chat settings")!.act);
    await covered(page);
    const sheet = page.getByRole("dialog");
    const box = (await sheet.locator(".dialog-head").boundingBox())!;
    await swipe([{ x: 60, y: box.y + 200 }],"touchend");
    await expect(sheet).toHaveCount(0);
    await screen(page,"room");
  } finally { await request.delete(HUB+"/api/rooms/"+room.id,{headers:headers(token)}); }
});

test("large type, right to left layout and reduced effects preserve keyboard access", async ({browser,browserName,page:first,request,token}) => {
  const room = await (await request.post(HUB+"/api/chats",{headers:headers(token),data:{provider:"codex",name:"Weekend walk"}})).json();
  const page = browserName === "chromium" ? await (await browser.newContext({isMobile:true,hasTouch:true})).newPage() : first;
  try {
    await launch(page,token);
    await page.evaluate(() => document.documentElement.dir = "rtl");
    const quiet = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--text-2"));
    const usual = await quiet();
    const effects = {t:"look",scheme:"light",reduceMotion:true,reduceTransparency:true,textScale:2} as const;
    await send(page,{...effects,contrast:true});
    await send(page,{t:"go",url:"#/room/"+room.id});
    const input = page.getByRole("textbox",{name:"Message",exact:true});
    await expect(input).toBeVisible();
    await input.focus();
    await page.keyboard.type("Park trail");
    await expect(input).toHaveValue("Park trail");
    // Higher contrast goes for the page's own look as well, in its bars and in what it shows, and goes again with the setting.
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-native-contrast","");
    const strong = await quiet();
    expect(strong).not.toBe(usual);
    expect((await last(page,"look"))?.colors.ink2).toBe(strong);
    await send(page,{...effects,contrast:false});
    await expect(html).not.toHaveAttribute("data-native-contrast");
    expect(await quiet()).toBe(usual);
    await page.evaluate(async () => (await import("/src/nativeHost.ts")).native!.selectSystem(true));
    await page.evaluate(async () => { const {currentTheme,setTheme} = await import("/src/themeDevice.ts"); setTheme({...currentTheme(),theme:"oled"}); });
    await send(page,{...effects,contrast:true});
    await expect(html).toHaveAttribute("data-native-contrast","");
    await expect(html).toHaveAttribute("data-native-solid","");
    // A line holds a few words: the hint is a short one.
    await expect(input).toHaveAttribute("placeholder","Message");
    // Reduced effects leave a transition of a hair's length on everything, sizes included: the box gets there a frame later.
    await expect.poll(() => input.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(30);
    await page.keyboard.press("Tab");
    await expect(input).not.toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    if (page !== first) await page.context().close();
    await request.delete(HUB+"/api/rooms/"+room.id,{headers:headers(token)});
  }
});

test("signing out of the whole app explains what will be cleared and removes all machines", async ({page,token}) => {
  await launch(page,token);
  await page.evaluate(async ({hub,token}) => {
    const {useStore} = await import("/src/store.ts");
    await useStore.getState().addMachine({baseUrl:hub,deviceName:"Garden shed",token});
  },{hub:HUB,token});
  await expect.poll(async () => (await last(page,"session"))?.machines.length).toBe(2);
  await send(page,{t:"go",url:"#/settings/device"});
  const start = page.getByRole("button",{name:"Sign out of this app"});
  await start.click();
  const confirm = page.getByRole("group",{name:/clears all sign-ins, drafts and settings/});
  await confirm.getByRole("button",{name:"Cancel"}).click();
  expect((await last(page,"session"))?.machines).toHaveLength(2);
  await start.click();
  // The confirmation intentionally ignores double taps during the first 400 ms.
  await page.waitForTimeout(450);
  await confirm.getByRole("button",{name:"Sign out",exact:true}).click();
  await expect.poll(async () => (await last(page,"session"))?.machines).toEqual([]);
  expect((await last(page,"session"))?.ended).toBeUndefined();
  expect(await page.evaluate(() => localStorage.getItem("crosstalk.machines.v1"))).toBeNull();
});

test("preview, share, copy and media playback only use authorized attachment bytes", async ({page,token,request}) => {
  const room = await (await request.post(HUB+"/api/chats",{headers:headers(token),data:{provider:"codex",name:"Bird journal"}})).json();
  const files = "/api/rooms/"+room.id+"/uploads/";
  // Development StrictMode can restart an image request. Both attempts must be authorized.
  const fetched = new Set<string>();
  let unauthorized = false;
  await page.addInitScript(() => {
    // Record the data delivered to the clipboard API without using the real clipboard.
    Object.defineProperty(navigator,"clipboard",{value:{
      async writeText(text: string) { document.body.dataset.copied = text; },
      async write(items: ClipboardItem[]) {
        const png = await items[0].getType("image/png");
        document.body.dataset.picture = png.size > 0 ? png.type : "empty";
      },
    }});
  });
  await page.route("**/api/rooms/"+room.id+"/history**",async route => {
    const history = await (await route.fetch()).json();
    const text = "[Bird call]("+files+"call.wav)\n\n[Damaged clip]("+files+"clip.mp4)\n\n[Feather]("+files+"feather.png)\n\n```js\nconst count = 7\n```";
    history.messages.push({id:"recording",roomId:room.id,authorKind:"agent",authorName:"Garden",memberId:null,
      mentions:[],turnId:null,text,status:"done",createdAt:Date.now(),updatedAt:Date.now(),seq:1});
    await route.fulfill({json:history});
  });
  await page.route("**"+files+"*",async route => {
    const request = route.request();
    if (request.headers().authorization !== "Bearer "+token || request.url().includes(token)) unauthorized = true;
    const file = new URL(request.url()).pathname.split("/").pop()!;
    fetched.add(file);
    if (file === "feather.png") {
      const data = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
      return route.fulfill({body:Buffer.from(data,"base64"),contentType:"image/png"});
    }
    if (file === "clip.mp4") return route.fulfill({body:"unreadable",contentType:"video/mp4"});
    // One tenth of a second of silence in 8-bit PCM.
    const wav = Buffer.alloc(844,128);
    wav.write("RIFF"); wav.writeUInt32LE(836,4); wav.write("WAVEfmt ",8);
    [16,0x00010001,8000,8000,0x00080001].forEach((n,i) => wav.writeUInt32LE(n,16+i*4));
    wav.write("data",36); wav.writeUInt32LE(800,40);
    await route.fulfill({body:wav,contentType:"audio/wav"});
  });
  try {
    await launch(page,token);
    await send(page,{t:"go",url:"#/room/"+room.id});
    await expect(page.getByRole("img",{name:"feather.png"})).toBeVisible();
    expect([...fetched]).toEqual(["feather.png"]);
    const picture = page.locator(".chat-attachment").filter({hasText:"Feather"});
    // Copy, Save and Share are the app's own menu: behind the picture's words, or a long press.
    const choose = async (label: string) => {
      const before = (await last(page,"menu"))?.id;
      await picture.getByRole("button",{name:"More for feather.png"}).click();
      await expect.poll(async () => (await last(page,"menu"))?.id).not.toBe(before);
      const menu = (await last(page,"menu"))!;
      expect(menu.items.map(i => i.label)).toEqual(["Open","Copy picture","Save to Files","Share"]);
      await send(page,{t:"reply",id:menu.id,value:menu.items.find(i => i.label === label)!.act});
    };
    await choose("Copy picture");
    await expect(page.locator("body")).toHaveAttribute("data-picture","image/png");
    await page.getByRole("button",{name:"Copy code",exact:true}).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied",/const count = 7/);
    await choose("Share");
    expect((await last(page,"share"))?.url).toBe(new URL(files+"feather.png",page.url()).href);
    await picture.getByRole("link",{name:"View feather.png"}).click();
    expect((await last(page,"preview"))?.name).toBe("feather.png");
    await page.getByRole("button",{name:"Open audio"}).click();
    const audio = page.locator("audio");
    await expect(audio).toHaveAttribute("src",/^blob:/);
    await expect.poll(() => audio.evaluate((a:HTMLAudioElement) => a.duration)).toBeCloseTo(.1,2);
    await audio.evaluate((a:HTMLAudioElement) => { a.muted = true; return a.play(); });
    await expect.poll(() => audio.evaluate((a:HTMLAudioElement) => a.ended)).toBe(true);
    await page.getByRole("button",{name:"Open video"}).click();
    await expect(page.locator("video")).toHaveAttribute("src",/^blob:/);
    await expect(page.getByText(/save it and open it in a media player/i)).toBeVisible();
    expect([...fetched]).toEqual(["feather.png","call.wav","clip.mp4"]);
    expect(unauthorized).toBe(false);
  } finally { await request.delete(HUB+"/api/rooms/"+room.id,{headers:headers(token)}); }
});

test("native search opens the matching message and drops the previous result on a new query", async ({page,token,request}) => {
  const room = await (await request.post(HUB+"/api/chats",{headers:headers(token),data:{provider:"codex",name:"Garden"}})).json();
  const hit = {roomId:room.id,roomName:room.name,messageId:"verse",seq:1,createdAt:Date.now(),who:"human",snippet:"Bright marigolds"};
  await page.route("**/api/search?**", route => route.fulfill({json:{
    results:new URL(route.request().url()).searchParams.get("q") === "marigold" ? [hit] : [], truncated:false
  }}));
  await page.route("**/api/rooms/"+room.id+"/history**",async route => {
    const history = await (await route.fetch()).json();
    history.messages.push({id:hit.messageId,roomId:room.id,authorKind:"human",authorName:"You",memberId:null,
      mentions:[],turnId:null,text:hit.snippet,status:"done",createdAt:hit.createdAt,updatedAt:hit.createdAt,seq:1});
    await route.fulfill({json:history});
  });
  try {
    await launch(page,token);
    await act(page,"search","marigold");
    const match = async () => rows(await last(page,"list")).find(row => row.line.includes(hit.snippet));
    await expect.poll(match).toBeTruthy();
    const row = (await match())!;
    expect(row.title).toBe("Garden");
    expect(row.room).toBeUndefined();
    await act(page,"search","orchard");
    await expect.poll(match).toBeUndefined();
    await act(page,row.act);
    await screen(page,"home");
    await act(page,"search","marigold");
    await expect.poll(match).toBeTruthy();
    await act(page,(await match())!.act);
    await screen(page,"room");
    await expect(page.locator('[data-mid="verse"]')).toContainText(hit.snippet);
  } finally { await request.delete(HUB+"/api/rooms/"+room.id,{headers:headers(token)}); }
});

test("a chat the phone slides away stays as it is until it's gone, and the next one opens at once", async ({page,token,request}) => {
  const make = async (name: string) => (await (await request.post(HUB + "/api/chats", { headers: headers(token), data: { provider: "codex", name } })).json()).id as string;
  const first = await make("Slides away"), second = await make("Opened next");
  try {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await launch(page, token, 1, undefined, false, { look: { scheme: "light", textScale: 1, contrast: false, reduceMotion: false, reduceTransparency: false } });
    await send(page, { t: "go", url: "#/room/" + first });
    const chat = await screen(page, "room");
    const shown = () => page.evaluate(() => !!document.querySelector(".composer textarea"));
    await act(page, chat.back!.act);
    expect(await shown()).toBe(true);
    await screen(page, "home");
    expect(await shown()).toBe(false);
    // The app has left it: it never hears of that chat again on the way.
    expect(await page.evaluate(() => {
      const at = window.nativeEvents.findLastIndex(m => m.t === "haptic");
      return window.nativeEvents.slice(at + 1).flatMap(m => m.t === "chrome" ? [m.screen.id] : []);
    })).not.toContain("room");
    await send(page, { t: "go", url: "#/room/" + first });
    const again = await screen(page, "room");
    await act(page, again.back!.act);
    await send(page, { t: "go", url: "#/room/" + second });
    await expect(page).toHaveURL(new RegExp(second));
    await page.waitForTimeout(700);
    await expect(page).toHaveURL(new RegExp(second));
    expect((await last(page, "chrome"))?.screen.id).toBe("room");
  } finally { for (const id of [first, second]) await request.delete(HUB + "/api/rooms/" + id, { headers: headers(token) }); }
});
