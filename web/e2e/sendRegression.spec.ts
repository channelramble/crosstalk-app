import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { otherMachine } from "./otherMachine";
import { given } from "./tourChats";

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}
const messageBox = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const sendButton = (page: Page) => page.getByRole("button", { name: "Send", exact: true });
async function leave(page: Page) {
  await page.evaluate(() => (location.hash = "#/"));
  await expect(messageBox(page)).toHaveCount(0);
}
async function comeBack(page: Page, id: string) {
  await page.evaluate((id) => (location.hash = `#/room/${id}`), id);
  await expect(messageBox(page)).toBeVisible();
}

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
    // The words on their way aren't in the box: what's added now is a message of its own.
    await expect(box).toHaveValue("");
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
    await expect.poll(() => sent).toEqual([{ origin: new URL(page.url()).origin, body: { id: expect.any(String), text: "Attached notes", attachments: ["notes.txt"] } }]);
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

for (const scenario of ["left as it is", "typed over", "cleared"] as const) {
  test(`a draft from before drafts named their machine shows while another machine is out of reach, and stays when that has the chat too: ${scenario}`, async ({ page, token }) => {
    test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
    await page.goto("/#/");
    const { rooms, members, ids } = await given(page);
    const room = rooms.find((r) => r.id === ids.long)!;
    const peer = await otherMachine(page, token, { port: 8878, held: true, rooms: [{ ...room, name: "Restored copy" }], members: members.filter((m) => m.roomId === room.id) });
    const keys = {
      old: `crosstalk.draft.${room.id}`,
      here: `crosstalk.draft.${JSON.stringify(["", room.id])}`,
      there: `crosstalk.draft.${JSON.stringify([peer.key, room.id])}`,
    };
    const saved = () => page.evaluate(({ old, here, there }) =>
      [old, here, there].map((k) => localStorage.getItem(k)), keys);
    const peerHasIt = () => page.evaluate(async ({ machine, id }) => {
      const src = "/src/store.ts";
      const { useMachines } = await import(src);
      return !!useMachines.getState().list.find((m: { key: string }) => m.key === machine).rooms[id];
    }, { machine: peer.key, id: room.id });
    const box = messageBox(page);
    try {
      // Set the initial address without opening a composer on the old one-machine page.
      await page.evaluate(({ key, text, id }) => {
        localStorage.setItem(key, text);
        history.replaceState(null, "", `#/room/${id}`);
      }, { key: keys.old, text: legacy, id: room.id });
      await page.reload();
      await expect(box).toHaveValue(legacy);
      expect(await peerHasIt()).toBe(false);
      expect(await saved()).toEqual([null, legacy, null]);

      const expected = scenario === "left as it is" ? legacy : scenario === "typed over" ? typed : "";
      await box.fill(expected);
      peer.release();
      await expect.poll(peerHasIt).toBe(true);
      // Let the React effect that handles an arriving list run before negative checks.
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await expect(box).toHaveValue(expected);
      expect(await saved()).toEqual([null, expected || null, null]);

      // The copy there has a draft of its own.
      await page.evaluate(async ({ machine, id }) => {
        const src = "/src/store.ts";
        const { useStore } = await import(src);
        useStore.getState().openRoom(id, machine);
        if (useStore.getState().active !== machine) throw new Error("Wrong machine opened");
      }, { machine: peer.key, id: room.id });
      await expect(page.locator(".topbar .chat-title-btn")).toHaveText("Restored copy");
      await expect(box).toHaveValue("");
    } finally {
      peer.release();
    }
  });
}

const CODEX = { target: { provider: "codex", account: "default", model: "gpt-5.5", effort: null }, label: "Codex · GPT-5.5", sub: "Plan", handle: "codex", paid: "no", local: false, available: true, why: null, typicalCostUsd: null };

for (const meanwhile of ["the chat is left", "the page is opened again", "other words are typed"] as const) {
  test(`a question sent before the machine said who can be asked is asked once, in its chat, though ${meanwhile}`, async ({ page }) => {
    test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
    await page.goto("/#/");
    const { ids } = await given(page);
    const list = gate();
    const asked: unknown[] = [];
    const posts: unknown[] = [];
    await page.route("**/api/asks/targets**", async (r) => {
      await list.wait;
      await r.fulfill({ json: { choices: [CODEX], machines: [] } });
    });
    await page.route("**/api/asks", (r) => (asked.push(r.request().postDataJSON()), r.fulfill({ json: [] })));
    await page.route(`**/api/rooms/${ids.long}/messages`, (r) => (posts.push(r.request().postDataJSON()), r.fulfill({ json: {} })));
    try {
      await page.goto(`/#/room/${ids.long}`);
      await page.reload();
      const box = messageBox(page);
      const checking = page.getByRole("status").filter({ hasText: "Checking who you can ask…" });
      await box.fill("@codex is this right?");
      await sendButton(page).click();
      await expect(checking).toBeVisible();
      await expect(box).toHaveValue("");
      if (meanwhile === "the chat is left") await leave(page);
      else if (meanwhile === "the page is opened again") await page.reload();
      else await box.fill("And one more thing");
      if (meanwhile !== "the chat is left") await expect(checking).toBeVisible();
      list.release();
      await expect.poll(() => asked.length).toBe(1);
      if (meanwhile === "the chat is left") await comeBack(page, ids.long);
      await expect(page.getByRole("status").filter({ hasText: /^(Checking|Asking|Sending)/ })).toHaveCount(0);
      await expect(box).toHaveValue(meanwhile === "other words are typed" ? "And one more thing" : "");
      expect(asked).toMatchObject([{ roomId: ids.long, note: "is this right?" }]);
      expect(posts).toEqual([]);
      await expect(page.locator(".toast")).toHaveCount(0);
    } finally {
      list.release();
    }
  });
}

test("the machine takes a message and its answer gets lost: it's there once, and its words don't come back", async ({ page }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
  await page.goto("/#/");
  const { ids, histories } = await given(page);
  const { messages } = histories[ids.long];
  const posts: { id: string; text: string }[] = [];
  let heard = true;
  await page.route(`**/api/rooms/${ids.long}/messages`, (r) => {
    const body = r.request().postDataJSON();
    posts.push(body);
    const here = messages.find((m) => m.sendId === body.id);
    if (here && heard) return r.fulfill({ json: here });
    if (!here) messages.push({ ...messages[0], id: `sent-${messages.length}`, sendId: body.id, seq: 1000 + messages.length, text: body.text, authorKind: "human", memberId: null, createdAt: Date.now(), updatedAt: Date.now() });
    return r.abort("connectionreset");
  });
  await page.goto(`/#/room/${ids.long}`);
  await page.reload();
  const box = messageBox(page);
  await box.fill("Deploy it now");
  await sendButton(page).click();
  await expect(page.locator("[data-mid]").filter({ hasText: "Deploy it now" })).toHaveCount(1);
  await expect(page.getByRole("status").filter({ hasText: "Sending…" })).toHaveCount(0);
  await expect(box).toHaveValue("");
  await expect(page.locator(".toast")).toHaveCount(0);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);

  // It stays silent: the words come back, until the chat shows that the message went after all.
  heard = false;
  await box.fill("Then restart it");
  await sendButton(page).click();
  await expect(page.locator(".toast")).toContainText("wasn't sent", { timeout: 15_000 });
  await expect(box).toHaveValue("Then restart it");
  await page.evaluate(async () => {
    const src = "/src/store.ts";
    const { useStore } = await import(src);
    await useStore.getState().refresh();
  });
  await expect(page.locator("[data-mid]").filter({ hasText: "Then restart it" })).toHaveCount(1);
  await expect(box).toHaveValue("");
});

test("a message that can't go comes back above the words typed since, with its photo", async ({ page }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
  await page.goto("/#/");
  const { ids } = await given(page);
  const upload = gate();
  const posts: unknown[] = [];
  let works = false;
  await page.route("**/uploads?name=*", async (r) => {
    await upload.wait;
    if (works) await r.fulfill({ json: { filename: "error.png" } });
    else await r.abort("connectionfailed");
  });
  await page.route(`**/api/rooms/${ids.long}/messages`, (r) => (posts.push(r.request().postDataJSON()), r.fulfill({ json: {} })));
  try {
    await page.goto(`/#/room/${ids.long}`);
    await page.reload();
    const box = messageBox(page);
    await box.fill("Here is the photo of the error.");
    await page.locator('input[aria-label="Choose attachments"]').setInputFiles({ name: "error.png", mimeType: "image/png", buffer: Buffer.from("png") });
    await sendButton(page).click();
    await expect(page.getByText("Finishing uploads…")).toBeVisible();
    await box.fill("The second line matters");
    upload.release();
    await expect(page.locator(".toast")).toContainText("Your message in “Rewrite the importer” wasn't sent. An attachment didn't upload. Retry it or remove it, then send. Its words and attachments are back in the message box, above what you typed since.");
    await expect(box).toHaveValue("Here is the photo of the error.\n\nThe second line matters");
    const photo = page.locator(".composer-file").filter({ hasText: "error.png" });
    await expect(photo).toBeVisible();
    // Sent again it all goes, once.
    works = true;
    await photo.getByRole("button", { name: "Retry" }).click();
    await expect(photo).toContainText("Ready");
    await sendButton(page).click();
    await expect.poll(() => posts).toEqual([{ id: expect.any(String), text: "Here is the photo of the error.\n\nThe second line matters", attachments: ["error.png"] }]);
    await expect(box).toHaveValue("");
    await expect(photo).toHaveCount(0);
  } finally {
    upload.release();
  }
});

test("attachments that waited when the page had to load again: it says once that they're gone, and keeps the words", async ({ page }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
  await page.goto("/#/");
  const { ids } = await given(page);
  await page.route("**/uploads?name=*", (r) => r.fulfill({ json: { filename: "error.png" } }));
  await page.goto(`/#/room/${ids.long}`);
  await page.reload();
  const photo = { name: "error.png", mimeType: "image/png", buffer: Buffer.from("png") };
  await messageBox(page).fill("Look at this photo.");
  await page.locator('input[aria-label="Choose attachments"]').setInputFiles(photo);
  await expect(page.locator(".composer-file")).toContainText("Ready");
  // What a phone does to a page while another app is in front.
  await page.reload();
  await expect(page.locator(".toast")).toContainText("This page had to load again, so an attachment you hadn't sent is gone. Attach it again.");
  await expect(messageBox(page)).toHaveValue("Look at this photo.");
  await expect(page.locator(".composer-file")).toHaveCount(0);
  // Attached again and taken off, there's nothing to say any more.
  await page.locator('input[aria-label="Choose attachments"]').setInputFiles(photo);
  await page.locator(".composer-file").getByRole("button", { name: /^Remove/ }).click();
  await expect(page.locator(".composer-file")).toHaveCount(0);
  await page.reload();
  await expect(messageBox(page)).toHaveValue("Look at this photo.");
  await expect(page.locator(".toast")).toHaveCount(0);
});

test("a message on its way in one tab is left alone by a tab opened meanwhile, which has its words once the first is closed", async ({ page, context }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
  await page.goto("/#/");
  const { ids } = await given(page);
  const second = await context.newPage();
  await second.goto("/#/");
  await given(second);
  let upload = gate();
  const posts: unknown[] = [];
  for (const tab of [page, second]) {
    await tab.route("**/uploads?name=*", async (r) => {
      await upload.wait;
      await r.fulfill({ json: { filename: "notes.txt" } });
    });
    await tab.route(`**/api/rooms/${ids.long}/messages`, (r) => (posts.push(r.request().postDataJSON()), r.fulfill({ json: {} })));
  }
  const sendNotes = async (words: string) => {
    await messageBox(page).fill(words);
    await page.locator('input[aria-label="Choose attachments"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
    await sendButton(page).click();
    await expect(page.getByText("Finishing uploads…")).toBeVisible();
  };
  try {
    await page.goto(`/#/room/${ids.long}`);
    await page.reload();
    await sendNotes("Here are the notes");
    await second.goto(`/#/room/${ids.long}`);
    await second.reload();
    await expect(messageBox(second)).toBeVisible();
    await second.waitForTimeout(1500);
    await expect(second.locator(".toast")).toHaveCount(0);
    await expect(messageBox(second)).toHaveValue("");
    upload.release();
    await expect.poll(() => posts).toEqual([{ id: expect.any(String), text: "Here are the notes", attachments: ["notes.txt"] }]);
    await expect(page.getByText("Sending…")).toHaveCount(0);

    // Closed before it could go: the tab that's open says so.
    upload = gate();
    await sendNotes("And the ones from today");
    await second.reload();
    await expect(messageBox(second)).toBeVisible();
    await page.close();
    await expect(second.locator(".toast")).toContainText("Your message in “Rewrite the importer” wasn't sent. Crosstalk was closed before it could go. Its words are back in the message box. Its attachments have to be added again.");
    await expect(messageBox(second)).toHaveValue("And the ones from today");
    expect(posts).toHaveLength(1);
  } finally {
    upload.release();
  }
});

test("a message that fails after its chat was left: the notice says so, names the chat and opens it, with the words in its box", async ({ page }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
  await page.goto("/#/");
  const { ids } = await given(page);
  const answer = gate();
  let posts = 0;
  await page.route(`**/api/rooms/${ids.long}/messages`, async (r) => {
    posts++;
    await answer.wait;
    await r.fulfill({ status: 507, json: { error: "The disk of this machine is full." } });
  });
  try {
    await page.goto(`/#/room/${ids.long}`);
    await page.reload();
    await messageBox(page).fill("Please deploy the fix before nine");
    await sendButton(page).click();
    await expect.poll(() => posts).toBe(1);
    await leave(page);
    answer.release();
    const notice = page.locator(".toast");
    await expect(notice).toContainText("Your message in “Rewrite the importer” wasn't sent. The disk of this machine is full. Its words are waiting in that chat's message box.");
    await notice.getByRole("button", { name: "Open", exact: true }).click();
    await expect(messageBox(page)).toHaveValue("Please deploy the fix before nine");
    expect(new URL(page.url()).hash).toBe(`#/room/${ids.long}`);
  } finally {
    answer.release();
  }
});

test("with this device's storage full, a message that was sent doesn't come back in its box", async ({ page }) => {
  test.skip(!/-390$/.test(test.info().project.name), "Once per browser.");
  await page.goto("/#/");
  const { ids } = await given(page);
  const posts: { text: string }[] = [];
  await page.route(`**/api/rooms/${ids.long}/messages`, (r) => (posts.push(r.request().postDataJSON()), r.fulfill({ json: {} })));
  await page.goto(`/#/room/${ids.long}`);
  await page.reload();
  const box = messageBox(page);
  await expect(box).toBeVisible();
  // Room for the first words of a draft, and no more.
  await page.evaluate(() => {
    let filler = "";
    for (let step = 8 * 1024 * 1024; step >= 1; step = Math.floor(step / 2)) {
      try {
        localStorage.setItem("filler", filler + "x".repeat(step));
        filler += "x".repeat(step);
      } catch { /* full */ }
    }
    localStorage.setItem("filler", filler.slice(0, -50));
  });
  const words = "Deploy the new version to the server tonight";
  await box.pressSequentially(words);
  const saved = await page.evaluate((id) => localStorage.getItem(`crosstalk.draft.${JSON.stringify(["", id])}`), ids.long);
  expect(words.startsWith(saved!) && saved !== words).toBe(true);
  await sendButton(page).click();
  await expect.poll(() => posts.map((p) => p.text)).toEqual([words]);
  await expect(page.getByRole("status").filter({ hasText: "Sending…" })).toHaveCount(0);
  await leave(page);
  await comeBack(page, ids.long);
  await expect(box).toHaveValue("");
});
