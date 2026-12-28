import type { Page, WebSocketRoute } from "@playwright/test";
import { test, expect, noHorizontalOverflow, openGroupSettings, addAccount, chatSettings, chatSettingsAll, plan, playAccounts, API_KEY, SIGNED_OUT } from "./fixtures";

const HUB = "http://127.0.0.1:8451";
// CT_SHOTS: a folder to save the phone screens in, to look at them.
const shot = (name: string) => (process.env.CT_SHOTS ? { path: `${process.env.CT_SHOTS}/${name}` } : {});
/** ConfirmButton doesn't take a quick double tap as its second step. */
const pastDoubleTap = (page: Page) => page.waitForTimeout(450);

/** The live updates, played here: what the app sends comes in `sent`, and `send` plays the hub's side. */
async function liveUpdates(page: Page) {
  let socket: WebSocketRoute | undefined;
  const sent: { t: string; [k: string]: unknown }[] = [];
  await page.routeWebSocket("**/api/ws?**", (ws) => {
    socket = ws;
    ws.onMessage((data) => {
      const e = JSON.parse(String(data));
      if (e.t === "ping") ws.send(JSON.stringify({ t: "pong" }));
      else sent.push(e);
    });
  });
  return {
    sent,
    send: (e: unknown) => socket!.send(JSON.stringify(e)),
    ready: () => expect.poll(() => !!socket).toBe(true),
    drop: () => socket!.close({ code: 1012, reason: "Browser test restart" }),
  };
}

type SignInSession = { id: string; provider: string; account: string; state: string; userCode: string | null; words: string; endedAt: number | null; [k: string]: unknown };

/**
 * The hub's side of a sign-in from the sign-in sheet (POST /api/signin and its session), played here: no agent's own
 * sign-in runs. `make(n, body)`: the n-th session asked for. Settings' older sign-in (a terminal, or Codex's device code
 * dialog) must not be asked for at all on a hub that has the sheet: `older` notes any call.
 */
async function signInPlayed(page: Page, make: (n: number, body: { provider: string; account: string }) => Partial<SignInSession>) {
  const sessions: SignInSession[] = [];
  const older: string[] = [];
  await page.route("**/api/accounts/*/*/login", (route) => {
    older.push(route.request().url());
    return route.fulfill({ status: 500, json: { error: "Settings' older sign-in was asked for" } });
  });
  await page.route("**/api/signin", (route) => {
    const body = route.request().postDataJSON() as { provider: string; account: string };
    const now = Date.now();
    const s: SignInSession = { id: `si_e2e${sessions.length + 1}`, provider: body.provider, account: body.account, accountLabel: null, machine: { id: "h_e2e", name: "Test hub" }, method: "device", state: "open", url: "https://example.com/login", userCode: null, wantsCode: false, codesSent: 0, codeRefused: false, words: "", startedAt: now, expiresAt: now + 15 * 60_000, endedAt: null, ...make(sessions.length + 1, body) };
    sessions.push(s);
    return route.fulfill({ json: s });
  });
  await page.route("**/api/signin/*", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop();
    const s = sessions.find((x) => x.id === id);
    if (!s) return route.fulfill({ status: 404, json: { error: "That sign-in has ended and gone. Start a new one.", code: "gone" } });
    if (route.request().method() === "DELETE" && !s.endedAt) Object.assign(s, { state: "cancelled", endedAt: Date.now(), words: "Sign-in stopped." });
    return route.fulfill({ json: s });
  });
  return { sessions, older };
}

test("accounts can be named, signed in independently, renamed and removed", async ({ page, request, token }) => {
  const auth = { authorization: `Bearer ${token}` };
  let accountId = "";
  // Each account's Sign in opens the sign-in sheet for that account: Codex's device code, played here.
  const played = await signInPlayed(page, (_n, b) => ({ accountLabel: "Browser Work", userCode: "WORK123", words: "Open the sign-in link on any device, sign in, and enter this code: WORK123.", account: b.account }));
  await page.goto("/#/settings/accounts");
  const card = page.getByRole("region", { name: "Codex accounts", exact: true });
  await addAccount(page, "Sign in to Codex");
  await page.getByRole("textbox", { name: "Account name", exact: true }).fill("Browser Work");
  await page.getByRole("dialog").getByRole("button", { name: "Save and sign in", exact: true }).click();
  // Straight on to signing it in.
  const sheet = page.getByRole("dialog", { name: /^Sign in to Codex \(Browser Work\) on / });
  await expect(sheet).toContainText("WORK123");
  const work = card.locator("div").filter({ has: page.getByText("Browser Work", { exact: true }) }).filter({ has: page.getByRole("button", { name: "Rename", exact: true }) }).last();
  const records = await (await request.get("http://127.0.0.1:8451/api/accounts", { headers: auth })).json();
  const record = records.find((a: { label: string }) => a.label === "Browser Work");
  accountId = record.id;
  try {
    // That account's sign-in, not the agent's own.
    expect(played.sessions.map((s) => [s.provider, s.account])).toEqual([["codex", accountId]]);
    // Main is already signed in: its status must not close Work's pending sign-in.
    await page.waitForTimeout(100);
    await expect(sheet).toBeVisible();
    await noHorizontalOverflow(page);
    // Put away, not stopped: its own Sign in comes back to the same sign-in instead of starting another.
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await work.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(sheet).toContainText("WORK123");
    expect(played.sessions).toHaveLength(1);
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    expect(played.older).toEqual([]);
    await work.getByRole("button", { name: "Rename", exact: true }).click();
    await page.getByRole("textbox", { name: "Account name", exact: true }).fill("Browser Personal");
    await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await expect(card.getByText("Browser Personal", { exact: true })).toBeVisible();
    const renamed = card.locator("div").filter({ has: page.getByText("Browser Personal", { exact: true }) }).filter({ has: page.getByRole("button", { name: "Remove", exact: true }) }).last();
    // Asked in the app's own sheet, which says what goes with it.
    await renamed.getByRole("button", { name: "Remove", exact: true }).click();
    const sure = page.getByRole("dialog", { name: /^Remove Browser Personal/ });
    await expect(sure).toContainText("It isn't signed in. Chats that used it keep their messages.");
    await sure.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(card.getByText("Browser Personal", { exact: true })).toHaveCount(0);
  } finally { await request.delete(`http://127.0.0.1:8451/api/accounts/codex/${accountId}`, { headers: auth }); }
});

test("two members of the same agent keep their selected account and scoped model list", async ({ page, request, token }) => {
  const auth = { authorization: `Bearer ${token}` };
  const account = await (await request.post("http://127.0.0.1:8451/api/accounts", { headers: auth, data: { provider: "codex", label: "Team Work" } })).json();
  const room = await (await request.post("http://127.0.0.1:8451/api/rooms", { headers: auth, data: { name: "Multi account", mode: "direct" } })).json();
  await request.post(`http://127.0.0.1:8451/api/rooms/${room.id}/members`, { headers: auth, data: { provider: "codex", handle: "personal", config: { account: "default" } } });
  await page.route("**/api/providers/codex/models*", (route) => {
    const selected = new URL(route.request().url()).searchParams.get("account") ?? "default";
    return route.fulfill({ json: { provider: "codex", accountId: selected, live: true, models: [{ id: `${selected}-model`, label: selected === "default" ? "Personal model" : "Work model", efforts: ["low"], defaultEffort: "low", isDefault: true }] } });
  });
  try {
    await page.goto(`/#/room/${room.id}`);
    await expect(page.locator(".topbar h1")).toHaveText("Multi account");
    // A room is a group chat now: its agents are added and changed from its settings.
    const settings = await openGroupSettings(page);
    await settings.getByRole("button", { name: "Add an agent", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add an agent", exact: true });
    await dialog.getByRole("button", { name: /^Codex / }).click();
    await dialog.getByRole("combobox", { name: "Account", exact: true }).selectOption(account.id);
    await dialog.getByText("Advanced: name, model, effort, instructions", { exact: true }).click();
    await expect(dialog.getByRole("option", { name: "Work model", exact: true })).toHaveCount(1);
    await expect(dialog.getByRole("option", { name: "Personal model", exact: true })).toHaveCount(0);
    await dialog.getByPlaceholder("codex", { exact: true }).fill("work");
    await dialog.getByRole("button", { name: "Add to chat", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const state = await (await request.get("http://127.0.0.1:8451/api/state", { headers: auth })).json();
    const members = state.members.filter((m: { roomId: string }) => m.roomId === room.id);
    expect(members).toHaveLength(2);
    expect(members.find((m: { handle: string }) => m.handle === "work").config.account).toBe(account.id);
    expect(members.find((m: { handle: string }) => m.handle === "personal").config.account ?? "default").toBe("default");
    await expect(settings.getByRole("region", { name: "@work", exact: true }).locator("> .cs-fold-head")).toContainText("Team Work");
    await noHorizontalOverflow(page);
  } finally {
    await request.delete(`http://127.0.0.1:8451/api/rooms/${room.id}`, { headers: auth });
    await request.delete(`http://127.0.0.1:8451/api/accounts/codex/${account.id}`, { headers: auth });
  }
});

test("usage from two accounts of the same provider never overwrites the other", async ({ page }) => {
  await page.route("**/api/state", async (route) => {
    const snap = await (await route.fetch()).json();
    snap.accounts = ["default", "work"].map((id) => ({ provider: "codex", id, label: id === "default" ? "Personal" : "Work", signedIn: true, account: `${id}@example.com`, plan: "Test", error: null, checkedAt: Date.now() }));
    snap.usage = ["default", "work"].map((id, i) => ({ provider: "codex", accountId: id, account: `${id}@example.com`, plan: "Test", windows: [{ label: "Weekly", usedPercent: i ? 72 : 12, resetsAt: null }], updatedAt: Date.now() }));
    await route.fulfill({ json: snap });
  });
  await page.goto("/#/usage");
  await expect(page.getByRole("heading", { name: "Codex · Personal", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Codex · Work", exact: true })).toBeVisible();
  await expect(page.getByText("12% used", { exact: true })).toBeVisible();
  await expect(page.getByText("72% used", { exact: true })).toBeVisible();
  await noHorizontalOverflow(page);
});

test("new chat selects an account before creating its agent", async ({ page, request, token }) => {
  const auth = { authorization: `Bearer ${token}` };
  const account = await (await request.post("http://127.0.0.1:8451/api/accounts", { headers: auth, data: { provider: "codex", label: "New room Work" } })).json();
  let roomId = "";
  await page.route("**/api/settings/defaults", (route) => route.fulfill({ json: { mode: "direct", agents: ["codex"], maxHops: 5, rounds: 1, parallel: false, agent: {} } }));
  // Signed in: New chat offers the sign-in instead of Start for one that isn't.
  const signedIn = (a: { id: string }) => (a.id === account.id ? { ...a, signedIn: true } : a);
  await page.route("**/api/accounts", async (route) => route.fulfill({ json: (await (await route.fetch()).json()).map(signedIn) }));
  await page.route("**/api/state", async (route) => {
    const state = await (await route.fetch()).json();
    await route.fulfill({ json: { ...state, accounts: state.accounts.map(signedIn) } });
  });
  try {
    await page.goto("/#/agent/codex");
    await page.getByRole("button", { name: "New chat", exact: true }).last().click();
    const dialog = page.getByRole("dialog", { name: "New chat with Codex", exact: true });
    await dialog.getByRole("radiogroup", { name: "Account", exact: true }).locator(`[role="radio"][data-value="${account.id}"]`).click();
    await dialog.getByRole("button", { name: "Start chat", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    roomId = new URL(page.url()).hash.split("/").pop()!;
    const state = await (await request.get("http://127.0.0.1:8451/api/state", { headers: auth })).json();
    const members = state.members.filter((m: { roomId: string }) => m.roomId === roomId);
    expect(members).toHaveLength(1);
    expect(members[0].config.account).toBe(account.id);
    await noHorizontalOverflow(page);
  } finally {
    if (roomId) await request.delete(`http://127.0.0.1:8451/api/rooms/${roomId}`, { headers: auth });
    await request.delete(`http://127.0.0.1:8451/api/accounts/codex/${account.id}`, { headers: auth });
  }
});

/** New chat with Claude Code, opened from its page, its account cards, and the one ticked. */
async function newClaudeChat(page: Page) {
  await page.goto("/#/agent/claude");
  await page.getByRole("button", { name: "New chat", exact: true }).last().click();
  const dialog = page.getByRole("dialog", { name: "New chat with Claude Code", exact: true });
  const cards = dialog.getByRole("radiogroup", { name: "Account", exact: true });
  return { dialog, card: (id: string) => cards.locator(`[role="radio"][data-value="${id}"]`), start: dialog.getByRole("button", { name: "Start chat", exact: true }) };
}

test("New chat goes to the plan that has messages left, and says until when the other one is out", async ({ page }) => {
  const asked = await playAccounts(page, [plan("claude", "default", "Main"), plan("claude", "work", "Work")], { "claude:default": 100, "claude:work": 18 });
  const { dialog, card, start } = await newClaudeChat(page);
  await expect(card("work")).toHaveAttribute("aria-checked", "true");
  await expect(card("default")).toContainText(/Out of messages until \w+ \d+:\d\d [AP]M/);
  await expect(card("work")).not.toContainText("Out of messages");
  await noHorizontalOverflow(page);
  await page.screenshot({ ...shot("new-chat-main-out.png"), animations: "disabled" });
  // Main can still be picked: it says what comes of that.
  await card("default").click();
  const why = dialog.getByRole("status").filter({ hasText: "out of messages" });
  await expect(why).toHaveText(/^Claude Code \(Main\) is out of messages until \w+ \d+:\d\d [AP]M, so it can't answer before then\.$/);
  await expect(start).toBeEnabled();
  await page.screenshot({ ...shot("new-chat-main-out-picked.png"), animations: "disabled" });
  await card("work").click();
  await expect(why).toHaveCount(0);
  await start.click();
  await expect.poll(() => asked).toMatchObject([{ provider: "claude", account: "work" }]);
});

test("New chat with the only plan out of messages says until when, before it's started", async ({ page }) => {
  await playAccounts(page, [plan("claude", "default", "Main")], { "claude:default": 100 });
  const { dialog, start } = await newClaudeChat(page);
  await expect(dialog.getByRole("radiogroup", { name: "Account", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("status").filter({ hasText: "out of messages" })).toHaveText(/^Claude Code is out of messages until \w+ \d+:\d\d [AP]M, so it can't answer before then\.$/);
  await expect(start).toBeEnabled();
  await noHorizontalOverflow(page);
  await page.screenshot({ ...shot("new-chat-only-plan-out.png"), animations: "disabled" });
});

test("a chat on a key that costs money is never a surprise: a plan goes first, and without one New chat shows what it's on", async ({ page }) => {
  // The key was added first, and Main, the default, is signed out: another plan answers.
  const accounts = [plan("claude", "default", "Main", SIGNED_OUT), plan("claude", "key", "API key", API_KEY), plan("claude", "work", "Work")];
  await playAccounts(page, accounts);
  const first = await newClaudeChat(page);
  await expect(first.card("work")).toHaveAttribute("aria-checked", "true");
  await first.dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  // No other plan: the key is ticked in plain sight, and Main is a tap away from its sign-in.
  accounts.pop();
  await page.reload();
  const { dialog, card, start } = await newClaudeChat(page);
  await expect(card("key")).toHaveAttribute("aria-checked", "true");
  await expect(card("key")).toContainText("API key, billed per use");
  await expect(card("default")).toContainText("Not signed in");
  await page.screenshot({ ...shot("new-chat-only-a-key.png"), animations: "disabled" });
  await card("default").click();
  await expect(start).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Sign in to Claude Code", exact: true })).toBeEnabled();
});

test("New chat keeps your saved model and effort when you tap another account and come back", async ({ page }) => {
  const asked = await playAccounts(page, [plan("claude", "default", "Main"), plan("claude", "work", "Work")], {}, { account: "work", model: "claude-fixture", effort: "high" });
  const { card, start } = await newClaudeChat(page);
  await expect(card("work")).toHaveAttribute("aria-checked", "true");
  await card("work").click();
  await card("default").click();
  await expect(card("default")).toHaveAttribute("aria-checked", "true");
  await card("work").click();
  await start.click();
  await expect.poll(() => asked).toMatchObject([{ account: "work", model: "claude-fixture", effort: "high" }]);
});

test("an expired Codex sign-in says so, and Start again shows a fresh code", async ({ page, request, token }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const live = await liveUpdates(page);
  let accountId = "";
  // The hub's side of the sign-in is played here: Codex itself never runs.
  const played = await signInPlayed(page, (n, b) => {
    accountId = b.account;
    const code = n === 1 ? "OLD1-CODE" : "NEW2-CODE";
    return { accountLabel: "Browser Expiry", url: "https://auth.example/codex/device", userCode: code, words: `Open the sign-in link on any device, sign in, and enter this code: ${code}.` };
  });
  const expired = { state: "expired", endedAt: Date.now(), userCode: null, words: "Nobody finished the sign-in within 15 minutes, so Crosstalk stopped it. Start again when you're ready." };
  try {
    await page.goto("/#/settings/accounts");
    await live.ready();
    const card = page.getByRole("region", { name: "Codex accounts", exact: true });
    await addAccount(page, "Sign in to Codex");
    await page.getByRole("textbox", { name: "Account name", exact: true }).fill("Browser Expiry");
    await page.getByRole("dialog").getByRole("button", { name: "Save and sign in", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: /^Sign in to Codex \(Browser Expiry\) on / });
    await expect(sheet).toContainText("OLD1-CODE");
    // Another sign-in ending (an earlier one, on another device) isn't this one ending.
    live.send({ t: "signin.session", session: { ...played.sessions[0], id: "si_elsewhere", ...expired } });
    await page.waitForTimeout(200);
    await expect(sheet).toContainText("OLD1-CODE");
    // This one runs out: the sheet says so at once, instead of showing a dead code.
    live.send({ t: "signin.session", session: { ...played.sessions[0], ...expired } });
    await expect(sheet.getByRole("status")).toHaveText(expired.words);
    await expect(sheet).not.toContainText("OLD1-CODE");
    // Its way on is Start again, here: never a terminal.
    await expect(sheet.getByRole("button", { name: "Start again", exact: true })).toBeFocused();
    await expect(sheet).not.toContainText("terminal");
    await noHorizontalOverflow(page);
    await page.screenshot({ ...shot("sign-in-code-expired.png"), animations: "disabled" });
    await sheet.getByRole("button", { name: "Start again", exact: true }).click();
    await expect(sheet).toContainText("NEW2-CODE");
    await expect(sheet.getByRole("status")).toHaveText("Open the sign-in link on any device, sign in, and enter this code: NEW2-CODE.");
    expect(played.sessions.map((s) => s.userCode)).toEqual(["OLD1-CODE", "NEW2-CODE"]);
    // Approved: it says so, and Done closes it.
    live.send({ t: "signin.session", session: { ...played.sessions[1], state: "done", endedAt: Date.now(), words: "Codex (Browser Expiry) is signed in on Test hub (Plus, me@example.com)." } });
    await expect(sheet.getByRole("status")).toHaveText("Codex (Browser Expiry) is signed in on Test hub (Plus, me@example.com).");
    await sheet.getByRole("button", { name: "Done", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    expect(played.older).toEqual([]);
  } finally {
    if (accountId) await request.delete(`${HUB}/api/accounts/codex/${accountId}`, { headers: { authorization: `Bearer ${token}` } });
  }
});

test("Claude Code's Sign in in Settings opens the sign-in sheet: a link and a box for the code, no terminal", async ({ page, request, token }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let accountId = "";
  const played = await signInPlayed(page, (_n, b) => {
    accountId = b.account;
    return { method: "paste", accountLabel: "Browser Sheet", url: "https://claude.com/cai/oauth/authorize?code=true&state=browser-test", wantsCode: true, words: "Open the sign-in link and sign in with the Claude account that has your plan. The page then shows a code: copy all of it and paste it here." };
  });
  try {
    await page.goto("/#/settings/accounts");
    const card = page.getByRole("region", { name: "Claude Code accounts", exact: true });
    await addAccount(page, "Sign in to Claude Code");
    await page.getByRole("textbox", { name: "Account name", exact: true }).fill("Browser Sheet");
    await page.getByRole("dialog").getByRole("button", { name: "Save and sign in", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: /^Sign in to Claude Code \(Browser Sheet\) on / });
    await expect(sheet.getByRole("link", { name: "Open the sign-in page", exact: true })).toHaveAttribute("href", "https://claude.com/cai/oauth/authorize?code=true&state=browser-test");
    await expect(sheet.getByRole("textbox", { name: "Code from the sign-in page", exact: true })).toBeEnabled();
    // Nothing of a terminal: no screen of Claude Code's own on any device, and no call for one.
    await expect(sheet.locator(".xterm")).toHaveCount(0);
    expect(played.older).toEqual([]);
    expect(played.sessions.map((s) => [s.provider, s.account])).toEqual([["claude", accountId]]);
    await noHorizontalOverflow(page);
    // Cancelled: the account that was added for it goes, and its sign-in with it.
    await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(card.getByRole("group", { name: "Claude Code · Browser Sheet", exact: true })).toHaveCount(0);
  } finally {
    if (accountId) await request.delete(`${HUB}/api/accounts/claude/${accountId}`, { headers: { authorization: `Bearer ${token}` } });
  }
});

test("a hub from before sign-ins from the phone: its sign-in terminal's paste field sends the code and Enter", async ({ page, context, request, token }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const live = await liveUpdates(page);
  let accountId = "";
  // That hub's state says nothing of sign-ins from the phone: Settings signs in the older way, in the agent's terminal
  // (as it still does for Antigravity CLI).
  await page.route("**/api/state", async (route) => {
    const snap = await (await route.fetch()).json();
    delete snap.signIns;
    delete snap.signInSessions;
    await route.fulfill({ json: snap });
  });
  let output = "Browser didn't open? Use the url below to sign in:\r\n\r\nhttps://claude.ai/oauth/authorize?code=true&state=browser-test\r\n\r\nPaste code here if prompted > ";
  const info = { id: "pty_signin", title: "Sign in", command: "claude auth login", purpose: "login", provider: "claude", alive: true, exitCode: null, createdAt: Date.now() };
  // The terminal is played here: Claude Code's own sign-in never runs.
  await page.route("**/api/accounts/claude/*/login", (route) => {
    accountId = new URL(route.request().url()).pathname.split("/")[4];
    return route.fulfill({ json: { kind: "terminal", provider: "claude", ptyId: "pty_signin", command: "claude auth login", hint: "Open the link, sign in, then paste the code it gives you below." } });
  });
  let reads = 0;
  await page.route("**/api/pty/pty_signin", (route) => {
    if (route.request().method() === "GET") reads++;
    return route.fulfill({ json: route.request().method() === "DELETE" ? { ok: true } : { info, scrollback: output } });
  });
  // Nor is the sign-in page opened for real.
  await context.route("https://claude.ai/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Sign in</title>" }));
  try {
    await page.goto("/#/settings/accounts");
    await live.ready();
    const card = page.getByRole("region", { name: "Claude Code accounts", exact: true });
    await addAccount(page, "Sign in to Claude Code");
    await page.getByRole("textbox", { name: "Account name", exact: true }).fill("Browser Paste");
    await page.getByRole("dialog").getByRole("button", { name: "Save and sign in", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Sign in to Claude Code · Browser Paste", exact: true });
    const field = dialog.getByRole("textbox", { name: "Paste the code here", exact: true });
    await expect(field).toBeVisible();
    // Back from the sign-in page, the code goes straight into the field.
    const popup = page.waitForEvent("popup");
    await dialog.getByRole("link", { name: "Open sign-in link", exact: true }).click();
    await (await popup).close();
    await page.bringToFront();
    await expect(field).toBeFocused();
    await field.fill(" abc-123_xyz ");
    await noHorizontalOverflow(page);
    await page.screenshot({ ...shot("sign-in-paste-field.png"), animations: "disabled" });
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => live.sent.filter((e) => e.t === "pty.input").map((e) => e.data)).toContain("abc-123_xyz\r");
    await expect(field).toHaveValue("");
    // Back from Safari with the connection still up: nothing was missed, so the terminal isn't cleared and drawn again.
    const before = reads;
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    // Past the wake check's few seconds: the socket answered it, so it's kept.
    await page.waitForTimeout(3_500);
    expect(reads).toBe(before);
    // The connection dropped meanwhile (the phone went to Safari): the terminal reads its output again, never frozen.
    output += "abc-123_xyz\r\nLogin successful.\r\n";
    await live.drop();
    await expect(dialog.locator(".xterm-rows")).toContainText("Login successful.");
    page.once("dialog", (d) => d.accept());
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    if (accountId) await request.delete(`${HUB}/api/accounts/claude/${accountId}`, { headers: { authorization: `Bearer ${token}` } });
  }
});

test("GitHub's one-time code shows large, with Copy and Press Enter", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const live = await liveUpdates(page);
  const info = { id: "pty_gh", title: "GitHub sign-in", command: "gh auth login --web", purpose: "login", provider: null, alive: true, exitCode: null, createdAt: Date.now() };
  await page.route("**/api/tools/github", (route) => route.fulfill({ json: { installed: true, version: "2.60.0", signedIn: false, account: null, error: null } }));
  // gh never runs: its terminal is played here.
  await page.route("**/api/tools/github/login", (route) => route.fulfill({ json: { kind: "terminal", ptyId: "pty_gh", command: "gh auth login --web", hint: "Copy the one-time code, press Enter here, then open the github.com/login/device link below and enter the code." } }));
  await page.route("**/api/pty/pty_gh", (route) => route.fulfill({ json: route.request().method() === "DELETE" ? { ok: true } : { info, scrollback: "\x1b[33m!\x1b[0m First copy your one-time code: \x1b[1m7A3F-9B2C\x1b[0m\r\nPress Enter to open https://github.com/login/device in your browser... " } }));
  await page.goto("/#/settings/more");
  await live.ready();
  await page.getByRole("region", { name: "GitHub", exact: true }).getByRole("button", { name: "Sign in with GitHub", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Sign in to GitHub", exact: true });
  const code = dialog.getByRole("group", { name: "One-time code", exact: true });
  await expect(code.locator(".code-big")).toHaveText("7A3F-9B2C");
  // Nothing to paste back for GitHub: the code goes the other way.
  await expect(dialog.getByRole("textbox", { name: "Paste the code here", exact: true })).toHaveCount(0);
  await noHorizontalOverflow(page);
  await page.screenshot({ ...shot("github-sign-in-code.png"), animations: "disabled" });
  await code.getByRole("button", { name: "Press Enter", exact: true }).click();
  await expect.poll(() => live.sent.filter((e) => e.t === "pty.input").map((e) => e.data)).toContain("\r");
  page.once("dialog", (d) => d.accept());
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("GitHub Sign out takes two taps and says what it affects", async ({ page, request, token }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const machine = (await (await request.get(`${HUB}/api/state`, { headers: { authorization: `Bearer ${token}` } })).json()).hub.name as string;
  let fail = true;
  let signedIn = true;
  let signOuts = 0;
  await page.route("**/api/tools/github", (route) => route.fulfill(fail ? { status: 503, json: { error: "Crosstalk is restarting." } } : { json: { installed: true, version: "2.60.0", signedIn, account: signedIn ? "octocat" : null, error: null } }));
  // Never the real gh: that's this Mac's own GitHub sign-in.
  await page.route("**/api/tools/github/logout", (route) => {
    signOuts++;
    signedIn = false;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/#/settings/more");
  const github = page.getByRole("region", { name: "GitHub", exact: true });
  // Couldn't check: it says so (not "Checking…" for ever), with Retry.
  await expect(github.getByRole("alert")).toHaveText(`Couldn't check GitHub on ${machine}: Crosstalk is restarting.`);
  fail = false;
  await github.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(github).toContainText("Signed in as octocat.");
  await github.getByRole("button", { name: "Sign GitHub out", exact: true }).click();
  const asked = github.getByRole("group", { name: `Sign GitHub out on ${machine}? Agents can't push, and gh in Terminal there is signed out too.`, exact: true });
  await expect(asked).toBeVisible();
  await github.scrollIntoViewIfNeeded();
  await noHorizontalOverflow(page);
  await page.screenshot({ ...shot("github-sign-out-asks.png"), animations: "disabled" });
  // The first tap only asks; Cancel keeps it signed in.
  await asked.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(signOuts).toBe(0);
  await expect(github).toContainText("Connected");
  await github.getByRole("button", { name: "Sign GitHub out", exact: true }).click();
  await pastDoubleTap(page);
  await asked.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(github).toContainText("Not signed in");
  expect(signOuts).toBe(1);
});

test("an agent's Sign out says how many chats use the account", async ({ page, request, token }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const headers = { authorization: `Bearer ${token}` };
  const rooms = [
    await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Count one" } })).json(),
    await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Count two" } })).json(),
  ];
  // Never the real CLI: signing Main out would sign this Mac's own Claude Code out.
  let signOuts = 0;
  await page.route("**/api/accounts/claude/*/logout", (route) => {
    signOuts++;
    return route.fulfill({ json: { provider: "claude", id: "default", label: "Main", signedIn: true, account: "Browser fixture", plan: "test", authMethod: null, error: null, checkedAt: Date.now() } });
  });
  try {
    const state = await (await request.get(`${HUB}/api/state`, { headers })).json();
    const chats = new Set(state.members.filter((m: { provider: string; config?: { account?: string } }) => m.provider === "claude" && (m.config?.account ?? "default") === "default").map((m: { roomId: string }) => m.roomId)).size;
    expect(chats).toBeGreaterThanOrEqual(2);
    await page.goto("/#/settings/accounts");
    const main = page.getByRole("region", { name: "Claude Code accounts", exact: true }).getByRole("group", { name: "Claude Code · Main", exact: true });
    // Sign out is under More on the account's own row, and asks in a sheet that says what it affects.
    await main.getByRole("button", { name: "More", exact: true }).click();
    await main.getByRole("button", { name: "Sign out", exact: true }).click();
    const asked = page.getByRole("dialog", { name: `Sign Claude Code out on ${state.hub.name}?`, exact: true });
    await expect(asked).toContainText(`${chats} chats use this account, and Claude Code in Terminal there is signed out too.`);
    await noHorizontalOverflow(page);
    await page.screenshot({ ...shot("agent-sign-out-asks.png"), animations: "disabled" });
    await asked.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(asked).toHaveCount(0);
    expect(signOuts).toBe(0);
    await main.getByRole("button", { name: "Sign out", exact: true }).click();
    await asked.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect.poll(() => signOuts).toBe(1);
  } finally {
    for (const r of rooms) await request.delete(`${HUB}/api/rooms/${r.id}`, { headers });
  }
});

test("an account that chats use can't be removed: they're named, a tap away, before anything is asked", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const studio = await (await request.post(`${HUB}/api/accounts`, { headers, data: { provider: "claude", label: "Studio" } })).json();
  const chat = async (data: Record<string, unknown>): Promise<string> => (await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", ...data } })).json()).id;
  const using = [await chat({ name: "Garden plan", account: studio.id }), await chat({ name: "Trip list", account: studio.id })];
  const helped = await chat({ name: "Budget", account: "default", helpers: { provider: "claude", account: studio.id } });
  try {
    await page.goto("/#/settings/accounts");
    const remove = page.getByRole("region", { name: "Claude Code accounts" }).getByRole("group", { name: "Claude Code · Studio" }).getByRole("button", { name: "Remove", exact: true });
    await remove.click();
    const used = page.getByRole("dialog", { name: "Studio can't be removed yet", exact: true });
    await expect(used).toContainText("These 2 chats use it. Open each one, pick another account in Chat settings, then remove Studio here.");
    await expect(used.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0);
    await expect(used.getByText("Budget")).toHaveCount(0);
    await noHorizontalOverflow(page);
    await page.waitForTimeout(400);
    await page.screenshot({ ...shot("remove-still-used.png"), animations: "disabled" });
    await used.getByRole("button", { name: "Trip list", exact: true }).click();
    await expect(page.locator(".topbar h1")).toHaveText("Trip list");

    for (const id of using) await request.delete(`${HUB}/api/rooms/${id}`, { headers });
    await page.goto("/#/settings/accounts");
    await remove.click();
    const sure = page.getByRole("dialog", { name: "Remove Studio?", exact: true });
    await expect(sure).toContainText("1 chat runs its helpers on it: pick another account for helpers in its Chat settings.");
    await page.waitForTimeout(400);
    await page.screenshot({ ...shot("remove-asks.png"), animations: "disabled" });
    await sure.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(sure).toHaveCount(0);
    await expect(remove).toHaveCount(0);
  } finally {
    for (const id of [...using, helped]) await request.delete(`${HUB}/api/rooms/${id}`, { headers });
    await request.delete(`${HUB}/api/accounts/claude/${studio.id}`, { headers });
  }
});

test("a sign-in that couldn't be checked keeps what was known, and that's said once, on its own row", async ({ page }) => {
  const error = "Couldn't check this sign-in: Claude Code gave no answer. Crosstalk tries again soon.";
  await playAccounts(page, [plan("claude", "default", "Main", { error }), plan("claude", "work", "Work")]);
  await page.goto("/#/settings/accounts");
  await expect(page.locator('[data-account="claude"]')).toContainText("Signed in");
  await expect(page.locator('[data-account="claude"]')).toContainText(error);
  await expect(page.getByText(error)).toHaveCount(1);
  await page.screenshot({ ...shot("check-unanswered.png"), animations: "disabled" });
});

test("a stray tap outside the add-by-address sheet asks before discarding", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/settings/accounts");
  // A model that isn't running right now, or is on another computer, is added by its address under Your own models.
  await page.getByRole("region", { name: "Your own models", exact: true }).getByRole("button", { name: "For Codex", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add an account for Codex", exact: true });
  const models = dialog.getByPlaceholder("Check fills this in", { exact: true });
  await models.fill("qwen3-coder");
  // A tap beside the dialog, as a thumb easily does.
  await page.mouse.click(8, 8);
  await expect(page.getByRole("alert").filter({ hasText: "Discard changes?" })).toBeVisible();
  await page.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(models).toHaveValue("qwen3-coder");
  await page.mouse.click(8, 8);
  await page.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

for (const width of [390, 320]) {
  test(`at ${width} px Accounts is one list with one Add an account, which asks what to add and opens the right sheet`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#/settings/accounts");
    const add = page.getByRole("button", { name: "Add an account", exact: true });
    // One add button on the whole page, a finger high; each account is listed once, under its heading.
    await expect(page.getByRole("button", { name: /^Add (an|another|claude|codex)/i })).toHaveText(["Add an account"]);
    expect((await add.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(page.locator(".acct-group .settings-heading")).toHaveText(["Claude Code", "Codex", "Claude Duet", "Other services", "Your own models"]);
    await expect(page.getByRole("group", { name: "Claude Code · Main", exact: true })).toHaveCount(1);
    await expect(page.getByRole("group", { name: "Codex · Main", exact: true })).toHaveCount(1);
    // Every button on a row is a finger high, and nothing is wider than the phone.
    const main = page.getByRole("group", { name: "Codex · Main", exact: true });
    for (const b of await main.getByRole("button").all()) if (await b.isVisible()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await noHorizontalOverflow(page);

    await add.click();
    const sheet = page.getByRole("dialog", { name: "Add an account", exact: true });
    await expect(sheet.locator(".choice-card-title")).toHaveText([
      "Sign in to Claude Code with your plan",
      "Sign in to Codex with your plan",
      "An API key for Claude Code",
      "An API key for Codex",
      "Another service",
      "A model running on this machine",
    ]);
    for (const c of await sheet.locator(".choice-card").all()) expect((await c.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await noHorizontalOverflow(page);
    await page.screenshot({ ...shot(`add-an-account-${width}.png`), animations: "disabled" });
    // An API key: the key form Settings always had.
    await sheet.getByRole("button", { name: /^An API key for Claude Code/ }).click();
    const key = page.getByRole("dialog", { name: "Claude Code API key", exact: true });
    await expect(key.getByText("API key", { exact: true }).first()).toBeVisible();
    await key.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(key).toHaveCount(0);
    // A model running on this machine: the check of what runs here.
    await add.click();
    await sheet.getByRole("button", { name: /^A model running on this machine/ }).click();
    await expect(page.getByRole("dialog", { name: "Add a model on this machine", exact: true })).toBeVisible();
    await noHorizontalOverflow(page);
  });
}

test("another Claude account can be added while Main is signed out, and cancelling its sign-in leaves nothing behind", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const played = await signInPlayed(page, () => ({ method: "paste", accountLabel: "Writing", wantsCode: true, words: "Use the other Claude account." }));
  await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Garden plan" } });
  for (const path of ["state", "accounts"]) {
    await page.route(`**/api/${path}`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const data = await (await route.fetch()).json();
      for (const a of data.accounts ?? data) if (a.provider === "claude" && a.id === "default") Object.assign(a, { signedIn: false, account: null });
      await route.fulfill({ json: data });
    });
  }
  await page.goto("/#/settings/accounts");
  const region = page.getByRole("region", { name: "Claude Code accounts" });
  await expect(region.getByRole("group", { name: "Claude Code · Main" }).getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  const add = page.getByRole("button", { name: "Add an account", exact: true });
  await add.click();
  // Main has a chat: signing it in again and a plan beside it are two different things.
  const what = page.getByRole("dialog", { name: "Add an account", exact: true });
  await expect(what.getByRole("button", { name: /^Sign in to Claude Code with your plan/ })).toContainText("Signs Main in again, for the chats that are on it.");
  await page.screenshot({ ...shot("add-beside-main.png"), animations: "disabled" });
  await what.getByRole("button", { name: /^Another Claude Code account/ }).click();
  const name = page.getByRole("textbox", { name: "Account name", exact: true });
  // It can be typed right away.
  await expect(name).toBeFocused();
  await page.keyboard.type("Main");
  await page.screenshot({ ...shot("add-claude-name.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Save and sign in" }).click();
  await expect(page.getByText(/Couldn't save/)).toBeVisible();
  await name.fill("Writing");
  await page.getByRole("button", { name: "Save and sign in" }).click();
  const sheet = page.getByRole("dialog", { name: /^Sign in to Claude Code \(Writing\)/ });
  const work = region.getByRole("group", { name: "Claude Code · Writing" });
  await expect(work).toHaveCount(1);
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(work).toHaveCount(0);
  await expect(add).toBeFocused();
  const saved = async () => ((await (await request.get(`${HUB}/api/accounts`, { headers })).json()) as { label: string }[]).filter((a) => a.label === "Writing").length;
  await expect.poll(saved).toBe(0);
  // The same name again. Put away with the X, the sign-in goes on: its row comes back to it.
  await add.click();
  await what.getByRole("button", { name: /^Another Claude Code account/ }).click();
  await name.fill("Writing");
  await page.keyboard.press("Enter");
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(work).toBeVisible();
  await work.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(sheet).toBeVisible();
  // One that's in the list already stays there when its sign-in is cancelled.
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(work).toBeVisible();
  expect(await saved()).toBe(1);
  expect(played.sessions.every((s) => s.provider === "claude" && s.account !== "default")).toBe(true);
  await noHorizontalOverflow(page);
});

for (const [provider, plan, agent, played] of [
  ["claude", "Claude", "Claude Code", { method: "paste", wantsCode: true, words: "Use the other Claude account." }],
  ["codex", "ChatGPT", "Codex", { userCode: "WORK123", words: "Use the other ChatGPT account." }],
] as const) test(`adding a ${plan} account from a chat's settings and cancelling: the keyboard is back on the button, and nothing was added`, async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  await signInPlayed(page, () => ({ accountLabel: "Work", ...played }));
  const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider, name: "Garden plan" } })).json();
  await page.goto(`/#/room/${room.id}`);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await chatSettingsAll(page);
  const add = page.getByRole("dialog", { name: "Chat settings", exact: true }).getByRole("button", { name: `Add ${plan} account`, exact: true });
  await add.click();
  await expect(page.getByRole("textbox", { name: "Account name", exact: true })).toBeFocused();
  await page.screenshot({ ...shot(`add-${provider}-from-chat.png`), animations: "disabled" });
  await noHorizontalOverflow(page);
  await page.keyboard.type("Work");
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: new RegExp(`^Sign in to ${agent} \\(Work\\)`) });
  await expect(sheet).toContainText(played.words);
  // The keyboard went along to the sheet, not back to the button behind it.
  await expect(sheet.locator(":focus")).toHaveCount(1);
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect.poll(async () => ((await (await request.get(`${HUB}/api/accounts`, { headers })).json()) as { label: string }[]).map((a) => a.label)).not.toContain("Work");
  // Chat settings has no list of accounts to pick from because of it.
  await expect(page.getByRole("dialog", { name: "Chat settings", exact: true }).getByRole("radiogroup", { name: "Account", exact: true })).toHaveCount(0);
});

test("Escape closes the sign-in sheet and leaves Chat settings under it open, also once that was drawn anew", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  await signInPlayed(page, () => ({ method: "paste", accountLabel: "Work", wantsCode: true, words: "Use the other Claude account." }));
  const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Garden plan" } })).json();
  await page.goto(`/#/room/${room.id}`);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await (await chatSettings(page, "Answers with")).getByRole("button", { name: "Add Claude account", exact: true }).click();
  await page.getByRole("textbox", { name: "Account name", exact: true }).fill("Work");
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: /^Sign in to Claude Code \(Work\)/ });
  await expect(sheet.getByRole("link", { name: "Open the sign-in page" })).toBeVisible();
  // Renamed on another device meanwhile: the chat's settings are drawn again, under the sign-in.
  await request.patch(`${HUB}/api/rooms/${room.id}`, { headers, data: { name: "Garden plan for spring" } });
  const settings = page.getByRole("dialog", { name: "Chat settings", exact: true });
  await expect(page.locator(".topbar h1")).toHaveText("Garden plan for spring");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
});

test("a signed-out account picked in a chat's settings is signed in right there, and the switch to it goes on", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "codex", name: "Garden plan" } })).json();
  const work = plan("codex", "work", "Work", SIGNED_OUT);
  await playAccounts(page, [plan("claude", "default", "Main"), plan("codex", "default", "Main"), work]);
  const played = await signInPlayed(page, () => ({ accountLabel: "Work", userCode: "ABCD-EFGH", words: "Waiting for you to approve in the browser…" }));
  await page.route("**/api/members/*/switch?**", (r) => r.fulfill({ json: { same: false, back: false, messages: 0, whole: 0, steps: 0, hidden: 0, tokens: 0, window: null, record: true, unfinished: null, ran: null } }));
  const live = await liveUpdates(page);
  await page.goto(`/#/room/${room.id}`);
  const card = (await chatSettings(page, "Answers with")).getByRole("radiogroup", { name: "Account", exact: true }).locator('[role="radio"][data-value="work"]');
  await expect(card.getByText("Not signed in", { exact: true })).toBeVisible();
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Switch to Codex (Work)?", exact: true });
  await expect(dialog).toContainText("Codex (Work) isn't signed in. Sign in, and the switch goes on here.");
  await noHorizontalOverflow(page);
  await page.screenshot({ ...shot("switch-signed-out.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "Sign in to Codex", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: /^Sign in to Codex \(Work\)/ });
  await expect(sheet.locator(".code-big")).toHaveText("ABCD-EFGH");
  // Approved in the browser.
  Object.assign(work, { signedIn: true, account: "work@example.com" });
  live.send({ t: "account", account: work });
  live.send({ t: "signin.session", session: { ...played.sessions[0], state: "done", endedAt: Date.now(), words: "Codex (Work) is signed in on Test hub." } });
  await sheet.getByRole("button", { name: "Done", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  // The same question, now with Switch; nothing was said here yet, so there's nothing to tell about.
  await expect(dialog.getByRole("button", { name: "Switch", exact: true })).toBeEnabled();
  await expect(dialog.getByText("What goes along")).toHaveCount(0);
  await expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  expect(played.older).toEqual([]);
});

test("a chat's header names its account once a second one is signed in", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Garden plan" } })).json();
  const member = (await (await request.get(`${HUB}/api/state`, { headers })).json()).members.find((m: { roomId: string }) => m.roomId === room.id);
  const main = plan("claude", "default", "Main");
  const work = plan("claude", "work", "Work", SIGNED_OUT);
  await playAccounts(page, [main, work, plan("codex", "default", "Main")]);
  const live = await liveUpdates(page);
  await page.goto(`/#/room/${room.id}`);
  await expect(page.locator(".chat-sub")).not.toBeEmpty();
  await expect(page.locator(".chat-sub")).not.toContainText("Main");
  live.send({ t: "account", account: { ...work, signedIn: true, account: "work@example.com" } });
  await expect(page.locator(".chat-sub")).toContainText("Main ·");
  // One you added is named also while the main one is signed out.
  live.send({ t: "member", member: { ...member, config: { ...member.config, account: "work" } } });
  await expect(page.locator(".chat-sub")).toContainText("Work ·");
  live.send({ t: "account", account: { ...main, ...SIGNED_OUT } });
  await page.waitForTimeout(200);
  await expect(page.locator(".chat-sub")).toContainText("Work ·");
});

test("add a Claude login at a usage limit, sign in, continue the same chat and pick it for a new chat", async ({ page, request, token }) => {
  const headers = { authorization: `Bearer ${token}` };
  const room = await (await request.post(`${HUB}/api/chats`, { headers, data: { provider: "claude", name: "Review the draft" } })).json();
  const current = async (roomId: string) => (await (await request.get(`${HUB}/api/state`, { headers })).json()).members.find((m: { roomId: string }) => m.roomId === roomId)?.config?.account ?? "default";
  await page.goto(`/#/room/${room.id}`);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Check the outline. MAIN_ACCOUNT_LIMIT");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Switch agent", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Switch agent", exact: true });
  // One way to add one, whichever kind it is, as in Settings → Accounts.
  await expect(picker.getByRole("button", { name: /Add/ })).toHaveCount(1);
  await picker.getByRole("button", { name: "Add an account", exact: true }).click();
  await page.getByRole("dialog", { name: "Add an account", exact: true }).getByRole("button", { name: /^Sign in to Claude Code with your plan/ }).click();
  await page.getByRole("textbox", { name: "Account name", exact: true }).fill("Work");
  await page.getByRole("button", { name: "Save and sign in" }).click();
  const sheet = page.getByRole("dialog", { name: /^Sign in to Claude Code \(Work\)/ });
  // The local fake CLI printed the link. Never open it or send a code to any outside service.
  const link = sheet.getByRole("link", { name: "Open the sign-in page" });
  await expect(link).toHaveAttribute("href", /fake-client/);
  const state = new URL((await link.getAttribute("href"))!).searchParams.get("state");
  await sheet.getByRole("textbox", { name: "Code from the sign-in page" }).fill(`fake-auth-code-123456#${state}`);
  await sheet.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(sheet).toContainText("Pick it in New chat, or tap Switch agent in a chat to go on with it there.");
  await page.screenshot({ ...shot("signed-in-next.png"), animations: "disabled" });
  await sheet.getByRole("button", { name: "Done", exact: true }).click();
  await expect(picker).toBeVisible();
  expect(await current(room.id)).toBe("default");
  const row = picker.getByRole("button", { name: /Claude Code · Work/ });
  await expect(row).toContainText("person@example.com");
  await noHorizontalOverflow(page);
  await row.click();
  await expect(page.getByRole("dialog", { name: "Switch to Claude Code (Work)?" })).toContainText("goes on in this same conversation");
  await page.getByRole("button", { name: "Switch and carry on" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(room.id));
  const account = await current(room.id);
  expect(account).not.toBe("default");
  await expect(page.locator(".msg.system").last()).toContainText("Claude Code (Work)");
  await expect(page.locator(".msg.agent").last()).toContainText("Done.");
  await expect(page.locator(".chat-sub")).toContainText("Work");
  await page.reload();
  await expect(page.locator(".chat-sub")).toContainText("Work");
  await page.goto("/#/agent/claude");
  await page.getByRole("button", { name: "New chat", exact: true }).last().click();
  const dialog = page.getByRole("dialog", { name: "New chat with Claude Code", exact: true });
  const list = dialog.getByRole("radiogroup", { name: "Account", exact: true });
  await list.locator(`[role="radio"][data-value="${account}"]`).click();
  await dialog.getByRole("button", { name: "Start chat", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  const id = new URL(page.url()).hash.split("/").pop()!;
  expect(id).not.toBe(room.id);
  expect(await current(id)).toBe(account);
  await expect(page.locator(".chat-sub")).toContainText("Work");
  await noHorizontalOverflow(page);
  // Main stays at its limit for a while: with Work still there, New chat would open on it in the tests after this one.
  for (const r of [room.id, id]) await request.delete(`${HUB}/api/rooms/${r}`, { headers });
  expect((await request.delete(`${HUB}/api/accounts/claude/${account}`, { headers })).ok()).toBe(true);
});

test("Claude usage meters follow their named plans across Settings and the agent page", async ({ page }) => {
  const accounts = ["default", "work"].map((id, i) => ({ provider: "claude", id, label: i ? "Work" : "Personal", kind: "signin", signedIn: true, account: i ? "work@example.com" : "personal@example.com", plan: i ? "Claude Pro" : "Claude Max", error: null, checkedAt: Date.now() }));
  await page.route("**/api/accounts", (route) => route.fulfill({ json: accounts }));
  await page.route("**/api/state", async (route) => {
    const snap = await (await route.fetch()).json();
    snap.accounts = accounts;
    snap.usage = accounts.map((a, i) => ({ provider: "claude", accountId: a.id, account: a.account, plan: a.plan, windows: [{ label: "Session", usedPercent: i ? 8 : 93, resetsAt: null }, { label: "Weekly", usedPercent: i ? 18 : 67, resetsAt: null }], updatedAt: Date.now() }));
    await route.fulfill({ json: snap });
  });
  await page.goto("/#/settings/accounts");
  const region = page.getByRole("region", { name: "Claude Code accounts" });
  await expect(region.getByRole("group", { name: "Claude Code · Personal" })).toContainText("93%");
  await expect(region.getByRole("group", { name: "Claude Code · Work" })).toContainText("18%");
  await noHorizontalOverflow(page);
  if (process.env.CT_SHOTS && test.info().project.name === "chromium-390") await region.screenshot({ path: `${process.env.CT_SHOTS}/claude-accounts.png`, animations: "disabled" });
  await page.goto("/#/agent/claude");
  await expect(page.locator(".agent-hero .agent-card-usage").filter({ hasText: "Work" })).toContainText("18%");
  await expect(page.locator(".agent-hero .agent-card-usage").filter({ hasText: "Personal" })).toContainText("93%");
  await noHorizontalOverflow(page);
});
