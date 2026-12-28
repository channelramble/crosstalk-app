// Claude Duet as a chat's agent (duet/turn.ts, driver.ts), through the whole hub: the person writes in a chat, a stand-in
// Duet takes it as a job the way Claude calls a connector, works in the chat's folder, and the answer is in the chat.

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Approval, Message, PermissionMode, Room } from "@crosstalk/shared";
import { App } from "../src/app";
import { startServer } from "../src/server";
import { standInDoor, standInDuet } from "./fixtures/stand-in-duet";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function until<T>(what: string, look: () => T | Promise<T>, ms = 5000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await Bun.sleep(5)) {
    const got = await look();
    if (got) return got as NonNullable<T>;
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
  }
}

async function hub(o: { holdMs?: number; nextHoldMs?: number; listenMs?: number; waitMs?: number; dbPath?: string; work?: string } = {}) {
  const work = o.work ?? realpathSync(mkdtempSync(join(tmpdir(), "ct-duet-chat-")));
  const door = standInDoor();
  const app = new App({
    dbPath: o.dbPath ?? ":memory:",
    config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: work, maxHopsDefault: 6 },
    duet: { dir: join(work, ".door"), holdMs: o.holdMs, waitMs: o.waitMs, jobs: { holdMs: o.nextHoldMs ?? 150, listenMs: o.listenMs }, door: { program: async () => door.program, lookup: async () => true } },
  });
  const server = startServer(app);
  let down = false;
  const stop = async () => {
    if (down) return;
    down = true;
    server.stop(true);
    await app.shutdown();
    door.gone();
  };
  cleanups.push(async () => {
    await stop();
    if (!o.work) rmSync(work, { recursive: true, force: true });
  });
  const phone = (await app.auth.pair((await app.auth.createPairingCode()).code, "Phone", "Web"))!;
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { authorization: `Bearer ${phone.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const said = (await r.json().catch(() => null)) as Json;
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${said?.error}`);
    return said;
  };
  await call("PUT", "/api/duet", { on: true });
  door.says("open", { url: "https://door-abcde.tail0000.ts.net" });
  await until("the entrance", () => app.duet.status().step === "open");
  const duet = standInDuet(() => ({ port: app.duet.port, key: app.duet.key() ?? "" }));
  await duet.ask("ping");

  const chat = async (mode: PermissionMode = "full", files: Record<string, string> = {}) => {
    const cwd = join(work, `project-${Math.random().toString(36).slice(2, 8)}`);
    mkdirSync(cwd);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
    const room = (await call("POST", "/api/chats", { provider: "duet", account: "claude", model: "duet", permissionMode: mode, name: "Shop", cwd })) as Room;
    return forRoom(room, cwd);
  };
  const forRoom = (room: Room, cwd: string) => {
    const member = () => app.store.listMembers(room.id)[0];
    return {
      room,
      cwd,
      member,
      say: (text: string): Promise<Message> => call("POST", `/api/rooms/${room.id}/messages`, { text }),
      messages: () => app.store.listMessages(room.id).filter((m) => m.authorKind !== "system"),
      steps: () => app.store.listActivities(room.id, app.store.listTurns(room.id).map((t) => t.id)).map((a) => ({ kind: a.kind, title: a.title, status: a.status, detail: a.detail })),
      card: () => until("a card", () => app.store.listPendingApprovals().find((a) => a.roomId === room.id)) as Promise<Approval>,
      answer: (a: Approval, decision: string, answers?: Record<string, string[]>) => call("POST", `/api/approvals/${a.id}`, { decision, answers }),
      idle: () => until("the chat to be idle", () => !app.engine.isBusy(room.id)),
    };
  };
  return { app, call, door, duet, chat, forRoom, stop, work };
}

test("a message is a job Duet takes, works on in the chat's folder, and answers in the chat", async () => {
  const { app, duet, chat } = await hub();
  const c = await chat("full", { "price.js": "exports.total = (n, price) => (n + 1) * price;\n", "AGENTS.md": "Run node test.js after a change.\n" });
  await c.say("The total is too high by one item. Fix it.");
  await until("it to wait", () => c.member().statusDetail === "Waiting for Claude Duet");
  // Nobody works yet: an update of the hub may restart it.
  expect(app.workingChats()).toEqual([]);
  expect(app.duet.status()).toMatchObject({ waiting: 1, working: 0 });

  const job = await duet.next();
  expect(job.text).toContain(`from the chat "Shop" in the owner's Crosstalk`);
  expect(job.text).toContain(c.cwd);
  expect(job.text).toContain("Run node test.js after a change.");
  expect(job.text.trimEnd().endsWith("The total is too high by one item. Fix it.")).toBe(true);
  expect(job.text).not.toContain("## The chat so far");
  expect(app.duet.status()).toMatchObject({ waiting: 0, working: 1 });
  expect(app.workingChats()).toEqual(["Shop"]);
  expect(c.member().statusDetail).toBeNull();

  const j = { job: job.id };
  expect((await duet.call("say", { ...j, text: "I'll look at price.js first." })).text).toBe("It's in the chat.");
  expect((await duet.call("read_file", { ...j, path: "price.js" })).text).toContain("(n + 1) * price");
  expect((await duet.call("list_files", { ...j, glob: "*.js" })).text).toContain("price.js");
  expect((await duet.call("search_files", { ...j, pattern: "n \\+ 1" })).text).toContain("price.js");
  await duet.call("update_plan", { ...j, steps: [{ step: "Fix the total", status: "in_progress" }] });
  expect(await duet.call("edit_file", { ...j, path: "price.js", old_text: "(n + 1)", new_text: "n" })).toMatchObject({ error: false });
  await duet.call("write_file", { ...j, path: "test.js", content: 'console.log(require("./price").total(2, 5));\n' });
  const ran = await duet.call("run_command", { ...j, command: "echo $((2 * 5)); exit 3" });
  // A command that fails isn't a failed call: what it said is what Duet needs.
  expect(ran.error).toBe(false);
  expect(ran.text).toContain("10");
  expect(ran.text).toMatch(/exit(ed)?.*3/i);
  await duet.call("update_plan", { ...j, steps: [{ step: "Fix the total", status: "completed" }] });
  const done = await duet.call("finish_job", { ...j, answer: "Fixed: the total counted one item too many." });
  expect(done.text).toBe("Delivered. Call next_job now.");
  await c.idle();

  expect(readFileSync(join(c.cwd, "price.js"), "utf8")).toBe("exports.total = (n, price) => n * price;\n");
  const [, reply] = c.messages();
  expect(reply).toMatchObject({ authorKind: "agent", status: "done", text: "I'll look at price.js first.\n\nFixed: the total counted one item too many." });
  const steps = c.steps();
  expect(steps.map((s) => s.kind)).toEqual(["tool", "tool", "tool", "plan", "file_change", "file_change", "command"]);
  expect(steps.find((s) => s.kind === "plan")!.detail).toContain("Fix the total");
  expect(steps.at(-1)).toMatchObject({ status: "error", detail: expect.stringContaining("10") });
  // It's over: a call for it says so, and what to do.
  expect(await duet.call("read_file", { ...j, path: "price.js" })).toMatchObject({ error: true, text: `The job ${job.id} is finished. Call next_job for the next one.` });
});

test("the next message comes with the chat so far, and Duet holds on for it", async () => {
  const { duet, chat, app } = await hub({ nextHoldMs: 3000 });
  const c = await chat("full");
  await c.say("My cat is called Biscuit. Remember that.");
  const first = await duet.next();
  await duet.call("finish_job", { job: first.id, answer: "Noted: Biscuit." });
  await c.idle();
  // Duet is already waiting when it's written: it gets it at once.
  const waits = duet.next();
  await until("Duet to listen", () => app.duet.status().listening);
  await c.say("What is my cat called?");
  const second = await waits;
  expect(second.text).toContain("## The chat so far");
  expect(second.text).toContain("My cat is called Biscuit");
  expect(second.text).toContain("Noted: Biscuit.");
  expect(second.text.split("## Their message")[1].trim()).toBe("What is my cat called?");
  expect((await duet.call("read_chat", { job: second.id })).text).toContain("Noted: Biscuit.");
  await duet.call("finish_job", { job: second.id, answer: "Biscuit." });
  await c.idle();
  expect(c.messages().map((m) => m.text)).toEqual(["My cat is called Biscuit. Remember that.", "Noted: Biscuit.", "What is my cat called?", "Biscuit."]);
});

test("Ask first: changes and commands wait for the person's OK, and reading does outside the chat's folder", async () => {
  const { app, duet, chat, work, call } = await hub();
  const c = await chat("ask", { "a.txt": "one\n" });
  writeFileSync(join(work, "outside.txt"), "not yours\n");
  await c.say("Change a.txt");
  const { id: job } = await duet.next();

  // Reading here needs nobody.
  expect((await duet.call("read_file", { job, path: "a.txt" })).text).toContain("one");
  expect(app.store.listPendingApprovals()).toHaveLength(0);
  // There it does: also by a way round (.., a link).
  await Bun.write(join(c.cwd, "x"), "");
  require("node:fs").symlinkSync(join(work, "outside.txt"), join(c.cwd, "link.txt"));
  for (const path of [join(work, "outside.txt"), "../outside.txt", "link.txt"]) {
    const reads = duet.call("read_file", { job, path });
    const card = await c.card();
    expect(card).toMatchObject({ kind: "tool", always: "Always allow reading outside this chat's folder" });
    await c.answer(card, "deny");
    expect(await reads).toMatchObject({ error: true, text: "The owner said no to this. Don't try it again another way: go on without it, or ask them." });
  }

  const edits = duet.call("edit_file", { job, path: "a.txt", old_text: "one", new_text: "two" });
  const card = await c.card();
  expect(card).toMatchObject({ kind: "file_change", always: "Always allow file changes in this chat's folder" });
  expect(card.detail).toContain("two");
  expect(readFileSync(join(c.cwd, "a.txt"), "utf8")).toBe("one\n");
  await c.answer(card, "approve_always");
  expect((await edits).error).toBe(false);
  expect(readFileSync(join(c.cwd, "a.txt"), "utf8")).toBe("two\n");
  // Allowed for good, but only in the chat's folder.
  expect((await duet.call("write_file", { job, path: "b.txt", content: "b" })).error).toBe(false);
  const outside = duet.call("write_file", { job, path: "../outside.txt", content: "mine" });
  const third = await c.card();
  expect(third.always).toBeNull();
  await c.answer(third, "deny");
  expect((await outside).error).toBe(true);
  expect(readFileSync(join(work, "outside.txt"), "utf8")).toBe("not yours\n");

  const runs = duet.call("run_command", { job, command: "echo hi" });
  const cmd = await c.card();
  expect(cmd).toMatchObject({ kind: "command", title: "echo hi" });
  await c.answer(cmd, "approve_always");
  expect((await runs).text).toContain("hi");
  // What was always allowed is in the chat's settings, and can be taken back there.
  const allowed = await call("GET", `/api/members/${c.member().id}/allowed`).catch(() => app.alwaysAllowed(c.member().id));
  expect(allowed.map((a: { label: string }) => a.label)).toContain("File changes");
  await duet.call("finish_job", { job, answer: "Done." });
  await c.idle();
});

test("what takes long goes on: Duet is told to keep waiting, for a command and for the person's OK", async () => {
  const { duet, chat } = await hub({ holdMs: 120 });
  const c = await chat("ask");
  await c.say("Build it");
  const { id: job } = await duet.next();
  const first = await duet.call("run_command", { job, command: "echo started; sleep 0.5; echo built" });
  const wait = /keep_waiting with id "(\w+)"/.exec(first.text)![1];
  expect(first).toMatchObject({ error: false, text: `Not done yet: still waiting for the owner's OK in Crosstalk. Call keep_waiting with id "${wait}" now.` });
  await c.answer(await c.card(), "approve");
  let said = "";
  for (let i = 0; i < 20; i++) {
    const { text } = await duet.call("keep_waiting", { job, id: wait });
    said += text;
    if (!text.startsWith("Not done yet")) break;
    expect(text).toContain("still waiting for the command");
  }
  expect(said).toContain("started");
  expect(said).toContain("built");
  // It can't be finished over something that still goes on.
  const slow = await duet.call("run_command", { job, command: "sleep 0.4" });
  const id = /keep_waiting with id "(\w+)"/.exec(slow.text)![1];
  expect(await duet.call("finish_job", { job, answer: "Built." })).toMatchObject({ error: true });
  await c.answer(await c.card(), "approve");
  await until("the command", async () => !(await duet.call("keep_waiting", { job, id })).text.startsWith("Not done yet"));
  expect(await duet.call("keep_waiting", { job, id })).toMatchObject({ error: true, text: `Nothing is waiting under ${id}: go on with the job.` });
  await duet.call("finish_job", { job, answer: "Built." });
  await c.idle();
  expect(c.messages().at(-1)!.text).toBe("Built.");
});

test("a message written while it works reaches Duet with its next answer, and is answered below it", async () => {
  const { duet, chat } = await hub();
  const c = await chat("full", { "a.txt": "a\n" });
  await c.say("Read a.txt");
  const { id: job } = await duet.next();
  await duet.call("say", { job, text: "Reading it." });
  await c.say("And say it in German");
  const read = await duet.call("read_file", { job, path: "a.txt" });
  expect(read.text).toContain("[The owner wrote meanwhile, in the same chat. It's part of this job now, and their newest word counts:]");
  expect(read.text).toContain("And say it in German");
  // One that comes in right before the answer: the job isn't over.
  await c.say("And shorter");
  const early = await duet.call("finish_job", { job, answer: "Da steht ein a drin." });
  expect(early.text).toContain("the job isn't over");
  expect(early.text).toContain("And shorter");
  expect((await duet.call("finish_job", { job, answer: "Ein a." })).text).toContain("Delivered.");
  await c.idle();
  expect(c.messages().map((m) => m.text)).toEqual(["Read a.txt", "Reading it.", "And say it in German", "Da steht ein a drin.", "And shorter", "Ein a."]);
  expect(c.messages().every((m) => m.status !== "error")).toBe(true);
});

test("messages written before Duet takes the job are all part of it, and the answer comes below them", async () => {
  const { duet, chat } = await hub();
  const c = await chat();
  await c.say("Make the button blue.");
  await until("it to wait", () => c.member().statusDetail === "Waiting for Claude Duet");
  // Nobody works on it: the chat says it waits, not that an agent is thinking.
  expect(c.member().status).toBe("queued");
  await c.say("Darker than the header, please.");
  await until("the second one to be read with it", () => c.member().readSeq === c.messages().filter((m) => m.authorKind === "human").at(-1)!.seq);

  const job = await duet.next();
  expect(job.text.trimEnd().endsWith("## Their message\nMake the button blue.\n\nDarker than the header, please.")).toBe(true);
  expect(["thinking", "working"]).toContain(c.member().status);
  // It has them already: they don't come again with its first answer.
  const listed = await duet.call("list_files", { job: job.id });
  expect(listed.text).not.toContain("Darker than");
  await duet.call("finish_job", { job: job.id, answer: "It's dark blue now." });
  await c.idle();
  expect(c.messages().filter((m) => m.text).map((m) => [m.authorKind, m.text])).toEqual([
    ["human", "Make the button blue."],
    ["human", "Darker than the header, please."],
    ["agent", "It's dark blue now."],
  ]);
});

test("Stop ends the job, what it ran and its card; Duet hears of it with its next call", async () => {
  const { duet, chat, call, app } = await hub({ holdMs: 100 });
  const c = await chat("full");
  await c.say("Run something long");
  const { id: job } = await duet.next();
  const marker = join(c.cwd, "late.txt");
  await duet.call("run_command", { job, command: `sleep 1; echo late > "${marker}"` });
  await call("POST", `/api/rooms/${c.room.id}/stop`);
  await c.idle();
  expect(c.messages().at(-1)).toMatchObject({ status: "stopped" });
  const late = await duet.call("say", { job, text: "still here" });
  expect(late).toMatchObject({ error: true, text: "The owner stopped this job. Call next_job for the next one." });
  await Bun.sleep(1100);
  expect(existsSync(marker)).toBe(false);
  // A message nobody took yet stops too, and isn't given out any more.
  await c.say("Another");
  await until("it to wait", () => app.duet.status().waiting === 1);
  await call("POST", `/api/rooms/${c.room.id}/stop`);
  await c.idle();
  expect(app.duet.status().waiting).toBe(0);
  expect((await duet.call("next_job")).text).toStartWith("No new job yet");
});

test("answers that get lost on the way: the job goes to the next who asks, a result waits to be fetched", async () => {
  const { duet, chat, app } = await hub({ nextHoldMs: 3000 });
  const c = await chat("full");
  // Duet's line breaks while it waits for a job: nobody is listening any more, and the job isn't given to nobody.
  const gone = new AbortController();
  const lost = duet.call("next_job", {}, gone.signal).catch(() => null);
  await until("Duet to listen", () => app.duet.status().listening);
  gone.abort();
  await lost;
  await until("it to be heard", () => !app.duet.status().listening);
  await c.say("Hello");
  const { id: job } = await duet.next();
  expect(job).not.toBe("");

  const cut = new AbortController();
  const ran = duet.call("run_command", { job, command: "sleep 0.3; echo finished" }, cut.signal).catch(() => null);
  await Bun.sleep(100);
  cut.abort();
  await ran;
  await Bun.sleep(400);
  const next = await duet.call("say", { job, text: "Hm." });
  const id = /An earlier call's answer didn't reach you: call keep_waiting with id "(\w+)"/.exec(next.text)![1];
  expect((await duet.call("keep_waiting", { job, id })).text).toContain("finished");
  await duet.call("finish_job", { job, answer: "Hi." });
  await c.idle();
});

test("a question in the chat, and pictures Duet can look at", async () => {
  const { duet, chat } = await hub();
  const c = await chat("ask");
  // 1×1, the smallest PNG there is.
  writeFileSync(join(c.cwd, "dot.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  await c.say("Name the shop");
  const { id: job } = await duet.next();
  const asks = duet.call("ask_owner", { job, question: "Playful or serious?", options: ["Playful", "Serious"] });
  const card = await c.card();
  expect(card).toMatchObject({ kind: "question", questions: [{ question: "Playful or serious?", options: [{ label: "Playful" }, { label: "Serious" }] }] });
  await c.answer(card, "approve", { [card.questions![0].id]: ["Playful"] });
  expect((await asks).text).toBe("The owner answered: Playful");
  const seen = await duet.call("read_file", { job, path: "dot.png" });
  expect(seen.images).toHaveLength(1);
  expect(seen.images[0].mimeType).toBe("image/png");
  await duet.call("finish_job", { job, answer: "Pling & Co." });
  await c.idle();
});

test("jobs are taken one after the other, in the order they came; when none come, Duet is told to stop", async () => {
  const { duet, chat, app } = await hub({ nextHoldMs: 50, listenMs: 120 });
  const a = await chat("full");
  const b = await chat("full");
  await a.say("First");
  await until("one", () => app.duet.status().waiting === 1);
  await b.say("Second");
  await until("two", () => app.duet.status().waiting === 2);
  const one = await duet.next();
  expect(one.text).toContain("First");
  expect(one.text.trimEnd().endsWith("(1 more job is waiting after this one.)")).toBe(true);
  expect((await duet.call("finish_job", { job: one.id, answer: "1" })).text).toBe("Delivered. One more job is waiting. Call next_job now.");
  const two = await duet.next();
  await duet.call("finish_job", { job: two.id, answer: "2" });
  let last = "";
  for (let i = 0; i < 10 && !last.startsWith("No more jobs"); i++) last = (await duet.call("next_job")).text;
  expect(last).toBe("No more jobs for now. Stop here, and don't call next_job again until the owner asks you to.");
});

test("two chats at once: asked twice, Duet has both jobs, and each works in its own chat and folder", async () => {
  const { app, duet, chat } = await hub();
  const a = await chat("full");
  const b = await chat("full");
  await a.say("First");
  await until("one", () => app.duet.status().waiting === 1);
  const one = await duet.next();
  await b.say("Second");
  await until("it to wait", () => b.member().statusDetail === "Waiting for Claude Duet");
  const two = await duet.next();
  expect(two.text).toContain("Second");
  expect(app.duet.status()).toMatchObject({ waiting: 0, working: 2 });
  await Promise.all([duet.call("write_file", { job: one.id, path: "note.txt", content: "one" }), duet.call("write_file", { job: two.id, path: "note.txt", content: "two" })]);
  await duet.call("finish_job", { job: two.id, answer: "Second is done." });
  await b.idle();
  // The first goes on as if nothing had been.
  expect(app.duet.status()).toMatchObject({ working: 1 });
  expect((await duet.call("read_file", { job: one.id, path: "note.txt" })).text).toContain("one");
  await duet.call("finish_job", { job: one.id, answer: "First is done." });
  await a.idle();
  expect([a, b].map((c) => [c.messages().at(-1)!.text, readFileSync(join(c.cwd, "note.txt"), "utf8")])).toEqual([["First is done.", "one"], ["Second is done.", "two"]]);
});

test("nobody came: the message says how to wake Duet, and Try again offers it once more", async () => {
  const { duet, chat, call, app } = await hub({ waitMs: 80 });
  const c = await chat("full");
  await c.say("Anyone there?");
  await c.idle();
  expect(c.messages().at(-1)).toMatchObject({ status: "error" });
  expect(c.messages().at(-1)!.text).toContain("Claude Duet didn't take this up. Open Duet, tell it “Do my Crosstalk jobs”, then tap Try again.");
  await call("POST", `/api/rooms/${c.room.id}/retry`, {});
  await until("it to wait again", () => app.duet.status().waiting === 1);
  const job = await duet.next();
  expect(job.text).toContain("Anyone there?");
  await duet.call("finish_job", { job: job.id, answer: "Yes." });
  await c.idle();
  expect(c.messages().at(-1)!.text).toBe("Yes.");
});

test("a restart of the hub: what waited, and what Duet was at, is offered again", async () => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "ct-duet-restart-")));
  cleanups.push(() => rmSync(work, { recursive: true, force: true }));
  const dbPath = join(work, "hub.db");
  const one = await hub({ dbPath, work });
  const c = await one.chat("full", { "a.txt": "a\n" });
  await c.say("Read a.txt and tell me");
  const before = await one.duet.next();
  await one.duet.call("say", { job: before.id, text: "On it." });
  await one.duet.call("read_file", { job: before.id, path: "a.txt" });
  await one.stop();

  const two = await hub({ dbPath, work });
  two.app.engine.resumeAfterRestart();
  await until("it to be offered again", () => two.app.duet.status().waiting === 1);
  // Duet goes on with the job it had: it's told to take it again.
  expect((await two.duet.call("read_file", { job: before.id, path: "a.txt" })).text).toBe(`There's no job ${before.id}. Call next_job for the next one.`);
  const again = await two.duet.next();
  expect(again.text).toContain("Read a.txt and tell me");
  expect(again.text).toContain("Crosstalk restarted while you were working on this.");
  await two.duet.call("finish_job", { job: again.id, answer: "It says a." });
  const c2 = two.forRoom(c.room, c.cwd);
  await c2.idle();
  expect(c2.messages().at(-1)!.text).toBe("It says a.");
});
