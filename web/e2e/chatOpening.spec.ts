import type { APIRequestContext, Page } from "@playwright/test";
import type { Activity, Message, Room, StateSnapshot, Turn } from "@crosstalk/shared";
import { test, expect } from "./fixtures";

// Going to a long chat shows its newest messages at once: a screenful is drawn with it and the rest right after
// (views/useDrawnFrom.ts), its folded steps aren't drawn at all (ActivityBlock.tsx), and its history comes in two parts
// (hubStore.ts loadHistory). What these hold it to: how much is on the page in the first frame, not how long that took
// (a test machine's clock says little), and that nothing on screen moves while the rest comes in.

const HUB = "http://127.0.0.1:8451";
/** A phone and a wide window, in both engines. */
const onPhoneAndWide = () => test.skip(!/-(390|1440)$/.test(test.info().project.name), "A phone and a wide window.");

const TURNS = 100;
const STEPS = 60;
/** The newest reply's, as after hours of work. */
const MANY = 500;

/** A chat with 200 messages and more than 6,000 steps, paged as the hub pages it, and a short one to come from. */
async function longChat(page: Page, request: APIRequestContext, token: string) {
  const headers = { authorization: `Bearer ${token}` };
  const chat = async (name: string): Promise<Room> => await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name } })).json();
  const room = await chat("Long chat");
  const other = await chat("Short chat");
  const snapshot: StateSnapshot = await (await request.get(`${HUB}/api/state`, { headers })).json();
  const member = snapshot.members.find((m) => m.roomId === room.id)!;
  const base = Date.now() - 86_400_000;
  // As old as its messages: older ones than their chat would be another's, copied into it (ChatScreen's `copiedBefore`).
  room.createdAt = snapshot.rooms.find((r) => r.id === room.id)!.createdAt = base;
  const messages: Message[] = [];
  const turns: Turn[] = [];
  const activities: Activity[] = [];
  const message = (kind: Message["authorKind"], text: string, turnId: string | null) => {
    const seq = messages.length + 1;
    const at = base + seq * 60_000;
    messages.push({ id: `m-${seq}`, seq, roomId: room.id, authorKind: kind, authorName: kind === "human" ? "Phone" : member.handle, memberId: kind === "agent" ? member.id : null, text, mentions: [], turnId, status: "done", createdAt: at, updatedAt: at });
    return messages.at(-1)!;
  };
  for (let t = 1; t <= TURNS; t++) {
    const asked = message("human", `Question ${t}`, null);
    const reply = message("agent", `Answer ${t}. ${"It says a little more than one line does. ".repeat(1 + (t % 7))}`, `t-${t}`);
    turns.push({ id: `t-${t}`, roomId: room.id, memberId: member.id, triggerMessageId: asked.id, replyMessageId: reply.id, hop: 0, chainId: `t-${t}`, origin: "human", status: "done", error: null, usage: null, createdAt: asked.createdAt, startedAt: asked.createdAt, endedAt: reply.createdAt });
    for (let i = 1; i <= (t === TURNS ? MANY : STEPS); i++) activities.push({ id: `a-${t}-${i}`, roomId: room.id, turnId: `t-${t}`, memberId: member.id, kind: "command", title: `step ${t}.${i}`, detail: "ok", status: "done", createdAt: asked.createdAt + i, updatedAt: asked.createdAt + i });
  }
  const asked: string[] = [];
  await page.routeWebSocket("**/api/ws?**", (socket) => socket.onMessage((data) => { if (JSON.parse(String(data)).t === "ping") socket.send(JSON.stringify({ t: "pong" })); }));
  await page.route("**/api/state", (r) => r.fulfill({ json: snapshot }));
  await page.route(`**/api/rooms/${room.id}/history**`, (r) => {
    const q = new URL(r.request().url()).searchParams;
    const before = Number(q.get("before")) || Infinity;
    const limit = Number(q.get("limit"));
    asked.push(`${limit}${before < Infinity ? ` before ${before}` : ""}`);
    const shown = messages.filter((m) => m.seq! < before).slice(-limit);
    const ids = new Set(shown.map((m) => m.turnId));
    return r.fulfill({ json: { room, messages: shown, turns: turns.filter((t) => ids.has(t.id)), activities: activities.filter((a) => ids.has(a.turnId)), approvals: [], tasks: {}, totals: null, hasMore: (shown[0]?.seq ?? 1) > 1 } });
  });
  return {
    room, other, asked,
    /** On the short chat, with nothing left to do. */
    start: async () => {
      await page.goto(`/#/room/${other.id}`);
      await expect(page.getByRole("heading", { name: "Short chat", exact: true })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    },
    /** To the long chat once more, which the app has loaded by then (as it has any chat you go back to). */
    loaded: async () => {
      await page.evaluate((id) => void (location.hash = `#/room/${id}`), room.id);
      await expect(page.locator(".messages [data-mid]")).toHaveCount(80);
      await page.evaluate((id) => void (location.hash = `#/room/${id}`), other.id);
      await expect(page.getByRole("heading", { name: "Short chat", exact: true })).toBeVisible();
    },
    cleanup: async () => {
      for (const id of [room.id, other.id]) await request.delete(`${HUB}/api/rooms/${id}`, { headers });
    },
  };
}

type Frame = { drawn: number; steps: number; elements: number; newest: number | null; read: number | null };

/**
 * Goes to the chat and looks at every frame until all 80 messages are there: how many are drawn, and how far the newest
 * message's end is from the bottom of the list. `scrollUp`: by this much as soon as it shows, as a hand would; from then
 * on `read` is where the message at the top of the screen is.
 */
const open = (page: Page, roomId: string, scrollUp = 0): Promise<Frame[]> =>
  page.evaluate(
    ({ roomId, scrollUp }) =>
      new Promise((done, fail) => {
        const frames: Frame[] = [];
        let reading: Element | null = null;
        const until = performance.now() + 15_000;
        location.hash = `#/room/${roomId}`;
        const look = () => {
          const list = document.querySelector<HTMLElement>(".messages");
          const rows = list ? [...list.querySelectorAll("[data-mid]")] : [];
          if (list && rows.length) {
            const box = list.getBoundingClientRect();
            const last = list.querySelector('[data-mid="m-200"]')?.getBoundingClientRect();
            frames.push({ drawn: rows.length, steps: list.querySelectorAll(".act-row").length, elements: list.querySelectorAll("*").length, newest: last ? box.bottom - last.bottom : null, read: reading?.isConnected ? reading.getBoundingClientRect().top - box.top : null });
            if (scrollUp && !reading) {
              list.scrollTop -= scrollUp;
              reading = rows.find((r) => r.getBoundingClientRect().bottom > box.top + 1)!;
              frames.at(-1)!.read = reading.getBoundingClientRect().top - box.top;
            }
          }
          if (rows.length >= 80 && frames.length > 3 && frames.at(-4)!.drawn >= 80) return done(frames);
          if (performance.now() > until) return fail(new Error(`Only ${rows.length} messages were drawn.`));
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    { roomId, scrollUp },
  );

const spread = (xs: (number | null)[]) => {
  const seen = xs.filter((x): x is number => x !== null);
  return Math.max(...seen) - Math.min(...seen);
};

test("a long chat opens at its newest messages, and the rest comes in without moving them", async ({ page, request, token }) => {
  onPhoneAndWide();
  const c = await longChat(page, request, token);
  try {
    await c.start();
    for (const again of [false, true]) {
      if (again) await c.loaded();
      const frames = await open(page, c.room.id);
      // The first thing on screen is the newest message, with about a screenful above it…
      expect(frames[0].newest, "the newest message is there from the first frame").not.toBeNull();
      expect(frames[0].drawn, "messages in the first frame").toBeLessThanOrEqual(40);
      expect(frames.at(-1)!.drawn).toBe(80);
      // …where it stays, to the pixel, while the others come in above it.
      expect(spread(frames.map((f) => f.newest)), "how far the newest message moved").toBeLessThanOrEqual(1);
      // And it fills the screen: nothing empty over the messages that show.
      const top = await page.locator(".messages").evaluate((el) => el.scrollTop);
      expect(top).toBeGreaterThan(500);
      await page.evaluate((id) => void (location.hash = `#/room/${id}`), c.other.id);
      await expect(page.getByRole("heading", { name: "Short chat", exact: true })).toBeVisible();
    }
    // Its newest messages were asked for first, then the rest of the page: never the whole of it at once.
    expect(c.asked).toEqual(["12", "68 before 189"]);
  } finally {
    await c.cleanup();
  }
});

test("folded steps aren't on the page: a chat with thousands of them stays light, and a tap shows them in the same frame", async ({ page, request, token }) => {
  onPhoneAndWide();
  const c = await longChat(page, request, token);
  try {
    await c.start();
    const frames = await open(page, c.room.id);
    expect(Math.max(...frames.map((f) => f.steps))).toBe(0);
    expect(frames.at(-1)!.elements, "elements for 80 messages with 2,840 steps").toBeLessThan(5_000);
    const steps = page.locator(".messages .activity").last();
    await expect(steps.locator(":scope > summary")).toContainText(`${MANY} commands`);
    // Opened: they're there before the browser draws again, never an empty list for a moment.
    const opened = await steps.evaluate((el: HTMLDetailsElement) => {
      el.querySelector("summary")!.click();
      return new Promise<{ open: boolean; rows: number }>((done) => requestAnimationFrame(() => done({ open: el.open, rows: el.querySelectorAll(".act-row").length })));
    });
    // A long list's first ones, that is: more than fit on the screen, and the rest right after.
    expect(opened.open).toBe(true);
    expect(opened.rows).toBeGreaterThanOrEqual(50);
    expect(opened.rows).toBeLessThan(200);
    await expect(steps.locator(".act-row")).toHaveCount(MANY);
    await expect(steps.locator(".act-row").last()).toHaveText(`step ${TURNS}.${MANY}`);
    // From the keyboard as well, and closed and opened again they're as they were left.
    const before = page.locator(".messages .activity").nth(-2);
    await before.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    await expect(before.locator(".act-row")).toHaveCount(STEPS);
    await before.locator(".act-row > summary").first().click();
    await expect(before.locator(".act-row > pre")).toHaveText("ok");
    await before.locator(":scope > summary").click();
    // (A closed details still has a box in both engines, scrollPlace.ts isDrawn: ask the browser itself.)
    await expect.poll(() => before.locator(".act-row > pre").evaluate((el) => el.checkVisibility())).toBe(false);
    await before.locator(":scope > summary").click();
    await expect.poll(() => before.locator(".act-row > pre").evaluate((el) => el.checkVisibility())).toBe(true);
  } finally {
    await c.cleanup();
  }
});

test("scrolled up while the rest comes in, what you read stays where it is", async ({ page, request, token }) => {
  onPhoneAndWide();
  const c = await longChat(page, request, token);
  try {
    await c.start();
    await c.loaded();
    const frames = await open(page, c.room.id, 150);
    expect(frames.at(-1)!.drawn).toBe(80);
    expect(spread(frames.map((f) => f.read)), "how far the message being read moved").toBeLessThanOrEqual(1);
    await expect(page.getByRole("button", { name: "Jump to latest", exact: true })).toBeVisible();
  } finally {
    await c.cleanup();
  }
});

test("an older page comes in above what you read, which stays where it is", async ({ page, request, token }) => {
  onPhoneAndWide();
  const c = await longChat(page, request, token);
  try {
    await c.start();
    await open(page, c.room.id);
    const more = page.getByRole("button", { name: "Load earlier messages", exact: true });
    // The page before, and then the last one, where the button itself goes.
    for (const [oldest, then, asked] of [[121, 160, "80 before 121"], [41, 200, "80 before 41"]] as const) {
      await more.scrollIntoViewIfNeeded();
      const first = page.locator(`[data-mid="m-${oldest}"]`);
      await expect(first).toBeVisible();
      const moved = await page.evaluate(
        ({ oldest, then }) =>
          new Promise<number>((done) => {
            const list = document.querySelector<HTMLElement>(".messages")!;
            const first = list.querySelector(`[data-mid="m-${oldest}"]`)!;
            const at = () => first.getBoundingClientRect().top - list.getBoundingClientRect().top;
            const was = at();
            let most = 0;
            [...list.querySelectorAll("button")].find((b) => b.textContent === "Load earlier messages")!.click();
            const look = () => {
              most = Math.max(most, Math.abs(at() - was));
              if (list.querySelectorAll("[data-mid]").length >= then) done(most);
              else requestAnimationFrame(look);
            };
            requestAnimationFrame(look);
          }),
        { oldest, then },
      );
      expect(moved).toBeLessThanOrEqual(1);
      await expect(first).toBeInViewport();
      expect(c.asked.at(-1)).toBe(asked);
    }
    await expect(more).toHaveCount(0);
  } finally {
    await c.cleanup();
  }
});

test("what looks through the chat's text has all of it drawn first, wherever the drawing was", async ({ page, request, token }) => {
  onPhoneAndWide();
  const c = await longChat(page, request, token);
  try {
    await c.start();
    await c.loaded();
    const seen = await page.evaluate(async (id) => {
      const { drawAllMessages } = await import("/src/drawInParts.ts" as string);
      location.hash = `#/room/${id}`;
      const rows = () => document.querySelectorAll(".messages [data-mid]").length;
      while (!rows()) await new Promise((done) => requestAnimationFrame(done));
      const before = rows();
      drawAllMessages();
      const list = document.querySelector<HTMLElement>(".messages")!;
      return { before, after: rows(), atEnd: list.scrollHeight - list.scrollTop - list.clientHeight };
    }, c.room.id);
    expect(seen.before).toBeLessThan(80);
    expect(seen.after).toBe(80);
    expect(seen.atEnd).toBeLessThanOrEqual(1);
  } finally {
    await c.cleanup();
  }
});
