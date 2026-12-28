import type { APIRequestContext, Page } from "@playwright/test";
import type { Approval, Member, Message, Room, Turn } from "@crosstalk/shared";
import { test, expect } from "./fixtures";

// A chat on a phone, under a finger: it moves up and down and never sideways, a wide table scrolls by itself with its words
// whole, files read as part of what's said, and a sheet comes down with the finger.

const HUB = "http://127.0.0.1:8451";
const onPhones = () => test.skip(!/-(320|390|430)$/.test(test.info().project.name), "Phone widths only.");

/** A chat with this history, its agent under a long name. */
async function chat(page: Page, request: APIRequestContext, token: string, texts: string[]) {
  const headers = { authorization: `Bearer ${token}` };
  const room: Room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Garden plan" } })).json();
  const snapshot = await (await request.get(`${HUB}/api/state`, { headers })).json();
  const member: Member = snapshot.members.find((m: Member) => m.roomId === room.id);
  member.handle = "the-gardener-of-the-long-bed-by-the-wall";
  const at = 1_700_000_000_000;
  const messages = texts.map((text, i): Message => ({ id: `pc-${i}`, seq: i + 1, roomId: room.id, authorKind: "agent", authorName: member.handle, memberId: member.id, text, mentions: [], turnId: `t-${i}`, status: "done", createdAt: at + i, updatedAt: at + i }));
  const turns = texts.map((_, i) => ({ id: `t-${i}`, roomId: room.id, memberId: member.id, triggerMessageId: null, replyMessageId: `pc-${i}`, hop: 0, chainId: `t-${i}`, origin: "human", status: "done", error: null, usage: null, createdAt: at + i, startedAt: at + i, endedAt: at + i }) as Turn);
  const approvals: Approval[] = [{ id: "pc-answered", roomId: room.id, memberId: member.id, turnId: "t-0", kind: "command", title: "Run a command", detail: "ls", status: "approved", decision: "approve_always", decidedBy: "iPhone of the gardening club (home screen app)", createdAt: at, decidedAt: at }];
  await page.route("**/api/state", (r) => r.fulfill({ json: snapshot }));
  await page.route(`**/api/rooms/${room.id}/history**`, (r) => r.fulfill({ json: { room, messages, turns, activities: [], approvals, tasks: {}, totals: null, hasMore: false } }));
  await page.goto(`/#/room/${room.id}`);
  await expect(page.locator(".msg.agent").first()).toBeVisible();
  return () => request.delete(`${HUB}/api/rooms/${room.id}`, { headers });
}

test("a chat can't be pushed sideways, whatever is in it", async ({ page, request, token }) => {
  onPhones();
  const cleanup = await chat(page, request, token, [
    "Done.",
    "| Bed | Plant | Sun | Water | Harvest |\n| --- | --- | --- | --- | --- |\n| North | Parsley and chives in partial shade | Partial | Every second day | June to October |",
    "```ts\nexport async function plantBeds(beds: Bed[], calendar: Calendar, options: PlantingOptions): Promise<void> {}\n```",
    `https://example.org/${"garden/".repeat(20)}plan and Rindfleischetikettierungsueberwachungsaufgabenuebertragungsgesetz`,
  ]);
  try {
    await expect(page.locator(".approval")).toContainText("always allowed");
    const messages = page.locator(".messages");
    expect(await messages.evaluate((el) => {
      const wide = el.scrollWidth - el.clientWidth;
      el.scrollLeft = 60;
      return { wide, moved: el.scrollLeft };
    })).toEqual({ wide: 0, moved: 0 });
    // The names give way, the time and Copy stay in one line inside the chat.
    const head = page.locator(".msg.agent .head").first();
    const edge = await messages.evaluate((el) => el.getBoundingClientRect().right);
    const copy = (await head.locator(".head-copy").boundingBox())!;
    expect(copy.x + copy.width).toBeLessThanOrEqual(edge);
    expect((await head.boundingBox())!.height).toBeLessThan(40);
  } finally { await cleanup(); }
});

for (const finger of [true, false]) {
  test(finger ? "selected words stay in their place on a phone" : "words dragged from the chat are never a file to attach", async ({ page, request, token }) => {
    onPhones();
    await page.addInitScript((coarse) => {
      const ask = window.matchMedia.bind(window);
      window.matchMedia = (q) => (q === "(pointer: coarse)" ? Object.defineProperty(ask(q), "matches", { value: coarse }) : ask(q));
    }, finger);
    const cleanup = await chat(page, request, token, ["Order the seeds in March, [from the list](https://example.org/seeds)."]);
    try {
      // What a system does with a long press on words, let go over the message box: some call the words a file.
      const drag = (where: string) => page.locator(where).last().evaluate((el) => {
        const from = el.matches("a") ? el : el.firstChild!;
        const data = new DataTransfer();
        data.items.add(new File(["Order the seeds"], "words", { type: "" }));
        const send = (type: string, at: Node) => {
          const e = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperty(e, "dataTransfer", { value: data });
          return at.dispatchEvent(e);
        };
        const lifts = send("dragstart", from);
        if (lifts) for (const type of ["dragover", "drop"]) send(type, document.querySelector(".messages")!);
        send("dragend", from);
        return lifts;
      });
      expect(await drag(".msg.agent .md p")).toBe(!finger);
      expect(await drag(".msg.agent .md a")).toBe(!finger);
      await expect(page.getByText("Drop files or folders to attach them")).toHaveCount(0);
      await expect(page.locator(".composer-files")).toHaveCount(0);
    } finally { await cleanup(); }
  });
}

test("a request to run a command says why once and the command once, whole", async ({ page, request, token }) => {
  onPhones();
  const cleanup = await chat(page, request, token, ["I'll water them."]);
  try {
    await expect(page.locator(".msg.agent").first()).toBeVisible();
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts" as string);
      const s = useStore.getState(), member = Object.values(s.members).find((m: any) => m.roomId === s.roomId) as { id: string };
      const command = "for bed in north south; do\n  water \"$bed\"\ndone";
      s.approvals["ap-water"] = { id: "ap-water", roomId: s.roomId, memberId: member.id, turnId: null, kind: "command", title: command.replace(/\s+/g, " "), detail: "# Water both beds\n" + command, status: "pending", decision: null, decidedBy: null, createdAt: Date.now(), decidedAt: null, always: null };
      useStore.setState({ approvals: { ...s.approvals } });
    });
    const card = page.locator('.approval[data-approval="ap-water"]').first();
    await expect(card.locator(".a-what")).toHaveText("Water both beds");
    expect(await card.locator("pre").textContent()).toBe('for bed in north south; do\n  water "$bed"\ndone');
    expect((await card.textContent())!.split("for bed in").length).toBe(2);
  } finally { await cleanup(); }
});

test("a table keeps its words whole and scrolls by itself", async ({ page, request, token }) => {
  onPhones();
  const cleanup = await chat(page, request, token, [
    "| Bed | Plant | Sun | Water | Harvest |\n| --- | --- | --- | --- | --- |\n| North | Parsley and chives in partial shade | Partial | Every second day | June to October |",
  ]);
  try {
    const cell = (name: string) => page.getByRole("cell", { name, exact: true });
    // One line each: as high as a line, not as the word is long.
    const line = await cell("North").evaluate((el) => {
      const words = document.createRange();
      words.selectNodeContents(el);
      return { lines: words.getClientRects().length };
    });
    expect(line.lines).toBe(1);
    await cell("June to October").scrollIntoViewIfNeeded();
    await expect(cell("June to October")).toBeInViewport({ ratio: 0.95 });
    expect(await page.locator(".messages").evaluate((el) => el.scrollLeft)).toBe(0);
  } finally { await cleanup(); }
});

test("a file among words is one of them, and can be opened from the keyboard", async ({ page, request, token }) => {
  onPhones();
  const cleanup = await chat(page, request, token, ["Keep the [plan](notes/plan.txt) beside the spade."]);
  try {
    await page.route("**/files?path=*", (r) => r.fulfill({ body: "Beds", contentType: "text/plain" }));
    const file = page.getByRole("button", { name: "plan", exact: true });
    const [word, sentence] = await Promise.all([file.boundingBox(), page.locator(".msg.agent .md p").boundingBox()]);
    expect(word!.height).toBeLessThan(30);
    expect(sentence!.height).toBeLessThan(60);
    const download = page.waitForEvent("download");
    await file.focus();
    await page.keyboard.press("Enter");
    expect((await download).suggestedFilename()).toBe("plan.txt");
  } finally { await cleanup(); }
});

test.describe("under a finger", () => {
  test.use({ hasTouch: true, isMobile: true });
  test("a sheet comes down with the finger and closes, or springs back when it's let go early", async ({ page, request, token, browserName }) => {
    test.skip(browserName !== "chromium" || !/-390$/.test(test.info().project.name), "Real touches are only sent to Chromium.");
    const cleanup = await chat(page, request, token, ["Done."]);
    try {
      await page.getByRole("button", { name: "Chat settings", exact: true }).click();
      const sheet = page.getByRole("dialog");
      const head = sheet.locator(".dialog-head");
      await expect(head).toBeVisible();
      const cdp = await page.context().newCDPSession(page);
      const pull = async (by: number) => {
        const box = (await head.boundingBox())!;
        const x = box.x + box.width / 2, y = box.y + 12;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let i = 1; i <= 8; i++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (by * i) / 8 }] });
          await page.waitForTimeout(30);
        }
        const moved = (await head.boundingBox())!.y - box.y;
        // It rests before it's let go, so only how far it came counts.
        await page.waitForTimeout(150);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        return moved;
      };
      const place = (await head.boundingBox())!.y;
      expect(await pull(60)).toBeCloseTo(60, 0);
      await expect.poll(async () => (await head.boundingBox())!.y).toBe(place);
      expect(await pull(400)).toBeGreaterThan(300);
      await expect(sheet).toHaveCount(0);
    } finally { await cleanup(); }
  });
});
