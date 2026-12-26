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
