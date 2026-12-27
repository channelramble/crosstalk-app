// "Hide from other models" (hub/src/hide.ts) after the tap: what a hidden message leads to is hidden with it, however it
// comes into the chat, and an edit keeps it so. What a model that takes over is told is in switch-hidden.test.ts.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import type { BackgroundTask, Room } from "@crosstalk/shared";
import type { DriverContext, TurnResult } from "../src/agents/driver";
import { chatNameFor } from "../src/chatName";
import { duplicateChat, exportChat, receiveDuplicate } from "../src/duplicate";
import type { EngineDeps } from "../src/engine/engine";
import { hideMessage } from "../src/hide";
import { recordPath } from "../src/takeoverRecord";
import { closeHubs, setup as hub } from "./switch-fixture";

afterEach(closeHubs);

/** The stand-in agents, able to go back to an earlier message as the real ones are. */
function setup() {
  const h = hub();
  const deps = (h.engine as unknown as { deps: EngineDeps }).deps;
  const make = deps.createDriver;
  deps.createDriver = (ctx: DriverContext) => ({ ...make(ctx), rewind: async (id: string) => [id] });
  return h;
}
type Hub = ReturnType<typeof setup>;

const show = (h: Hub, id: string) => hideMessage(h.app, id, { hidden: false });
const pair = (h: Hub) => {
  const room = h.app.chats.createGroup({ answers: "lead", members: [{ provider: "codex" }, { provider: "claude" }] });
  const [codex, claude] = h.store.listMembers(room.id);
  const ask = async (text: string) => {
    const m = h.engine.postHumanMessage(room.id, text, "Phone");
    await h.engine.whenIdle();
    return m;
  };
  return { id: room.id, codex, claude, ask };
};
/** What the chat shows any other model: the messages that aren't hidden. */
const open = (h: Hub, room = h.room.id) => h.store.listMessages(room, { limit: 100 }).filter((m) => !m.hiddenAt).map((m) => m.text);
const last = (h: Hub) => h.calls.at(-1)!;
const told = (h: Hub) => `${last(h).input.systemNote ?? ""}\n${last(h).input.prompt}`;
const record = (memberId: string) => (existsSync(recordPath(memberId)) ? readFileSync(recordPath(memberId), "utf8") : "");
/** A moment for a reply to get going. */
const underWay = () => Bun.sleep(5);

const job = (description: string, more: Partial<BackgroundTask> = {}): BackgroundTask => ({ id: description, kind: "local_bash", description, agentType: null, workflow: null, background: true, status: "running", startedAt: Date.now(), endedAt: null, tokens: null, toolUses: null, lastTool: null, summary: null, error: null, ...more });
/** Asks for something the agent starts in the background; `over` ends that and lets the agent take it up by itself. */
async function inBackground(h: Hub, text: string) {
  let task = job(text);
  h.replies.push((sink) => {
    sink.taken?.();
    task = job(text);
    last(h).ctx.onTasks!([task]);
    return { ok: true, text: "It runs in the background." };
  });
  const q = await h.ask(text);
  const { ctx } = last(h);
  await Bun.sleep(2);
  const ends = () => ctx.onTasks!([{ ...task, status: "completed", endedAt: Date.now() }]);
  const over = async (result: TurnResult) => {
    ends();
    expect(ctx.onOwnTurn!(async (sink) => (sink.taken?.(), result), "Codex picked up where its helpers left off.", "report")).toBe(true);
    await h.engine.whenIdle();
  };
  return { q, ctx, ends, over };
}

test("what an agent posts while it works on a hidden message, and what it does after, reaches no other agent", async () => {
  const h = setup();
  const g = pair(h);
  const go = Promise.withResolvers<void>();
  h.replies.push(async (sink) => {
    sink.taken?.();
    await go.promise;
    h.engine.agentPost(g.codex.id, "PRIVATE file is half done");
    await Bun.sleep(3);
    sink.activity({ kind: "command", title: "cat PRIVATE.csv", detail: "PRIVATE rows", status: "done" });
    return { ok: true, text: "PRIVATE totals are done" };
  });
  const q = h.engine.postHumanMessage(g.id, "@codex add up the PRIVATE salaries", "Phone");
  await underWay();
  h.hide(q.id);
  go.resolve();
  await h.engine.whenIdle();
  await g.ask("@claude Next task");
  expect(last(h).ctx.member.id).toBe(g.claude.id);
  expect(told(h)).not.toContain("PRIVATE");
  // Nor the agent that takes that one's place.
  await h.app.switches.switch(g.codex.id, { provider: "claude", model: "opus" });
  await g.ask(`@${h.store.getMember(g.codex.id)!.handle} Next task`);
  expect(told(h)).not.toContain("PRIVATE");
  expect(record(g.codex.id)).not.toContain("PRIVATE");
  show(h, q.id);
  expect(open(h, g.id).filter((t) => t.includes("PRIVATE"))).toHaveLength(3);
});

for (const when of ["before", "after"] as const)
  test(`an answer to what a hidden reply asked without waiting is hidden too, answered ${when === "before" ? "after" : "before"} the tap`, async () => {
    const h = setup();
    h.replies.push((sink) => {
      sink.askLater?.("PRIVATE merger: which bank?", [{ id: "bank", header: "", question: "PRIVATE merger: which bank?", options: [], multiSelect: false, allowOther: true }]);
      return { ok: true, text: "PRIVATE plan so far" };
    });
    h.replies.push(() => ({ ok: true, text: "PRIVATE plan with that bank" }));
    const q = await h.ask("Plan the PRIVATE merger");
    if (when === "before") h.hide(q.id);
    h.engine.decideApproval(h.store.listPendingApprovals()[0].id, "approve", "Phone", { bank: ["First National"] });
    await h.engine.whenIdle();
    await h.ask("Fix the footer");
    if (when === "after") h.hide(q.id);
    expect(open(h)).toEqual(["Fix the footer", "Done."]);
    await h.change();
    await h.ask("Next");
    expect(told(h)).not.toContain("PRIVATE");
    expect(record(h.id)).not.toContain("PRIVATE");
    show(h, q.id);
    expect(h.store.hiddenMessages(h.room.id)).toEqual([]);
  });

test("a reply an agent starts by itself is hidden when the work it reports on was started for something hidden, whatever was said since", async () => {
  const h = setup();
  const salaries = await inBackground(h, "Add up the PRIVATE salaries");
  h.hide(salaries.q.id);
  await h.ask("Fix the footer");
  await salaries.over({ ok: true, text: "PRIVATE total: 1.2 million" });
  expect(open(h)).toEqual(["Fix the footer", "Done.", "Codex picked up where its helpers left off."]);
  show(h, salaries.q.id);
  expect(open(h)).toContain("PRIVATE total: 1.2 million");
  // Hidden once it's there, the same goes with it.
  h.hide(salaries.q.id);
  expect(open(h)).not.toContain("PRIVATE total: 1.2 million");
  await h.change();
  await h.ask("Next");
  expect(told(h)).not.toContain("PRIVATE");
});

test("a report on work anyone may know of isn't hidden because the reply before it is", async () => {
  const h = setup();
  const tests = await inBackground(h, "Run the long tests");
  const q = await h.ask("Is my PRIVATE salary fair?");
  h.hide(q.id);
  await tests.over({ ok: true, text: "3 tests fail in login.ts" });
  // Nor when that is hidden with the report there already.
  show(h, q.id);
  h.hide(q.id);
  expect(open(h)).toContain("3 tests fail in login.ts");
  await h.change();
  await h.ask("Fix what failed");
  expect(told(h)).toContain("3 tests fail in login.ts");
  expect(told(h)).not.toContain("PRIVATE");
});

test("a reply an agent starts by itself with nothing to say what for is hidden while something of its is", async () => {
  const h = setup();
  const q = await h.ask("Check the PRIVATE account every hour");
  h.hide(q.id);
  await h.ask("Fix the footer");
  last(h).ctx.onOwnTurn!(async () => ({ ok: true, text: "PRIVATE account: nothing new" }), "Claude Code carried on by itself.", null);
  await h.engine.whenIdle();
  expect(open(h)).not.toContain("PRIVATE account: nothing new");
  show(h, q.id);
  expect(open(h)).toContain("PRIVATE account: nothing new");
});

for (const [why, result] of [
  ["a usage limit", { ok: false, error: "limit", limit: { kind: "usage", resetsAt: Date.now() + 3600_000, label: "5-hour", source: "test" } }],
  ["a failure", { ok: false, error: "the network went away" }],
] as [string, TurnResult][])
  test(`a hidden follow-up that goes on after ${why} stays hidden`, async () => {
    const h = setup();
    const { q, over } = await inBackground(h, "Add up the PRIVATE salaries");
    h.hide(q.id);
    await over(result);
    h.replies.push(() => ({ ok: true, text: "PRIVATE total: 1.2 million" }));
    h.engine.retry(h.room.id);
    await h.engine.whenIdle();
    expect(open(h).join("\n")).not.toContain("PRIVATE");
    show(h, q.id);
    expect(open(h)).toContain("PRIVATE total: 1.2 million");
  });

for (const undone of [false, true])
  test(`a report on hidden work that new settings hold up is hidden when the agent takes it up again${undone ? ", the change undone by then" : ""}`, async () => {
    const h = setup();
    let owed: "report" | null = null;
    const deps = (h.engine as unknown as { deps: EngineDeps }).deps;
    const make = deps.createDriver;
    deps.createDriver = (ctx: DriverContext) => ({ ...make(ctx), owedTurn: () => owed });
    h.app.updateMember(h.id, { permissionMode: "full" });
    const { q, ctx, ends } = await inBackground(h, "Add up the PRIVATE salaries");
    h.hide(q.id);
    h.app.updateMember(h.id, { permissionMode: "ask" });
    await underWay();
    owed = "report";
    ends();
    expect(ctx.onOwnTurn!(async () => ({ ok: true, text: "Done." }), "Codex picked up where its helpers left off.", "report")).toBe("stop");
    if (undone) h.app.updateMember(h.id, { permissionMode: "full" });
    h.replies.push(() => ({ ok: true, text: "PRIVATE total: 1.2 million" }));
    owed = null;
    ends();
    await underWay();
    await h.engine.whenIdle();
    expect(open(h).join("\n")).not.toContain("PRIVATE");
    show(h, q.id);
    expect(open(h)).toContain("PRIVATE total: 1.2 million");
  });

test("the reply that's given a report on hidden work is hidden too, whatever it answers", async () => {
  const h = setup();
  const q = await h.ask("Add up the PRIVATE salaries");
  const [turn] = h.store.listTurns(h.room.id);
  h.hide(q.id);
  h.engine.carry(h.id, "(While you weren't working: a helper you started is over.)\n\nPRIVATE total: 1.2 million", { of: [turn.id] });
  h.replies.push(() => ({ ok: true, text: "The footer is fixed. PRIVATE total: 1.2 million" }));
  await h.ask("Fix the footer");
  expect(told(h)).toContain("PRIVATE total");
  expect(open(h)).toEqual(["Fix the footer"]);
});

test("Crosstalk's line about what a hidden reply had running is for that agent alone", async () => {
  const h = setup();
  const g = pair(h);
  const q = await g.ask("@codex Add up the PRIVATE salaries");
  const { ctx } = last(h);
  h.hide(q.id);
  ctx.onWorkLost!([job("python PRIVATE.py")], 0);
  await g.ask("@claude Next task");
  expect(told(h)).not.toContain("PRIVATE");
  h.app.setHubSettings({ agentsAcrossChats: true });
  const { xchat } = h.app;
  expect(JSON.stringify([xchat.read(xchat.selfCaller(), g.id), xchat.listChats(xchat.selfCaller())])).not.toContain("PRIVATE");
  await g.ask("@codex Next task");
  expect(told(h)).toContain('It was running the command "python PRIVATE.py" in the background.');
});

test("Crosstalk's line about a hidden reply's work isn't told to an agent that has taken over by then", async () => {
  const h = setup();
  const g = pair(h);
  for (const [room, member, ask] of [[h.room.id, h.id, h.ask], [g.id, g.codex.id, g.ask]] as const) {
    const q = await ask("Add up the PRIVATE salaries");
    h.hide(q.id);
    const [turn] = h.store.listTurns(room);
    await h.app.switches.switch(member, { provider: "claude" });
    h.engine.systemMessage(room, "The command python PRIVATE.py ended with Codex's process.", turn.id);
    await ask("Next");
    expect(told(h)).not.toContain("PRIVATE");
  }
});

test("a reply hidden by itself takes along what quotes it: the line about its work, and your answer to what it asked", async () => {
  const h = setup();
  h.replies.push((sink) => {
    sink.taken?.();
    sink.askLater!("A question", [{ id: "q1", question: "Use the PRIVATE rates?", header: "", options: [{ label: "Yes", description: "" }], multiSelect: false, allowOther: false }]);
    return { ok: true, text: "PRIVATE plan" };
  });
  await h.ask("Plan the payroll");
  last(h).ctx.onWorkLost!([job("python PRIVATE.py")], 0);
  h.engine.decideApproval(h.store.listPendingApprovals()[0].id, "approve", "Phone", { q1: ["Yes"] });
  await h.engine.whenIdle();
  const plan = h.store.listMessages(h.room.id).find((m) => m.text === "PRIVATE plan")!;
  h.hide(plan.id);
  expect(open(h)).toEqual(["Plan the payroll", "Done."]);
  show(h, plan.id);
  expect(open(h)).toHaveLength(5);

  // Hidden with its message, and by itself after that: showing the message leaves the reply hidden, with what quotes it.
  const prompt = h.store.listMessages(h.room.id)[0];
  h.hide(prompt.id);
  show(h, plan.id);
  expect(open(h)).toEqual(["PRIVATE plan"]);
  h.hide(plan.id);
  show(h, prompt.id);
  expect(open(h)).toEqual(["Plan the payroll", "Done."]);
  show(h, plan.id);
  expect(open(h)).toHaveLength(5);
});

test("what a hidden reply had running isn't named in a later reply that a renewed sign-in interrupts", async () => {
  const h = setup();
  (h.engine as unknown as { deps: EngineDeps }).deps.signIn = { covers: () => true, names: () => ({ agent: "Codex", machine: "Mac mini" }), isNeeded: () => false, check: async () => true, needed: () => "", stillFailing: () => "", worked: () => {} };
  const { q, ctx } = await inBackground(h, "python PRIVATE.py");
  const [{ startedAt }] = h.store.listTurns(h.room.id);
  h.hide(q.id);
  h.replies.push((sink) => {
    sink.taken?.();
    ctx.onTasks!([job("python PRIVATE.py", { startedAt: startedAt! }), job("npm test")]);
    return { ok: false, error: "401", auth: { kind: "stale", said: "401" } };
  });
  await h.ask("Fix the footer");
  const steps = JSON.stringify(h.store.listActivities(h.room.id, h.store.listTurns(h.room.id).map((t) => t.id)));
  expect(steps).toContain("npm test");
  expect(steps + open(h)).not.toContain("PRIVATE");
  expect(h.store.hiddenMessages(h.room.id).at(-1)!.text).toContain("python PRIVATE.py");
});

test("a line about lost work that is there already goes with its reply; other work's line stays", async () => {
  const h = setup();
  const q = await h.ask("Add up the PRIVATE salaries");
  const hidden = job("python PRIVATE.py");
  await Bun.sleep(2);
  await h.ask("Run the tests");
  last(h).ctx.onWorkLost!([hidden, job("bun test")], 1);
  h.hide(q.id);
  const lines = open(h).filter((t) => t.includes("process ended"));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('the command "bun test"');
});

test("what a hidden reply's helper asks for stays with that reply while another one runs", async () => {
  const h = setup();
  const q = await h.ask("Add up the PRIVATE salaries with a helper");
  const [turn] = h.store.listTurns(h.room.id);
  h.hide(q.id);
  const ended = Promise.withResolvers<TurnResult>();
  h.replies.push((sink) => (sink.taken?.(), ended.promise));
  h.say("Fix the footer");
  await underWay();
  const asked = h.engine.helperApproval(h.id, turn.id, { kind: "command", title: "Helper on Codex: python PRIVATE.py", detail: "" }, new AbortController().signal);
  const [card] = h.store.listPendingApprovals();
  expect(card.turnId).toBe(turn.id);
  h.engine.decideApproval(card.id, "deny", "Phone");
  expect(await asked).toBe("deny");
  ended.resolve({ ok: true, text: "Fixed." });
  await h.engine.whenIdle();
  await h.change();
  await h.ask("Next");
  expect(told(h)).toContain("Fixed.");
  expect(told(h)).not.toContain("PRIVATE");
});

test("editing a hidden message keeps the new version hidden, and its answer", async () => {
  const h = setup();
  const q = await h.ask("Add up the PRIVATE salaries");
  h.hide(q.id);
  h.replies.push(() => ({ ok: true, text: "PRIVATE total without yours" }));
  const { sent } = await h.engine.reviseMessage(q.id, "Add up the PRIVATE salaries without mine", "Phone");
  await h.engine.whenIdle();
  expect(sent).toMatchObject({ hiddenFor: [h.id] });
  expect(open(h)).toEqual([]);
  show(h, sent!.id);
  expect(open(h)).toEqual(["Add up the PRIVATE salaries without mine", "PRIVATE total without yours"]);
});

test("in a group chat an edited hidden message is for whom it's said to now, read or not", async () => {
  const h = setup();
  const g = pair(h);
  const q = await g.ask("@codex draft the PRIVATE letter");
  h.hide(q.id);
  // The rewind point the real agents note for each message they were given.
  h.store.setMemberSession(g.codex.id, { ...h.store.getMemberSession(g.codex.id), msgRefs: { [q.id]: "turn-1" } });
  const ended = Promise.withResolvers<TurnResult>();
  h.replies.push((sink) => (sink.taken?.(), ended.promise));
  const { sent } = await h.engine.reviseMessage(q.id, "@codex draft the PRIVATE letter to the bank", "Phone");
  expect(sent).toMatchObject({ hiddenFor: [g.codex.id] });
  await underWay();
  const next = h.engine.postHumanMessage(g.id, "@codex check the PRIVATE letter", "Phone");
  h.hide(next.id);
  await h.engine.reviseMessage(next.id, "@claude check the PRIVATE letter", "Phone");
  ended.resolve({ ok: true, text: "PRIVATE draft" });
  await h.engine.whenIdle();
  expect(last(h).ctx.member.id).toBe(g.claude.id);
  expect(told(h)).toContain("check the PRIVATE letter");
  expect(told(h)).not.toContain("to the bank");
  expect(open(h, g.id)).toEqual([]);
});

test("Try again on a hidden message goes to the agent it was said to, whoever leads by then", async () => {
  const h = setup();
  const g = pair(h);
  h.replies.push(() => ({ ok: false, error: "couldn't start" }));
  const q = await g.ask("Draft the PRIVATE letter");
  h.hide(q.id);
  h.app.updateRoom(g.id, { leadMemberId: g.claude.id });
  h.engine.retry(g.id);
  await h.engine.whenIdle();
  expect(h.calls).toHaveLength(2);
  expect(last(h).ctx.member.id).toBe(g.codex.id);
  expect(told(h)).toContain("Draft the PRIVATE letter");
});

for (const group of [false, true])
  test(`Try again never wakes an agent that took over for a message that's hidden from it${group ? ", in a group chat" : ""}`, async () => {
    const h = setup();
    const { id, codex, ask } = group ? pair(h) : { id: h.room.id, codex: { id: h.id }, ask: h.ask };
    const fails = () => ({ ok: false, error: "couldn't start" });
    h.replies.push(fails);
    h.hide((await ask("Draft the PRIVATE letter")).id);
    await h.app.switches.switch(codex.id, { provider: "claude" });
    expect(() => h.engine.retry(id)).toThrow("There's nothing to try again.");
    // What wasn't hidden, and nobody answered, it does take up.
    h.replies.push(fails, fails);
    await ask("Fix the footer");
    h.hide((await ask("Draft the PRIVATE letter")).id);
    await h.app.switches.switch(codex.id, { provider: "codex" });
    h.engine.retry(id);
    await h.engine.whenIdle();
    expect(h.calls).toHaveLength(4);
    expect(told(h)).toContain("Fix the footer");
    expect(told(h)).not.toContain("PRIVATE");
  });

/** What other agents hear this chat is called, and a copy's name and folder. */
async function called(h: Hub) {
  const copy = await duplicateChat(h.app, h.room.id, { provider: "claude", account: "default", model: null, effort: null, helperModel: null, folder: "new" });
  return [chatNameFor(h.store, h.store.getRoom(h.room.id)!), copy.name, basename(copy.cwd)];
}

test("a chat named after a message goes on with it: hidden words never stay in the name, or in a copy's", async () => {
  const h = setup();
  const name = () => h.store.getRoom(h.room.id)!.name;
  h.app.updateRoom(h.room.id, { name: "Wrte a PRIVATE letter" });
  const first = await h.ask("Wrte a PRIVATE letter");
  // Edited, then hidden.
  let { sent } = await h.app.reviseMessage(first.id, "Write a PRIVATE letter\nto the bank", "Phone");
  await h.engine.whenIdle();
  expect(name()).toBe("Write a PRIVATE letter to the bank");
  h.hide(sent!.id);
  expect(await called(h)).toEqual(["a chat", "a chat (copy)", "a-chat-copy"]);
  // Hidden, then edited.
  ({ sent } = await h.app.reviseMessage(sent!.id, "Write the PRIVATE letter", "Phone"));
  await h.engine.whenIdle();
  expect(name()).toBe("Write the PRIVATE letter");
  expect(await called(h)).toEqual(["a chat", "a chat (copy)", "a-chat-copy-2"]);
  // Hidden, then taken back: the next message names the chat.
  await h.app.reviseMessage(sent!.id, null, "Phone");
  expect(name()).toBe("New chat");
});

for (const read of [false, true])
  test(`who answers an edited message doesn't hear the old words in the chat's name${read ? ", nor once they were read" : ""}`, async () => {
    const h = setup();
    const g = pair(h);
    h.app.updateRoom(g.id, { name: "@codex PRIVATE bank matters" });
    if (!read) h.replies.push(() => ({ ok: false, error: "couldn't start" }));
    const q = await g.ask("@codex PRIVATE bank matters");
    if (read) h.store.setMemberSession(g.codex.id, { msgRefs: { [q.id]: "turn-1" } });
    h.hide(q.id);
    await h.app.reviseMessage(q.id, "@claude Fix the footer", "Phone");
    await h.engine.whenIdle();
    expect(last(h).ctx.member.id).toBe(g.claude.id);
    expect(told(h)).toContain('group chat called "a chat"');
    expect(told(h)).not.toContain("PRIVATE");
  });

test("a chat an agent's own app named loses that name with the hidden message it began with", async () => {
  const h = setup();
  h.store.setChatAgent(h.room.id, "codex", "thread-1", "codex-app");
  h.app.updateRoom(h.room.id, { name: "PRIVATE bank matters" });
  const first = await h.ask("Write a letter to the bank");
  h.hide(first.id);
  await h.app.reviseMessage(first.id, null, "Phone");
  expect(h.store.getRoom(h.room.id)!.name).toBe("New chat");
});

test("only the message a chat is named after changes its name, never one you gave it", async () => {
  const h = setup();
  const name = () => h.store.getRoom(h.room.id)!.name;
  h.app.updateRoom(h.room.id, { name: "Hi" });
  const first = await h.ask("Hi");
  const again = await h.ask("Hi");
  await h.app.reviseMessage(again.id, "Hi again", "Phone");
  expect(name()).toBe("Hi");
  h.app.updateRoom(h.room.id, { name: "Letters" });
  let { sent } = await h.app.reviseMessage(first.id, "Letter to the bank", "Phone");
  expect(name()).toBe("Letters");
  await h.engine.whenIdle();
  // One you cut shorter is yours too, until it quotes what you hid.
  h.app.updateRoom(h.room.id, { name: "Letter" });
  ({ sent } = await h.app.reviseMessage(sent!.id, "Letters to both banks", "Phone"));
  expect(name()).toBe("Letter");
  await h.engine.whenIdle();
  h.hide(sent!.id);
  await h.app.reviseMessage(sent!.id, "Write to them", "Phone");
  expect(name()).toBe("Write to them");
  await h.engine.whenIdle();
});

test("in Build & review the back and forth stops at a hidden reply, saying why, and goes on once it's shown", async () => {
  const h = setup();
  const g = pair(h);
  h.app.updateRoom(g.id, { mode: "review" });
  const built = Promise.withResolvers<TurnResult>();
  h.replies.push((sink) => (sink.taken?.(), built.promise));
  const q = h.engine.postHumanMessage(g.id, "Build the PRIVATE importer", "Phone");
  await underWay();
  h.hide(q.id);
  built.resolve({ ok: true, text: "PRIVATE importer is built" });
  await h.engine.whenIdle();
  expect(h.calls).toHaveLength(1);
  const line = h.store.listMessages(g.id).at(-1)!;
  expect(line.text).toBe("Stopped here: @codex's reply is hidden from other models, so @claude can't see it. To go on, show it and reply.");
  // Asked something else, the other agent hears nothing of it.
  h.replies.push(() => ({ ok: true, text: "Fine." }));
  await g.ask("@claude How are you?");
  expect(told(h)).not.toMatch(/PRIVATE|Stopped here/);
  show(h, q.id);
  h.replies.push(() => ({ ok: true, text: "Nothing to add." }), () => ({ ok: true, text: "APPROVED: good" }));
  await g.ask("Go on");
  expect(last(h).ctx.member.id).toBe(g.claude.id);
  expect(told(h)).toContain("PRIVATE importer is built");
  expect(h.store.listMessages(g.id).at(-1)!.text).toStartWith("✅ @claude approved @codex's work");
});

const KEEPS = "The user keeps this from other models: ";
const OPEN = "The user no longer keeps this from other models: ";

test("the agent that has a hidden message is told which words are private, once; its newest answer counts too", async () => {
  const h = setup();
  await h.ask("First thing");
  const q = await h.ask("The test site's password is\nhunter2");
  h.replies.push(() => ({ ok: true, text: `Rates: ${"4.1%, ".repeat(60)}` }));
  await h.ask("Compare the rates");
  h.hide(q.id);
  h.hide(h.store.listMessages(h.room.id).at(-1)!.id);
  await h.ask("Next");
  expect(told(h)).toContain(`${KEEPS}their message "The test site's password is hunter2" and the answer to it; your answer "Rates: 4.1%, 4.1%,`);
  expect(told(h).length).toBeLessThan(700);
  await h.ask("And then");
  expect(last(h).input.prompt).toBe("And then");
});

test("hidden and shown before the agent's next prompt says nothing; shown after it was told says so, once", async () => {
  const h = setup();
  const q = await h.ask("The PRIVATE number is 7");
  h.hide(q.id);
  show(h, q.id);
  await h.ask("Next");
  expect(last(h).input.prompt).toBe("Next");
  h.hide(q.id);
  await h.ask("Go on");
  expect(told(h)).toContain(KEEPS);
  show(h, q.id);
  h.hide(q.id);
  await h.ask("Go on");
  expect(last(h).input.prompt).toBe("Go on");
  show(h, q.id);
  await h.ask("Go on");
  expect(told(h)).toContain(`${OPEN}their message "The PRIVATE number is 7" and the answer to it.`);
  await h.ask("Go on");
  expect(last(h).input.prompt).toBe("Go on");
  h.hide(q.id);
  await h.ask("Go on");
  expect(told(h)).toContain(KEEPS);
});

test("what it's told of hidden messages goes with a prompt it got: not with /compact, and again after a rewind or a reply that never started", async () => {
  const h = setup();
  const q = await h.ask("The PRIVATE number is 7");
  h.hide(q.id);
  await h.ask("/compact");
  expect(last(h).input.prompt).toBe("/compact");
  h.replies.push(() => ({ ok: false, error: "couldn't start" }));
  const next = await h.ask("Next");
  h.engine.retry(h.room.id);
  await h.engine.whenIdle();
  expect(told(h)).toContain(KEEPS);
  await h.app.reviseMessage(next.id, "Next, please", "Phone");
  await h.engine.whenIdle();
  expect(told(h)).toContain(KEEPS);
  expect(told(h)).toContain("Next, please");
});

test("what an agent is to keep to itself never waits for the one that takes its place", async () => {
  const h = setup();
  const q = await h.ask("The PRIVATE number is 7");
  await h.ask("Fix the footer");
  h.hide(q.id);
  expect(h.store.kvGet("carryNotes")).toBeNull();
  await h.change();
  await h.ask("Next");
  expect(told(h)).not.toContain("from other models");
  expect(told(h)).not.toContain("PRIVATE");
  // One that was told of an answer before it's hidden has it: an answer of the agent before, not its own.
  const footer = h.store.listMessages(h.room.id).find((m) => m.text === "Fix the footer")!;
  h.hide(h.store.messagesAfter(h.room.id, h.store.messageSeq(footer.id)).find((m) => m.authorKind === "agent")!.id);
  await h.ask("Go on");
  expect(told(h)).toContain(`${KEEPS}the answer "Done."`);
  // Back in its own conversation, the first one is told now.
  await h.change("codex", { model: "gpt-a" });
  await h.ask("Go on");
  expect(last(h).input.prompt).toContain(`${KEEPS}their message "The PRIVATE number is 7" and the answer to it; your answer "Done."`);
});

test("a message shown again after a switch is given to the agent that answers now, with its next prompt", async () => {
  const h = setup();
  h.replies.push(() => ({ ok: true, text: "Noted: blue-heron." }));
  const q = await h.ask("The staging server is called blue-heron");
  await h.ask("Fix the footer");
  h.hide(q.id);
  await h.change();
  await h.ask("Go on");
  expect(told(h)).not.toContain("blue-heron");
  show(h, q.id);
  const asked = await h.ask("Which staging server did I name?");
  expect(last(h).input.prompt).toMatch(/^\(The user now lets you see this .*\)\n\n\[The user\]\nThe staging server is called blue-heron\n\n\[Codex\]\nNoted: blue-heron\.\n\n\(End of what was hidden from you\.\)\n\nWhich staging server did I name\?$/);
  // Taken back with that prompt, it's given again; after that it has it, and is told if it's hidden once more.
  await h.app.reviseMessage(asked.id, "Which server did I name?", "Phone");
  await h.engine.whenIdle();
  expect(told(h)).toContain("Noted: blue-heron.");
  await h.ask("Thanks");
  expect(last(h).input.prompt).toBe("Thanks");
  h.hide(q.id);
  await h.ask("Go on");
  expect(told(h)).toContain(`${KEEPS}their message "The staging server is called blue-heron" and the answer to it.`);
  expect(h.app.switches.holdsHidden(h.store.getRoom(h.room.id)!, h.store.getMember(h.id)!)).toBe(true);
});

test("a very long message that's shown again is given shortened, and what doesn't fit with it comes next", async () => {
  const h = setup();
  const long = ["one", "two", "three", "four"].map((n) => `${n} ${"x".repeat(20_000)} end of ${n}`);
  const asked = [];
  for (const text of long) asked.push(await h.ask(text));
  for (const m of asked) h.hide(m.id);
  await h.change();
  await h.ask("Go on");
  for (const m of asked) show(h, m.id);
  await h.ask("Go on");
  expect(last(h).input.prompt.length).toBeLessThan(32_000);
  expect(told(h)).toContain("end of one");
  expect(told(h)).not.toContain("end of four");
  await h.ask("Go on");
  expect(told(h)).toContain("end of four");
  expect(told(h)).not.toContain("end of one");
});

test("in a group chat a message shown again reaches the agents it was hidden from, once, also past a message their reply took in", async () => {
  const h = setup();
  const g = pair(h);
  const deps = (h.engine as unknown as { deps: EngineDeps }).deps;
  const make = deps.createDriver;
  deps.createDriver = (ctx) => ({ ...make(ctx), steer: async () => true });
  const first = await g.ask("@codex The staging server is called blue-heron");
  h.hide(first.id);
  await g.ask("@claude Fix the footer");
  expect(told(h)).not.toContain("blue-heron");
  // Hidden and said while @claude works, before a message that goes into its reply.
  const ended = Promise.withResolvers<TurnResult>();
  h.replies.push((sink) => (sink.taken?.(), ended.promise));
  h.engine.postHumanMessage(g.id, "@claude Fix the header", "Phone");
  await underWay();
  const second = h.engine.postHumanMessage(g.id, "@codex The live server is called red-kite", "Phone");
  h.hide(second.id);
  h.engine.postHumanMessage(g.id, "@claude and the menu", "Phone");
  await underWay();
  ended.resolve({ ok: true, text: "Fixed." });
  await h.engine.whenIdle();
  await g.ask("@claude Next");
  expect(told(h)).not.toMatch(/blue-heron|red-kite/);
  show(h, first.id);
  show(h, second.id);
  await g.ask("@claude Which servers did I name?");
  expect(told(h)).toContain("[Human · Phone]\n@codex The staging server is called blue-heron");
  expect(told(h)).toContain("[Human · Phone]\n@codex The live server is called red-kite");
  // One that was read before it was hidden isn't sent again.
  h.hide(second.id);
  show(h, second.id);
  await g.ask("@claude Thanks");
  expect(told(h)).not.toMatch(/blue-heron|red-kite/);
});

test("in a copy, showing a message shows its whole answer again, also the part below a message that went into it", async () => {
  const h = setup();
  const deps = (h.engine as unknown as { deps: EngineDeps }).deps;
  const make = deps.createDriver;
  deps.createDriver = (ctx) => ({ ...make(ctx), steer: async () => true });
  h.replies.push(async (sink) => {
    sink.taken?.();
    sink.text("The first one is cheaper.");
    h.say("Look at the fees too");
    await underWay();
    sink.newReply?.();
    sink.text("With fees, the second one is.");
    return { ok: true };
  });
  const q = await h.ask("Compare my two offers");
  h.hide(q.id);
  expect(open(h)).toEqual(["Look at the fees too"]);
  const copy = await duplicateChat(h.app, h.room.id, { provider: "claude", account: "default", model: null, effort: null, helperModel: null, folder: "same" });
  const there = h.store.listMessages(copy.id).find((m) => m.text === q.text)!;
  expect(h.store.hiddenMessages(copy.id)).toHaveLength(3);
  show(h, there.id);
  expect(h.store.hiddenMessages(copy.id)).toEqual([]);
});

test("a copy's note goes on saying where the chat was, and never what it was about, when a message is hidden or shown there", async () => {
  const h = setup();
  // Named by the agent's own app, after a message that's hidden.
  h.store.setChatAgent(h.room.id, "codex", "thread-1", "codex-app");
  h.app.updateRoom(h.room.id, { name: "PRIVATE bank matters" });
  h.hide((await h.ask("Write a letter to the bank")).id);
  const wood = await h.ask("Order the wood");
  const to = { provider: "claude", account: "default", model: null, effort: null, helperModel: null, folder: "new" };
  const check = (copy: Room) => {
    const note = () => h.store.getMemberSession<{ handoff: string }>(h.app.chats.member(copy.id)!.id).handoff;
    const there = h.store.listMessages(copy.id).find((m) => m.text === wood.text)!;
    const first = note();
    expect(first).toContain(h.room.cwd);
    expect(first).not.toMatch(/PRIVATE|letter/);
    h.hide(there.id);
    expect(note()).toBe(first.replace(/\)\n\n[^]*/, ")\n\n"));
    show(h, there.id);
    expect(note()).toBe(first);
  };
  // On another machine, without the chat's earliest messages.
  const far = receiveDuplicate(h.app, { ...to, from: { ...(await exportChat(h.app, h.room.id, { hidden: true })), left: 12 } });
  expect(h.store.getMemberSession<{ handoff: string }>(h.app.chats.member(far.id)!.id).handoff).toContain("12 earlier messages were left out to fit.");
  check(far);
  // On this one, with the original gone since.
  const near = await duplicateChat(h.app, h.room.id, to);
  await h.app.deleteRoom(h.room.id);
  check(near);
});

test("in a copy, hidden words are quoted only to an agent that surely has them, and one shown later is given", async () => {
  const h = setup();
  const [secret, open_] = [await h.ask("The PRIVATE number is 7"), await h.ask("The footer is blue")];
  h.hide(secret.id);
  const copyTo = async (provider: string, model: string | null) => {
    const room = await duplicateChat(h.app, h.room.id, { provider, account: "default", model, effort: null, helperModel: null, folder: "same" });
    const find = (text: string) => h.store.listMessages(room.id).find((m) => m.text === text)!.id;
    const ask = async (text: string) => {
      h.engine.postHumanMessage(room.id, text, "Phone");
      await h.engine.whenIdle();
      return told(h);
    };
    return { find, ask };
  };
  // Another agent reads a note of the conversation, without what's hidden.
  const note = await copyTo("claude", null);
  expect(await note.ask("Go on")).toContain("The footer is blue");
  h.hide(note.find(open_.text));
  expect(await note.ask("Go on")).toBe("\nGo on");
  show(h, note.find(secret.text));
  expect(await note.ask("Go on")).toContain("[The user]\nThe PRIVATE number is 7");
  h.hide(note.find(secret.text));
  expect(await note.ask("Go on")).toContain(`${KEEPS}their message "The PRIVATE number is 7"`);
  // The same agent goes on in a fork of its own conversation, which has it all.
  const fork = await copyTo("codex", "gpt-a");
  expect(await fork.ask("Go on")).toContain(`${KEEPS}their message "The PRIVATE number is 7"`);
  // One of an agent that took over, and wasn't told: neither was its fork.
  await h.change("codex", { model: "gpt-b" });
  await h.ask("Next");
  const later = await copyTo("codex", "gpt-b");
  expect(await later.ask("Go on")).not.toContain("PRIVATE");
});
