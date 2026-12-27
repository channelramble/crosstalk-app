import type { APIRequestContext, Locator, Page, WebSocketRoute } from "@playwright/test";
import type { Member, Message, Room } from "@crosstalk/shared";
import { test, expect, noHorizontalOverflow } from "./fixtures";

const hub = "http://127.0.0.1:8451";

/** A real chat whose history and live events the test writes (its agent never runs). */
async function chat(page: Page, request: APIRequestContext, token: string, name: string) {
  const headers = { authorization: `Bearer ${token}` };
  const room: Room = await (await request.post(`${hub}/api/chats`, { headers, data: { provider: "claude", name } })).json();
  const snapshot = await (await request.get(`${hub}/api/state`, { headers })).json();
  const member: Member = snapshot.members.find((m: Member) => m.roomId === room.id);
  const history = { room, messages: [] as Message[], turns: [], activities: [], approvals: [], tasks: {}, totals: null, hasMore: false };
  let seq = 0;
  const at = () => 1_700_000_000_000 + seq * 1000;
  const message = (kind: "human" | "agent", text: string, extra: Partial<Message> = {}): Message =>
    ({ id: `tm-${++seq}`, seq, roomId: room.id, authorKind: kind, authorName: kind === "human" ? "Phone" : member.handle, memberId: kind === "agent" ? member.id : null, text, mentions: [], turnId: null, status: "done", createdAt: at(), updatedAt: at(), ...extra }) as Message;
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/api/ws?**", (ws) => {
    socket = ws;
    ws.onMessage((data) => { if (JSON.parse(String(data)).t === "ping") ws.send(JSON.stringify({ t: "pong" })); });
  });
  delete member.readSeq;
  const read = () => ({ ...snapshot, members: snapshot.members.map((m: Member) => (m.id === member.id ? { ...m, readSeq: Math.max(0, ...history.messages.map((x) => x.seq ?? 0)) } : m)) });
  await page.route("**/api/state", (r) => r.fulfill({ json: read() }));
  await page.route(`**/api/rooms/${room.id}/history**`, (r) => r.fulfill({ json: history }));
  const send = (event: unknown) => socket!.send(JSON.stringify(event));
  const open = async () => {
    await page.goto(`/#/room/${room.id}`);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  };
  return { room, member, history, message, send, open, cleanup: () => request.delete(`${hub}/api/rooms/${room.id}`, { headers }) };
}

const paragraphs = (what: string, n: number) => Array.from({ length: n }, (_, i) => `${what}, paragraph ${i + 1}. It says a few words so that it takes a line or two on a phone.`).join("\n\n");
/** A message with its row of actions, by its id. */
const box = (page: Page, id: string) => page.locator(".your-msg", { has: page.locator(`[data-mid="${id}"]`) });
const TOP = "Jump to the top of this message";
/** How far the message's first line is below the top of the chat's visible part (negative: scrolled off above it). */
const fromTop = (page: Page, id: string) =>
  page.evaluate((id) => {
    const el = document.querySelector(`[data-mid="${id}"]`)!.closest(".your-msg")!;
    return Math.round(el.getBoundingClientRect().top - document.querySelector(".messages")!.getBoundingClientRect().top);
  }, id);
/** Opens a message's actions by a tap on its text, wherever the chat is. */
async function openActions(page: Page, id: string) {
  const b = box(page, id);
  await b.locator("p").last().scrollIntoViewIfNeeded();
  await b.locator("p").last().click();
  await expect(b.locator(".msg-actions").getByRole("button", { name: /^Copy/ })).toBeVisible();
  return b.locator(".msg-actions");
}

test("Top, beside Copy under a long message, goes to the message's first line; a short message has no such button", async ({ page, request, token }) => {
  const s = await chat(page, request, token, "Top of message");
  try {
    s.history.messages.push(
      s.message("human", "A short question."),
      s.message("agent", paragraphs("The long reply", 40)),
      s.message("human", paragraphs("My long message", 90)),
      s.message("agent", "A short answer."),
    );
    await s.open();
    await expect(page.getByText("A short answer.")).toBeVisible();

    // Short ones: Copy and the rest, no Top.
    for (const id of ["tm-4", "tm-1"]) {
      const row = await openActions(page, id);
      await expect(row.getByRole("button", { name: TOP })).toHaveCount(0);
    }

    // The long reply, from its last lines: its first line is far above the screen.
    let row = await openActions(page, "tm-2");
    expect(await fromTop(page, "tm-2")).toBeLessThan(-300);
    const top = row.getByRole("button", { name: TOP });
    await expect(top).toBeVisible();
    await expect(top).toHaveText("Top");
    await noHorizontalOverflow(page);
    await top.click();
    // Its first line is at the top of the chat now, with a little air over it and nothing of it cut off.
    await expect.poll(() => fromTop(page, "tm-2")).toBeGreaterThanOrEqual(0);
    await expect.poll(() => fromTop(page, "tm-2")).toBeLessThanOrEqual(24);
    await expect(page.getByText("The long reply, paragraph 1.", { exact: false })).toBeInViewport();
    // The chat isn't at its newest message any more, and says so.
    await expect(page.getByRole("button", { name: /latest/i })).toBeVisible();
    // My own long message has it too.
    row = await openActions(page, "tm-3");
    expect(await fromTop(page, "tm-3")).toBeLessThan(-200);
    await row.getByRole("button", { name: TOP }).click();
    await expect.poll(() => fromTop(page, "tm-3")).toBeGreaterThanOrEqual(0);
    await expect.poll(() => fromTop(page, "tm-3")).toBeLessThanOrEqual(24);
    await expect(page.getByText("My long message, paragraph 1.", { exact: false })).toBeInViewport();
    await noHorizontalOverflow(page);
  } finally {
    await s.cleanup();
  }
});

/** How many rows an element's buttons stand in. */
const rowsOf = (row: Locator) => row.getByRole("button").evaluateAll((all) => new Set(all.filter((b) => b.getClientRects().length).map((b) => Math.round(b.getBoundingClientRect().top))).size);

test("on a phone, hiding a long reply takes no row of its own over it", async ({ page, request, token }) => {
  const s = await chat(page, request, token, "A reply's actions");
  try {
    s.history.messages.push(s.message("human", "A short question."), s.message("agent", paragraphs("The long reply", 40)), s.message("human", "And more."));
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 740 });
      await s.open();
      const row = await openActions(page, "tm-2");
      const hide = row.getByRole("button", { name: "Hide from other models", exact: true });
      await expect(hide).toHaveText("Hide", { useInnerText: true });
      expect((await hide.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(row.getByRole("button", { name: "Rewind to here" })).toBeVisible();
      await expect(row.getByRole("button", { name: TOP })).toBeVisible();
      const rows = await rowsOf(row);
      await hide.evaluate((b) => (b.style.display = "none"));
      expect(rows).toBe(await rowsOf(row));
      await page.reload();
    }
  } finally {
    await s.cleanup();
  }
});

test("a message from another chat has its actions in one level row", async ({ page, request, token }) => {
  const s = await chat(page, request, token, "From another chat");
  try {
    s.history.messages.push(s.message("human", "The tests pass now.", { via: { hubId: "h", machine: "Mac mini", chatId: "r_other", chatName: "Release notes", agent: "Codex", hop: 1, kind: "message" } }));
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 740 });
      await s.open();
      // From a computer's width to a phone's in one step: the docked list goes a frame later.
      if (width < 1000) await expect(page.locator(".app.docked")).toHaveCount(0);
      const row = page.locator(".relay-actions");
      await expect(row.getByRole("button")).toHaveCount(2);
      expect(await rowsOf(row)).toBe(1);
      await noHorizontalOverflow(page);
    }
  } finally {
    await s.cleanup();
  }
});

test("Top while a newer reply is being written: the chat goes up and stays there, not pulled back to the newest words", async ({ page, request, token }) => {
  const s = await chat(page, request, token, "Top while writing");
  try {
    s.history.messages.push(s.message("human", "Go on."), s.message("agent", paragraphs("The earlier reply", 40)), s.message("human", "And more."));
    await s.open();
    await expect(page.getByText("And more.")).toBeVisible();
    // A reply starts and keeps coming, the chat following it at the bottom.
    s.send({ t: "message", message: s.message("agent", "", { id: "live", status: "streaming" }) });
    await expect(page.locator(".msg.agent.streaming")).toHaveCount(1);
    let text = "";
    let going = true;
    const writing = (async () => {
      for (let i = 0; going && i < 600; i++) {
        const delta = i % 12 === 0 ? `\n\nLine ${i / 12 + 1} of the new reply. ` : `word${i} `;
        s.send({ t: "message.delta", roomId: s.room.id, messageId: "live", delta, offset: text.length });
        text += delta;
        await page.waitForTimeout(10);
      }
    })();
    await expect(page.locator(".msg.agent.streaming")).toContainText("Line 3");
    // The earlier reply's end is still on screen: its actions open on a tap, and Top is among them.
    const earlier = box(page, "tm-2");
    await earlier.locator("p").last().click();
    const top = earlier.locator(".msg-actions").getByRole("button", { name: TOP });
    await expect(top).toBeVisible();
    await top.click();
    await expect.poll(() => fromTop(page, "tm-2")).toBeGreaterThanOrEqual(0);
    await expect.poll(() => fromTop(page, "tm-2")).toBeLessThanOrEqual(24);
    // More words arrive: it stays where Top put it.
    const sofar = text.length;
    await expect.poll(() => text.length).toBeGreaterThan(sofar + 200);
    await page.waitForTimeout(150);
    const now = await fromTop(page, "tm-2");
    expect(now).toBeGreaterThanOrEqual(0);
    expect(now).toBeLessThanOrEqual(24);
    going = false;
    await writing;
  } finally {
    await s.cleanup();
  }
});
