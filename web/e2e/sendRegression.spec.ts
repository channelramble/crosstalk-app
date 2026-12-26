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
