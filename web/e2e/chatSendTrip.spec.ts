import type { Message, Room, StateSnapshot } from "@crosstalk/shared";
import { test, expect } from "./fixtures";

// A message still going (its attachment finishing its upload) when its chat is left and opened again: the box drawn
// again says it's sending, Send waits, and once it has gone the box is empty, so the same words and file can't be sent
// twice. Nothing runs an agent: the hub's state, history and live connection are this test's, and the message's answer
// is played; only the upload goes to the test hub.

const HUB = "http://127.0.0.1:8451";

test("a message sent just before its chat was left and opened again isn't left in the box to be sent twice", async ({ page, request, token }) => {
  test.skip(!/-(390|320)$/.test(test.info().project.name), "On a phone.");
  const headers = { authorization: `Bearer ${token}` };
  const room: Room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Sent while away" } })).json();
  const snapshot: StateSnapshot = await (await request.get(`${HUB}/api/state`, { headers })).json();
  await page.routeWebSocket("**/api/ws?**", (socket) => {
    socket.onMessage((data) => {
      if (JSON.parse(String(data)).t === "ping") socket.send(JSON.stringify({ t: "pong" }));
    });
  });
  await page.route("**/api/state", (r) => r.fulfill({ json: snapshot }));
  await page.route(`**/api/rooms/${room.id}/history**`, (r) => r.fulfill({ json: { room, messages: [], turns: [], activities: [], approvals: [], tasks: {}, totals: null, hasMore: false } }));
  // The upload finishes only when the test says.
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/uploads?name=*", async (r) => {
    await held;
    await r.continue();
  });
  const sent: { text: string }[] = [];
  await page.route(`**/api/rooms/${room.id}/messages`, (r) => {
    const body = r.request().postDataJSON() as { text: string };
    sent.push(body);
    const now = Date.now();
    const saved: Message = { id: `trip-${sent.length}`, seq: sent.length, roomId: room.id, authorKind: "human", authorName: "Phone", memberId: null, text: body.text, mentions: [], turnId: null, status: "done", createdAt: now, updatedAt: now };
    return r.fulfill({ json: saved });
  });
  try {
    await page.goto(`/#/room/${room.id}`);
    const box = page.getByRole("textbox", { name: "Message", exact: true });
    await box.fill("Here is the file");
    await page.locator('input[aria-label="Choose attachments"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Finishing uploads…")).toBeVisible();
    // Away to the chat list and straight back, while it's still going.
    await page.evaluate(() => (location.hash = "#/"));
    await expect(box).toHaveCount(0);
    await page.evaluate((id) => (location.hash = `#/room/${id}`), room.id);
    await expect(box).toBeVisible();
    // Still going: said, and Send can't send it again meanwhile.
    await expect(page.getByRole("status").filter({ hasText: /^Finishing uploads…$/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    release();
    await expect.poll(() => sent.length).toBe(1);
    // Gone, once: nothing of it is left in the box.
    await expect(box).toHaveValue("");
    await expect(page.getByLabel("Attachments", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    expect(sent[0].text).toBe("Here is the file");
  } finally {
    release();
    await request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
  }
});

test("a chat renamed and quickly renamed back, before the machine has said so, ends up with the name typed last", async ({ page, request, token }) => {
  test.skip(!/-(390|320)$/.test(test.info().project.name), "On a phone.");
  const headers = { authorization: `Bearer ${token}` };
  const room: Room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Login page" } })).json();
  // A slow link: each rename takes a moment to reach the machine.
  await page.route(`**/api/rooms/${room.id}`, async (r) => {
    if (r.request().method() === "PATCH") await new Promise((done) => setTimeout(done, 700));
    await r.continue();
  });
  try {
    await page.goto(`/#/room/${room.id}`);
    const bar = page.locator(".main > .topbar");
    const box = page.getByRole("textbox", { name: "Chat name", exact: true });
    await bar.getByRole("button", { name: "Login page", exact: true }).click();
    await box.fill("Signup page");
    await box.press("Enter");
    // Straight back to the name it had, while the first rename is still on its way.
    await bar.getByRole("button", { name: "Signup page", exact: true }).click();
    await box.fill("Login page");
    await box.press("Enter");
    // Once both have reached the machine (each takes 0.7 s here), the chat is called what was typed last, there and here.
    await page.waitForTimeout(1600);
    expect(((await (await request.get(`${HUB}/api/state`, { headers })).json()).rooms as Room[]).find((r) => r.id === room.id)?.name).toBe("Login page");
    await expect(page.getByRole("heading", { level: 1, name: "Login page" })).toBeVisible();
  } finally {
    await request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
  }
});
