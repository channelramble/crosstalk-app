import { test, expect } from "./fixtures";
import { otherMachine } from "./otherMachine";
import { given } from "./tourChats";

test("a text-only send survives a round trip, and its late answer leaves a newer draft alone", async ({ page }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
  await page.goto("/#/");
  const { ids } = await given(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let posts = 0;
  const path = `/api/rooms/${ids.long}/messages`;
  await page.route(`**${path}`, async (route) => {
    posts++;
    await pending;
    await route.fulfill({ json: {} });
  });
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const away = async () => {
    await page.evaluate(() => (location.hash = "#/"));
    await expect(box).toHaveCount(0);
  };
  const back = async () => {
    await page.evaluate((id) => (location.hash = `#/room/${id}`), ids.long);
    await expect(box).toBeVisible();
  };
  try {
    await page.goto(`/#/room/${ids.long}`);
    await page.reload();
    await box.fill("First message");
    await send.click();
    await expect.poll(() => posts).toBe(1);
    await away();
    await back();
    await expect(page.getByRole("status").filter({ hasText: /^Sending…$/ })).toBeVisible();
    await expect(send).toBeDisabled();
    await box.fill("A different draft");
    await away();
    const finished = page.waitForResponse((response) => new URL(response.url()).pathname === path);
    release();
    await (await finished).finished();
    await back();
    await expect(send).toBeEnabled();
    await expect(box).toHaveValue("A different draft");
    expect(posts).toBe(1);
  } finally {
    release();
  }
});

test("a message waiting for its upload goes to the original chat's machine even after changing machines", async ({ page, token }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
  await page.goto("/#/");
  const { ids } = await given(page);
  const other = await otherMachine(page, token, { port: 8874 });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/uploads?name=*", async (route) => {
    await pending;
    await route.fulfill({ json: { filename: "notes.txt" } });
  });
  const sent: { origin: string; body: unknown }[] = [];
  await page.route(`**/api/rooms/${ids.long}/messages`, (route) => {
    const req = route.request();
    sent.push({ origin: new URL(req.url()).origin, body: req.postDataJSON() });
    return route.fulfill({ json: {} });
  });
  try {
    await page.goto(`/#/room/${ids.long}`);
    await page.reload();
    const box = page.getByRole("textbox", { name: "Message", exact: true });
    await box.fill("Attached notes");
    await page.locator('input[aria-label="Choose attachments"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Finishing uploads…")).toBeVisible();
    await page.evaluate(() => (location.hash = "#/"));
    await expect(box).toHaveCount(0);
    const active = await page.evaluate(async (key) => {
      const src = "/src/store.ts";
      const { useStore } = await import(src);
      useStore.getState().activate(key);
      return useStore.getState().active;
    }, other.key);
    expect(active).toBe(other.key);
    release();
    await expect.poll(() => sent).toEqual([{ origin: new URL(page.url()).origin, body: { text: "Attached notes", attachments: ["notes.txt"] } }]);
  } finally {
    release();
  }
});

test("same chat id on two machines keeps drafts and pending read receipts separate", async ({ page, token }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
  await page.goto("/#/");
  const { rooms, members, ids } = await given(page);
  const room = rooms.find((r) => r.id === ids.long)!;
  room.readAt = 0;
  const second = await otherMachine(page, token, { port: 8875, rooms: [{ ...room, name: "Restored" }], members: members.filter((m) => m.roomId === room.id) });
  const posts: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/rooms/${room.id}/read`, async (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    const origin = new URL(req.url()).origin;
    posts.push(origin);
    if (origin !== second.key) await pending;
    return route.fulfill({ headers: { "access-control-allow-origin": new URL(page.url()).origin }, json: { ...room, readAt: room.lastReplyAt } });
  });
  const open = (machine: string) => page.evaluate(async ({ id, machine }) => {
    const src = "/src/store.ts";
    const { useStore } = await import(src);
    useStore.getState().openRoom(id, machine);
    if (useStore.getState().active !== machine) throw Error("Failed to open on the selected machine");
  }, { id: room.id, machine });
  try {
    await page.reload();
    const box = page.getByRole("textbox", { name: "Message", exact: true });
    await expect.poll(() => page.evaluate(async (id) => {
      const src = "/src/store.ts";
      const { useMachines } = await import(src);
      return useMachines.getState().list.filter((m: { rooms: Record<string, unknown> }) => m.rooms[id]).length;
    }, room.id)).toBe(2);
    await open("");
    await expect.poll(() => posts.length).toBe(1);
    await box.fill("First machine draft");
    await open(second.key);
    await expect(box).toHaveValue("");
    await box.fill("Second machine draft");
    await expect.poll(() => posts, { timeout: 2500 }).toEqual([new URL(page.url()).origin, second.key]);
    await open("");
    await expect(box).toHaveValue("First machine draft");
    await open(second.key);
    await expect(box).toHaveValue("Second machine draft");
  } finally {
    release();
  }
});

const legacy = "Unsent notes for the original chat";
const typed = "New words typed while connecting";

for (const scenario of ["restored copy", "unique chat", "new draft", "cleared draft"] as const) {
  test(`legacy drafts wait for the other machine's chat list, ${scenario}`, async ({ page, token }) => {
    test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
    await page.goto("/#/");
    const { rooms, members, ids } = await given(page);
    const room = rooms.find((r) => r.id === ids.long)!;
    const duplicate = scenario === "restored copy";
    const peer = await otherMachine(page, token, {
      port: 8878,
      held: true,
      rooms: duplicate ? [{ ...room, name: "Restored copy" }] : [],
      members: duplicate ? members.filter((m) => m.roomId === room.id) : [],
    });
    const keys = {
      old: `crosstalk.draft.${room.id}`,
      here: `crosstalk.draft.${JSON.stringify(["", room.id])}`,
      there: `crosstalk.draft.${JSON.stringify([peer.key, room.id])}`,
    };
    const saved = () => page.evaluate(({ old, here, there }) =>
      [old, here, there].map((k) => localStorage.getItem(k)), keys);
    const peerState = () => page.evaluate(async ({ machine, id }) => {
      const src = "/src/store.ts";
      const { useMachines } = await import(src);
      const peer = useMachines.getState().list.find((m: { key: string }) => m.key === machine);
      if (!peer) return "missing";
      if (peer.loadedAt === null) return "waiting";
      return peer.rooms[id] ? "duplicate" : "unique";
    }, { machine: peer.key, id: room.id });
    const box = page.getByRole("textbox", { name: "Message", exact: true });
    try {
      // Set the initial address without opening a composer on the old one-machine page.
      await page.evaluate(({ key, text, id }) => {
        localStorage.setItem(key, text);
        history.replaceState(null, "", `#/room/${id}`);
      }, { key: keys.old, text: legacy, id: room.id });
      await page.reload();
      await expect(box).toBeVisible();
      expect(await peerState()).toBe("waiting");
      await expect(box).toHaveValue("");
      expect(await saved()).toEqual([legacy, null, null]);

      if (scenario === "new draft" || scenario === "cleared draft") {
        await box.fill(typed);
        expect(await saved()).toEqual([legacy, typed, null]);
        if (scenario === "cleared draft") await box.fill("");
      }
      peer.release();
      await expect.poll(peerState).toBe(duplicate ? "duplicate" : "unique");
      // Let the React effect that handles an arriving list run before negative checks.
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const restored = scenario === "unique chat";
      const expected = restored ? legacy : scenario === "new draft" ? typed : "";
      await expect(box).toHaveValue(expected);
      expect(await saved()).toEqual([restored ? null : legacy, expected || null, null]);

      if (duplicate) {
        // Neither machine gets the legacy text, even after a real composer remount.
        await page.evaluate(async ({ machine, id }) => {
          const src = "/src/store.ts";
          const { useStore } = await import(src);
          useStore.getState().openRoom(id, machine);
          if (useStore.getState().active !== machine) throw new Error("Wrong machine opened");
        }, { machine: peer.key, id: room.id });
        await expect(page.locator(".topbar .chat-title-btn")).toHaveText("Restored copy");
        await expect(box).toHaveValue("");
        expect(await saved()).toEqual([legacy, null, null]);
      }
    } finally {
      peer.release();
    }
  });
}
