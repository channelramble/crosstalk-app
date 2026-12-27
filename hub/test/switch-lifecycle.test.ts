import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { duplicateChat } from "../src/duplicate";
import { recordPath } from "../src/takeoverRecord";
import type { AgentDriver, TurnResult, TurnSink } from "../src/agents/driver";
import { Engine, type EngineDeps } from "../src/engine/engine";
import { pendingTakeover, takeoversOf } from "../src/engine/takeovers";
import { closeHubs, setup } from "./switch-fixture";

afterEach(closeHubs);

const limit = () => ({ ok: false, error: "Over limit", limit: { kind: "usage" as const, label: "Weekly", resetsAt: Date.now() + 600_000, source: "text" as const } });

test("a failed reply goes to the selected agent once, with completed steps and the original prompt", async () => {
  const h = setup();
  h.replies.push((sink) => {
    sink.taken?.();
    sink.activity({ kind: "command", title: "git status", detail: "Already committed", status: "done" });
    sink.text("Edited the parser.");
    return { ok: false, error: "No credit" };
  });
  await h.ask("Fix the parser");
  expect(h.plan().unfinished).toBe("failed");
  await h.change("claude", { carryOn: true });
  await h.engine.whenIdle();
  expect(h.calls[1].input.prompt).toBe("Fix the parser");
  expect(h.calls[1].input.systemNote).toContain("Edited the parser.");
  expect(h.calls[1].input.systemNote).toContain("git status");
  expect(h.calls[1].input.systemNote).not.toContain("Fix the parser");
  await h.ask("Check it");
  expect(h.calls[2].input.systemNote).toBeNull();
  expect(h.plan("codex").unfinished).toBeNull();
});

test("a switch can pause a limit wait, then Try again answers exactly once on the new agent", async () => {
  const h = setup();
  h.replies.push(limit);
  await h.ask("Keep building");
  expect(h.plan().unfinished).toBe("limit");
  expect((await h.change()).turn).toBeNull();
  expect(h.engine.limitWaiting(h.room.id)).toBeNull();
  expect(h.store.waitingTurns()).toHaveLength(0);
  expect(h.calls).toHaveLength(1);
  h.engine.retry(h.room.id);
  await h.engine.whenIdle();
  expect(h.calls.map((c) => c.ctx.member.provider)).toEqual(["codex", "claude"]);
  expect(h.calls[1].input.prompt).toBe("Keep building");
});

test("a switch that can't be saved leaves a chat waiting for its limit as it was", async () => {
  const h = setup();
  h.replies.push((sink) => (sink.taken?.(), limit()));
  await h.ask("Keep building");
  const reply = () => h.store.listMessages(h.room.id).findLast((m) => m.authorKind === "agent")!.text;
  const said = reply();
  const park = h.store.parkSession;
  h.store.parkSession = () => {
    throw new Error("database or disk is full");
  };
  await expect(h.change("claude", { carryOn: true })).rejects.toThrow("disk is full");
  expect(h.store.getMember(h.id)).toMatchObject({ provider: "codex", status: "waiting" });
  expect(h.engine.limitWaiting(h.room.id)).not.toBeNull();
  expect(reply()).toBe(said);
  h.store.parkSession = park;
  await h.change("claude", { carryOn: true });
  await h.engine.whenIdle();
  expect(h.engine.limitWaiting(h.room.id)).toBeNull();
  expect(h.calls.at(-1)).toMatchObject({ ctx: { member: { provider: "claude" } }, input: { prompt: "Keep building" } });
});

test("a switch during work needs stop, then carries on with queued instructions and no late session writes", async () => {
  const h = setup();
  const end = Promise.withResolvers<TurnResult>();
  h.replies.push((sink) => {
    sink.taken?.();
    sink.text("Updated the README.");
    return end.promise;
  });
  h.knobs.interrupt = async () => end.resolve({ ok: false, error: "stopped" });
  h.say("Write docs");
  h.say("Use examples");
  expect(h.plan().unfinished).toBe("working");
  await expect(h.change()).rejects.toMatchObject({ code: "busy" });
  await h.change("claude", { stop: true, carryOn: true });
  await h.engine.whenIdle();
  expect(h.calls).toHaveLength(2);
  expect(h.calls[1].input.prompt).toBe("Write docs\n\nUse examples");
  expect(h.calls[1].input.systemNote).toContain("Updated the README.");
  expect(h.calls[1].input.systemNote).toContain("The user switched while Codex was still working on its last reply, and wants you to carry on.");
  h.calls[0].sink.saveSession({ threadId: "late" });
  expect(h.session().threadId).toBeUndefined();
  expect(h.store.parkedSessions(h.id)[0]?.session.threadId).toBe("thread-1");
});

for (const [what, second] of [
  ["couldn't start", () => ({ ok: false, error: "Couldn't start Claude Code" })],
  ["ran out before its first word", (sink) => (sink.taken?.(), limit())],
] as [string, (sink: TurnSink) => TurnResult][]) {
  test(`a job handed on again, because the second agent ${what}, is still gone on with from where the first one stopped`, async () => {
    const h = setup();
    h.store.kvSet("accounts", JSON.stringify([{ provider: "claude", id: "work", label: "Work", kind: "signin" }]));
    h.replies.push((sink) => {
      sink.taken?.();
      sink.activity({ kind: "command", title: "bun test", detail: "3 fail", status: "done" });
      return limit();
    }, second);
    await h.ask("Fix the tests");
    await h.change("claude", { carryOn: true });
    await h.engine.whenIdle();
    await h.change("claude", { account: "work", carryOn: true });
    await h.engine.whenIdle();
    expect(h.calls).toHaveLength(3);
    expect(h.calls[2].input.prompt).toBe("Fix the tests");
    expect(h.calls[2].input.systemNote).toContain("to carry on. What comes after this note is what they had asked, as they wrote it.");
    expect(h.calls[2].input.systemNote).toContain("Go on from where it stopped and finish that");
  });
}

test("news that comes before the person's next message isn't called theirs", async () => {
  const h = setup();
  await h.ask("Fix the login");
  await h.change();
  h.engine.wake(h.id, "A helper finished.", [{ text: "A helper reported back: the login works.", of: [] }]);
  await h.engine.whenIdle();
  expect(h.calls[1].input.prompt).toContain("A helper reported back");
  expect(h.calls[1].input.systemNote).toContain("What comes after this note is news from Crosstalk, not a message of the user's: go by that.");
});

test("a message from another chat's agent that comes after the note isn't called the user's", async () => {
  const via = { hubId: "h", machine: "Mac mini", chatId: "c2", chatName: "API server", agent: "Codex", hop: 1, kind: "message" } as const;
  const h = setup();
  await h.ask("Fix the login");
  await h.change();
  h.engine.postRelayMessage(h.room.id, "Which port does it use?", via, "Codex");
  await h.engine.whenIdle();
  expect(h.calls[1].input.systemNote).toContain("What comes after this note is a message from another chat's agent, not the user's: go by that.");
  const left = setup();
  await left.ask("Fix the login");
  left.replies.push(limit);
  left.engine.postRelayMessage(left.room.id, "Which port does it use?", via, "Codex");
  await left.engine.whenIdle();
  await left.change("claude", { carryOn: true });
  await left.engine.whenIdle();
  expect(left.calls[2].input.systemNote).toContain("What comes after this note is what another chat's agent wrote: answer it now.");
});

test("how the last reply ended is said once, and the record's example looks like its lines", async () => {
  const h = setup();
  h.replies.push((sink) => {
    sink.taken?.();
    sink.text("Looked at the parser.");
    return { ok: false, error: "Your credit balance is too low. Add credit to carry on." };
  });
  await h.ask("Fix the parser");
  await h.change("claude", { carryOn: true });
  await h.engine.whenIdle();
  expect(h.calls[1].input.systemNote).toContain("Codex's last reply failed (Your credit balance is too low. Add credit to carry on), and the user switched this chat to you to carry on.");
  const record = readFileSync(recordPath(h.id), "utf8");
  expect(record).toContain("(This reply failed here: Your credit balance is too low. Add credit to carry on.)");
  const [example, line] = [/like "\[#123 The user · ([^\]]+)\]"/, /^\[#1 The user · ([^\]]+)\]/m].map((r) => record.match(r)![1].replace(/\d/g, ""));
  expect(example).toBe(line);
});

test("messages arriving while the old process exits wait for its replacement", async () => {
  const h = setup();
  await h.ask("First");
  const started = Promise.withResolvers<void>();
  const gone = Promise.withResolvers<void>();
  h.knobs.dispose = () => { started.resolve(); return gone.promise; };
  const switching = h.change();
  await started.promise;
  h.say("Second");
  h.say("Third");
  expect(h.calls).toHaveLength(1);
  gone.resolve();
  await switching;
  await h.engine.whenIdle();
  expect(h.calls).toHaveLength(2);
  expect(h.calls[1].input.prompt).toBe("Second\n\nThird");
  expect(h.calls[1].input.systemNote).toContain("First");
});

test("a failed startup doesn't consume the note, even after switching twice without a reply", async () => {
  const h = setup();
  await h.ask("Fix alpha");
  await h.change();
  await h.change("codex", { model: "gpt-a" });
  await h.change();
  h.replies.push(() => ({ ok: false, error: "Could not start" }));
  await h.ask("Next, beta");
  expect(pendingTakeover(h.session())).not.toBeNull();
  h.engine.retry(h.room.id);
  await h.engine.whenIdle();
  expect(h.calls.slice(1).map((c) => c.input.prompt)).toEqual(["Next, beta", "Next, beta"]);
  expect(h.calls[2].input.systemNote).toContain("Fix alpha");
  expect(pendingTakeover(h.session())).toBeNull();
});

test("rewinding into a previous agent's work drops its parked conversation and rebuilds just what remains", async () => {
  const h = setup();
  await h.ask("First subject");
  const takeBack = await h.ask("Outdated request");
  await h.change();
  await h.ask("More about that");
  expect(h.store.parkedSessions(h.id)).toHaveLength(1);
  await h.engine.reviseMessage(takeBack.id, "Updated request", "Phone");
  await h.engine.whenIdle();
  expect(h.store.parkedSessions(h.id)).toHaveLength(0);
  const last = h.calls.at(-1)!.input;
  expect(last.prompt).toBe("Updated request");
  expect(last.systemNote).toContain("First subject");
  expect(last.systemNote).not.toContain("Outdated request");
  expect(last.systemNote).not.toContain("More about that");
});

test("the note isn't told again when the first reply ran out and the message after it is edited", async () => {
  const h = setup();
  h.knobs.rewind = async (id) => h.calls.findLast((c) => c.input.messageIds?.includes(id))!.input.messageIds!;
  await h.ask("Build the parser");
  await h.change();
  h.replies.push((sink) => (sink.taken?.(), limit()));
  await h.ask("Add tests");
  const next = await h.ask("Use Bun");
  await h.engine.reviseMessage(next.id, "Use Vitest", "Phone");
  await h.engine.whenIdle();
  expect(h.calls.map((c) => c.input.prompt)).toEqual(["Build the parser", "Add tests", "Add tests\n\nUse Bun", "Use Vitest"]);
  expect(h.calls.map((c) => !!c.input.systemNote)).toEqual([false, true, false, false]);
});

test("a record that couldn't be written isn't named, and is written before a later reply", async () => {
  const h = setup();
  await h.ask("Build the importer");
  // As on a full disk: the file can't be made.
  mkdirSync(`${recordPath(h.id)}.tmp`, { recursive: true });
  await h.change();
  await h.ask("Go on");
  const told = h.calls.at(-1)!;
  expect(existsSync(recordPath(h.id))).toBe(false);
  expect(`${told.input.systemNote}${told.ctx.chat?.notes}`).not.toContain("chat-record.md");
  rmSync(`${recordPath(h.id)}.tmp`, { recursive: true });
  await h.ask("And on");
  expect(readFileSync(recordPath(h.id), "utf8")).toContain("Build the importer");
});

test("a record whose writing the hub's end cut off is written as the hub starts, or before the first reply", async () => {
  for (const by of ["start", "reply"]) {
    const h = setup();
    await h.ask("Build the importer");
    await h.change();
    rmSync(recordPath(h.id));
    if (by === "start") {
      h.app.switches.start();
      while (!existsSync(recordPath(h.id))) await Bun.sleep(1);
    } else await h.ask("Go on");
    expect(readFileSync(recordPath(h.id), "utf8")).toContain("Build the importer");
    if (by === "reply") expect(`${h.calls.at(-1)?.input.systemNote}`).toContain(recordPath(h.id));
  }
});

test("the note after going back past a switch waits for the record to be written again", async () => {
  const h = setup();
  await h.ask("Build the importer");
  const old = await h.ask("Outdated task");
  await h.change();
  await h.ask("Continue");
  let there = "";
  h.replies.push((sink) => {
    there = existsSync(recordPath(h.id)) ? readFileSync(recordPath(h.id), "utf8") : "";
    sink.taken?.();
    return { ok: true, text: "Done." };
  });
  await h.engine.reviseMessage(old.id, "New task", "Phone");
  await h.engine.whenIdle();
  expect(h.calls.at(-1)?.input.systemNote).toContain(recordPath(h.id));
  expect(there).toContain("Build the importer");
  expect(there).not.toContain("Outdated task");
});

test("rewinding past a switch keeps an unread report about the work that stays, and says when one goes", async () => {
  const h = setup();
  const first = await h.ask("Build the importer");
  const second = await h.ask("Design the logo");
  const report = (about: string, m: typeof first) => h.engine.carry(h.id, about, { of: [h.store.turnsFor(m.id)[0].id] });
  report("The importer tests pass.", first);
  report("Three logo drafts are ready.", second);
  await h.change();
  await h.engine.reviseMessage(second.id, "Write the manual", "Phone");
  await h.engine.whenIdle();
  const note = h.calls.at(-1)!.input.systemNote!;
  expect(note).toContain("nobody has done anything with it yet: The importer tests pass.\n");
  expect(note).not.toContain("logo");
  expect(h.store.listMessages(h.room.id).filter((m) => m.authorKind === "system").map((m) => m.text)).toEqual(["A report nobody had read yet was left out: it was about messages that are gone now."]);
});

test("a report that came after the switch isn't lost when the agent has to start again to go back", async () => {
  const h = setup();
  const first = await h.ask("Build the importer");
  const second = await h.ask("Design the logo");
  await h.change();
  await h.ask("Go on");
  const report = (about: string, m: typeof first) => h.engine.carry(h.id, about, { of: [h.store.turnsFor(m.id)[0].id] });
  report("The importer tests pass.", first);
  report("Three logo drafts are ready.", second);
  await h.engine.reviseMessage(second.id, "Write the manual", "Phone");
  await h.engine.whenIdle();
  expect(h.calls.at(-1)!.input.prompt).toBe("The importer tests pass.\n\nWrite the manual");
  expect(h.store.listMessages(h.room.id).filter((m) => m.authorKind === "system").map((m) => m.text)).toEqual(["A report nobody had read yet was left out: it was about messages that are gone now."]);
});

test("an unread report isn't lost with the note that was to bring it, when the agent goes back to before that part of the chat", async () => {
  // It has the message itself, or was told of it by an earlier note.
  for (const told of [false, true]) {
    const h = setup();
    h.knobs.rewind = async () => [];
    const first = await h.ask("Build the importer");
    if (told) await h.change();
    const second = await h.ask("Design the logo");
    if (told) {
      await h.change("codex");
      await h.ask("Write the manual");
    }
    await h.change();
    await h.ask("Write the tests");
    for (const [text, m] of [["The importer tests pass.", first], ["Three logo drafts are ready.", second]] as const) h.engine.carry(h.id, text, { of: [h.store.turnsFor(m.id)[0].id] });
    await h.change("codex");
    await h.engine.reviseMessage(second.id, "Design the icon", "Phone");
    await h.engine.whenIdle();
    expect(h.calls.at(-1)!.input.prompt).toBe("The importer tests pass.\n\nDesign the icon");
    expect(h.store.listMessages(h.room.id).findLast((m) => m.authorKind === "system")!.text).toBe("A report nobody had read yet was left out: it was about messages that are gone now.");
  }
});

test("what another agent was still writing when a limit stopped this one is told when the chat is switched back to it", async () => {
  const h = setup();
  const group = h.app.chats.createGroup({ answers: "lead", parallel: true, members: [{ provider: "codex", model: "gpt-a" }, { provider: "claude" }] });
  const [codex] = h.store.listMembers(group.id).map((m) => m.id);
  const say = async (text: string) => {
    h.engine.postHumanMessage(group.id, text, "Phone");
    await Bun.sleep(5);
  };
  await say("Plan the release");
  let written!: (r: TurnResult) => void;
  h.replies.push((sink) => (sink.taken?.(), new Promise((done) => (written = done))));
  await say("@claude Write the notes");
  h.replies.push((sink) => (sink.taken?.(), { ok: false, error: "Out of messages", limit: { kind: "usage", label: "Weekly", resetsAt: Date.now() + 600_000, source: "text" } }));
  await say("@codex Check the tests");
  written({ ok: true, text: "The notes are ready." });
  await h.engine.stop(group.id, codex);
  await h.app.switches.switch(codex, { provider: "claude" });
  await say(`@${h.store.getMember(codex)!.handle} Check them`);
  await h.app.switches.switch(codex, { provider: "codex", model: "gpt-a" });
  await say("@codex Go on");
  const { input } = h.calls.at(-1)!;
  expect(`${input.systemNote}`).toContain("You answered here before (that's the conversation above).");
  expect(`${input.systemNote}${input.prompt}`).toContain("The notes are ready.");
});

test("a conversation with a message that's edited meanwhile isn't gone back to, also when another agent was writing as it read that", async () => {
  for (const limit of [false, true]) {
    const h = setup();
    const group = h.app.chats.createGroup({ answers: "lead", parallel: true, members: [{ provider: "codex", model: "gpt-a" }, { provider: "claude" }] });
    const [codex] = h.store.listMembers(group.id).map((m) => m.id);
    const say = async (text: string) => {
      const m = h.engine.postHumanMessage(group.id, text, "Phone");
      await Bun.sleep(5);
      return m;
    };
    let written!: (r: TurnResult) => void;
    h.replies.push((sink) => (sink.taken?.(), new Promise((done) => (written = done))));
    await say("@claude Write the notes");
    if (limit) h.replies.push((sink) => (sink.taken?.(), { ok: false, error: "Out of messages", limit: { kind: "usage", label: "Weekly", resetsAt: Date.now() + 600_000, source: "text" } }));
    const asked = await say("@codex Check the tests");
    written({ ok: true, text: "The notes are ready." });
    await say("@claude Thanks");
    await h.app.switches.switch(codex, { provider: "claude" });
    expect(h.store.parkedSessions(codex)).toHaveLength(1);
    await h.engine.reviseMessage(asked.id, "@codex Check the links", "Phone");
    expect(h.store.parkedSessions(codex)).toEqual([]);
    await h.engine.whenIdle();
  }
});

test("where everyone answers in turn, one whose record is still being written keeps its place", async () => {
  const h = setup();
  const group = h.app.chats.createGroup({ answers: "turns", members: [{ provider: "codex" }, { provider: "claude" }] });
  const [first, second] = h.store.listMembers(group.id).map((m) => m.id);
  const q = h.engine.postHumanMessage(group.id, "Which library?", "Phone");
  await h.engine.whenIdle();
  await h.app.switches.switch(first, { provider: "claude" });
  await h.engine.reviseMessage(q.id, "Which framework?", "Phone");
  await h.engine.whenIdle();
  expect(h.store.listMessages(group.id).filter((m) => m.authorKind === "agent").map((m) => m.memberId)).toEqual([first, second]);
});

test("what a switch or new settings end is said before it's made, and in the chat", async () => {
  for (const to of [{ provider: "claude" }, { provider: "codex", model: "gpt-b" }]) {
    const h = setup();
    await h.ask("Start the dev server, and check the deploy in 20 minutes");
    const { drivers, tasks } = h.engine as unknown as { drivers: Map<string, AgentDriver>; tasks: Map<string, { roomId: string; tasks: unknown[] }> };
    drivers.get(h.id)!.scheduledPrompts = () => 1;
    tasks.set(h.id, { roomId: h.room.id, tasks: [{ id: "dev", kind: "local_bash", description: "npm run dev", background: true, status: "running", startedAt: Date.now(), endedAt: null }] });
    expect(h.plan(to.provider, to.model ?? null).ends).toBe('the command "npm run dev" and a prompt scheduled for later');
    await h.change(to.provider, to);
    const said = h.store.listMessages(h.room.id).filter((m) => m.authorKind === "system").map((m) => m.text);
    expect(said).toHaveLength(2);
    expect(said[1]).toBe(`Codex's process ended. It was running the command "npm run dev" in the background. That ended with the old process, so what it was doing is lost: ask again if you still need it. The prompt it had scheduled for later in that process is gone too.`);
    expect(h.plan(to.provider === "claude" ? "codex" : "claude").ends).toBeUndefined();
  }
});

test("a helper's report that joined the person's waiting message goes to the next agent with it", async () => {
  const h = setup();
  await h.ask("Build the importer");
  let held = true;
  (h.engine as unknown as { deps: EngineDeps }).deps.memoryHold = () => held;
  h.say("Now the exporter");
  h.engine.wake(h.id, "A helper finished.", [{ text: "The importer tests pass.", of: [] }]);
  expect(h.engine.queuedTurns(h.room.id)).toHaveLength(1);
  await h.change("claude", { carryOn: true });
  held = false;
  h.engine.memoryHoldChanged();
  await h.engine.whenIdle();
  expect(h.calls).toHaveLength(2);
  expect(h.calls[1].input.prompt).toBe("Now the exporter");
  expect(h.calls[1].input.systemNote).toContain("nobody has done anything with it yet: The importer tests pass.\n");
});

const REPORT = { text: "The importer tests pass.", title: "Helper on Work: importer", of: [] };
const TOLD = "(A helper you started reported back after your reply ended.)\n\nThe importer tests pass.";

for (const [what, cutOff] of [
  ["can't start", () => ({ ok: false, error: "Couldn't start Codex" })],
  ["ends before the agent has read it", () => ({ ok: false, error: "No connection" })],
] as [string, (sink: TurnSink) => TurnResult][]) {
  test(`a report isn't lost with a reply that ${what}: the next one is told it, once, and shows it`, async () => {
    const h = setup();
    await h.ask("Build the importer");
    h.replies.push(cutOff);
    h.engine.wake(h.id, "A helper finished.", [REPORT]);
    await h.engine.whenIdle();
    const steps = () => h.store.listActivities(h.room.id, h.store.listMessages(h.room.id).flatMap((m) => m.turnId ?? [])).filter((a) => a.title === REPORT.title);
    expect(h.calls[1].input.prompt).toStartWith(TOLD);
    expect(steps()).toHaveLength(0);
    await h.ask("Now the exporter");
    expect(h.calls[2].input.prompt).toStartWith(TOLD);
    expect(h.calls[2].input.prompt).toEndWith("Now the exporter");
    expect(steps()).toMatchObject([{ detail: REPORT.text, status: "done", turnId: h.store.listMessages(h.room.id).at(-1)!.turnId }]);
    await h.ask("Thanks");
    expect(h.calls[3].input.prompt).toBe("Thanks");
    expect(steps()).toHaveLength(1);
  });
}

test("a report an agent had read, but never got to act on, goes to the one that takes its place", async () => {
  const h = setup();
  await h.ask("Build the importer");
  h.replies.push((sink) => (sink.taken?.(), limit()));
  h.engine.wake(h.id, "A helper finished.", [REPORT]);
  await h.engine.whenIdle();
  await h.change("claude", { carryOn: true });
  await h.engine.whenIdle();
  expect(h.calls.at(-1)!.ctx.member.provider).toBe("claude");
  expect(h.calls.at(-1)!.input.systemNote).toContain("nobody has done anything with it yet: The importer tests pass.\n");
  await h.ask("And now?");
  expect(h.calls.at(-1)!.input.systemNote ?? "").not.toContain("The importer tests pass.");
});

test("taking back the message a report came with brings the report to the next reply again", async () => {
  const h = setup();
  h.knobs.rewind = async (id) => h.calls.findLast((c) => c.input.messageIds?.includes(id))!.input.messageIds!;
  await h.ask("Build the importer");
  h.engine.carry(h.id, REPORT.text, { title: REPORT.title, of: [] });
  const message = h.say("Now the exporter");
  await h.engine.whenIdle();
  expect(h.calls[1].input.prompt).toStartWith(TOLD);
  await h.engine.reviseMessage(message.id, "Now the manual", "Phone");
  await h.engine.whenIdle();
  expect(h.calls.at(-1)!.input.prompt).toStartWith(TOLD);
  expect(h.calls.at(-1)!.input.prompt).toEndWith("Now the manual");
});

for (const read of [true, false]) {
  test(`an answer to a question card ${read ? "the last agent has read" : "nobody has read yet"} is told in words`, async () => {
    const h = setup();
    const question = '["request_user_input_async","item1",0]';
    h.replies.push((sink) => {
      sink.askLater?.("Which database?", [{ id: question, header: "", question: "Which database?", options: [], multiSelect: false, allowOther: true }]);
      return { ok: true, text: "I asked which database to use." };
    });
    await h.ask("Plan the project");
    if (!read) h.replies.push(() => ({ ok: false, error: "Usage limit reached", limit: { kind: "usage", label: "Weekly", resetsAt: Date.now() + 600_000, source: "text" } }));
    h.engine.decideApproval(h.store.listPendingApprovals()[0].id, "approve", "Phone", { [question]: ["Postgres"] });
    await h.engine.whenIdle();
    // Codex, which asked, gets it the way its own apps send it.
    expect(h.calls[1].input.prompt).toStartWith("<send_user_message_question_reply>");
    await h.change("claude", { carryOn: !read });
    if (read) await h.ask("Continue");
    await h.engine.whenIdle();
    const { prompt, systemNote } = h.calls[2].input;
    expect(read ? systemNote : prompt).toContain('The user answered "Which database?": Postgres');
    expect(readFileSync(recordPath(h.id), "utf8")).toContain('The user answered "Which database?": Postgres');
    expect(`${systemNote}${prompt}${readFileSync(recordPath(h.id), "utf8")}`).not.toContain("question_reply");
  });
}

test("a hub that ends before the next agent has taken its note in tells it in a new conversation", async () => {
  const h = setup();
  await h.ask("Build the parser");
  await h.change();
  h.replies.push((sink) => {
    sink.saveSession({ sessionId: "has-the-note" });
    return new Promise(() => {});
  });
  h.say("Go on");
  await Bun.sleep(0);
  await h.engine.shutdown();
  const next = new Engine((h.engine as unknown as { deps: EngineDeps }).deps);
  next.resumeAfterRestart();
  await next.whenIdle();
  const [first, again] = h.calls.slice(-2);
  expect(first.input.systemNote).toContain("Build the parser");
  expect(again.input).toMatchObject({ prompt: expect.stringContaining("Go on"), systemNote: expect.stringContaining("Build the parser") });
  expect(again.ctx.session.sessionId).toBeUndefined();
  await next.shutdown();
});

test("too long on arrival retries with a shorter note, without retrying a reply that did work", async () => {
  const h = setup();
  await h.ask("Task to keep across retries");
  await h.change();
  h.replies.push(() => ({ ok: false, error: "Maximum context length" }), (sink) => {
    sink.activity({ kind: "command", title: "export logs", status: "done" });
    return { ok: false, error: "Maximum context length" };
  });
  await h.ask("Next");
  expect(h.calls).toHaveLength(3);
  expect(h.calls[2].input.systemNote).toContain("Task to keep across retries");
  expect(takeoversOf(h.session())[0]).toMatchObject({ halved: 1 });
});

test("a hidden message in the first handoff stays protected if hidden before the new agent confirms receipt", async () => {
  const h = setup();
  const request = await h.ask("PRIVATE subject");
  await h.change("claude", { model: "claude-first" });
  h.replies.push((sink) => {
    h.hide(request.id);
    sink.taken?.();
    return { ok: true, text: "Ready" };
  });
  await h.ask("Next item");
  expect(h.calls[1].input.systemNote).toContain("PRIVATE subject");
  expect(h.plan("claude", "claude-second").same).toBe(false);
});

test("an unread hidden request isn't given to a second model of the same provider", async () => {
  const h = setup();
  h.replies.push(() => ({ ok: false, error: "Could not start" }));
  const request = await h.ask("PRIVATE unread");
  h.hide(request.id);
  await h.change("codex", { model: "gpt-b" });
  await h.ask("Public follow-up");
  expect(h.calls[1].input.prompt).toBe("Public follow-up");
  expect(h.calls[1].input.systemNote ?? "").not.toContain("PRIVATE unread");
});

test("an in-flight note cannot be handed to a different model by changing settings before receipt", async () => {
  const h = setup();
  const first = await h.ask("First subject");
  await h.change("claude", { model: "claude-first" });
  const end = Promise.withResolvers<TurnResult>();
  h.replies.push(() => end.promise);
  h.say("Next");
  h.hide(first.id);
  expect(h.calls.at(-1)?.input.systemNote).toContain("First subject");
  expect(() => h.app.updateMember(h.id, { model: "claude-second" })).toThrow(/hidden/);
  end.resolve({ ok: true, text: "Done." });
  await h.engine.whenIdle();
});

test("even an unread prompt with no visible history counts the messages omitted by the handoff", async () => {
  const h = setup();
  h.replies.push(() => ({ ok: false, error: "Could not start" }));
  const request = await h.ask("PRIVATE unread");
  h.hide(request.id);
  expect(h.plan()).toMatchObject({ messages: 0, hidden: 2, unfinished: null });
});

test("an older switch request can't override a different switch that finished during the model lookup", async () => {
  const h = setup();
  await h.ask("First");
  const started = Promise.withResolvers<void>();
  const done = Promise.withResolvers<null>();
  h.app.providers.modelInfo = async (provider) => {
    if (provider !== "claude") return null;
    started.resolve();
    return done.promise;
  };
  const stale = h.change();
  await started.promise;
  await h.change("codex", { model: "gpt-b" });
  done.resolve(null);
  await expect(stale).rejects.toMatchObject({ code: "busy" });
  expect(h.store.getMember(h.id)).toMatchObject({ provider: "codex", model: "gpt-b" });
});

test("a target removed during the model lookup doesn't take the chat from an agent waiting on its limit", async () => {
  const h = setup();
  h.replies.push(() => ({ ok: false, error: "Over limit", limit: { kind: "usage", label: "Weekly", resetsAt: Date.now() + 600_000, source: "text" } }));
  await h.ask("Keep building");
  const had = h.app.providers.hasAccount.bind(h.app.providers);
  h.app.providers.modelInfo = async () => {
    h.app.providers.hasAccount = (provider, account) => provider !== "claude" && had(provider, account);
    return null;
  };
  await expect(h.change()).rejects.toThrow(/account/);
  expect(h.engine.limitWaiting(h.room.id)?.wait.provider).toBe("codex");
  expect(h.store.getMember(h.id)?.provider).toBe("codex");
});

test("switching straight back keeps a fallback note if the parked thread disappeared", async () => {
  const h = setup();
  await h.ask("Implement the parser");
  await h.change();
  await h.change("codex", { model: "gpt-a" });
  const fallback: string[] = [];
  h.replies.push(async (sink, input) => {
    fallback.push((await input.forNew?.()) ?? "");
    sink.taken?.();
    return { ok: true, text: "Ready" };
  });
  await h.ask("Continue");
  expect(h.calls[1].ctx.session.threadId).toBe("thread-1");
  expect(h.calls[1].input.systemNote).toBeNull();
  expect(fallback[0]).toContain("Implement the parser");
  expect(h.calls[1].input.prompt).toBe("Continue");
});

for (const replacement of ["Use the new request", null]) {
  test(`${replacement ? "editing" : "unsending"} an unread prompt updates the full handoff record`, async () => {
    const h = setup();
    h.replies.push(() => ({ ok: false, error: "Could not start" }));
    const request = await h.ask("Superseded request");
    await h.change();
    const record = () => readFileSync(recordPath(h.id), "utf8");
    expect(record()).toContain("Superseded request");
    const records = h.app.switches.records;
    const refresh = records.refresh.bind(records);
    let written = Promise.resolve();
    records.refresh = (id) => written = refresh(id);
    await h.engine.reviseMessage(request.id, replacement, "Phone");
    await written;
    await h.engine.whenIdle();
    expect(record()).not.toContain("Superseded request");
    if (replacement) expect(record()).toContain(replacement);
  });
}

test("Full access command opt-in applies in a running reply and is lost when permissions are lowered", async () => {
  const h = setup();
  const enable = () => h.app.updateMember(h.id, { provider: "codex", expectedAccount: "default", autoAcceptCommands: true });
  expect(enable).toThrow("Select Full access");
  const end = Promise.withResolvers<TurnResult>();
  h.replies.push(() => end.promise);
  h.say("Keep building");
  await Promise.resolve();
  const live = h.calls[0].ctx.autoAcceptCommands!;
  expect(live()).toBe(false);
  h.app.updateMember(h.id, { permissionMode: "full" });
  expect(live()).toBe(false);
  expect(() => h.app.updateMember(h.id, { autoAcceptCommands: true })).toThrow("Select Full access");
  enable();
  expect(live()).toBe(true);
  h.app.updateMember(h.id, { autoAcceptCommands: false });
  expect(live()).toBe(false);
  enable();
  h.app.updateMember(h.id, { permissionMode: "auto" });
  expect(live()).toBe(false);
  h.app.updateMember(h.id, { permissionMode: "full" });
  expect(live()).toBe(false);
  end.resolve({ ok: true, text: "Done." });
  await h.engine.whenIdle();
});

test("command opt-in belongs to one Codex account and never comes back with a parked session", async () => {
  const h = setup();
  h.app.updateMember(h.id, { permissionMode: "full" });
  const enable = () => h.app.updateMember(h.id, { provider: "codex", expectedAccount: "default", autoAcceptCommands: true });
  enable();
  expect(h.store.getMember(h.id)?.autoAcceptCommands).toBe(true);
  h.store.updateMember(h.id, { config: { account: "work" } });
  expect(h.store.getMember(h.id)?.autoAcceptCommands).toBeUndefined();
  expect(enable).toThrow("account changed");
  h.store.updateMember(h.id, { config: {} });
  enable();
  await h.ask("Start");
  await h.change();
  expect(h.store.getMember(h.id)?.autoAcceptCommands).toBeUndefined();
  expect(enable).toThrow("switched");
  await h.change("codex");
  expect(h.store.getMember(h.id)?.autoAcceptCommands).toBeUndefined();
});

test("a long chat keeps recent context and searchable older work", async () => {
  const h = setup();
  h.replies.push((sink) => {
    sink.taken?.();
    sink.activity({ kind: "command", title: "bun test", detail: "Earlier tests succeeded", status: "done" });
    return { ok: true, text: "Started the importer" };
  });
  await h.ask("Build an importer");
  for (let i = 0; i < 14; i++) await h.ask(`File ${i} starts. ${"one field per column ".repeat(1700)}Lookup marker ${i}. ${"Next row. ".repeat(1500)}`);
  await h.ask("Remember the last field is optional");
  const plan = h.plan();
  expect(plan.record).toBe(true);
  expect(plan.whole).toBeLessThan(plan.messages);
  await h.change();
  await h.ask("Continue");
  const note = h.calls.at(-1)!.input.systemNote!;
  expect(note).toContain("Remember the last field is optional");
  expect(note).toContain(recordPath(h.id));
  const record = readFileSync(recordPath(h.id), "utf8");
  expect(record).toContain("Earlier tests succeeded");
  expect(record).toContain("Lookup marker 5.");
});

/** A conversation of the Codex app opened as a chat here. `turns` can grow, as when the person goes on in the app. */
async function openedFromCodex(h: ReturnType<typeof setup>, count: number) {
  const turn = (n: number) => ({ id: `turn-${n}`, status: "completed", startedAt: 1_800_000_000 + n * 60, items: [{ type: "userMessage", content: [{ type: "text", text: `Question ${n} in the app` }] }, { type: "agentMessage", text: `Answer ${n} in the app` }] });
  const turns = Array.from({ length: count }, (_, i) => turn(i + 1));
  Object.assign(h.app.chats, { withCodex: async (ask: (rpc: unknown) => unknown) => ask({ request: async () => ({ thread: { id: "th-app", cwd: h.room.cwd, preview: "Question", createdAt: 1, turns } }) }) });
  delete (h.app.chats as { sync?: unknown }).sync;
  const room = await h.app.chats.open("codex", "th-app");
  return { room, id: h.store.listMembers(room.id)[0].id, goOn: () => turns.push(turn(turns.length + 1)) };
}

for (const [what, count, older] of [["a long", 150, "more was said before the oldest message in it"], ["a short", 2, null]] as const) {
  test(`the agent after ${what} conversation from another app is told what the chat really has of it`, async () => {
    const h = setup();
    const { room, id } = await openedFromCodex(h, count);
    await h.app.switches.switch(id, { provider: "claude" });
    for (const text of ["Go on", "And now?"]) {
      h.engine.postHumanMessage(room.id, text, "Phone");
      await h.engine.whenIdle();
    }
    // Its first message brings the note; the process started after a restart has only its standing instructions.
    const standing = h.app.chats.context(room, h.store.getMember(id)!)!.notes!;
    for (const told of [h.calls[0].input.systemNote!, standing, readFileSync(recordPath(id), "utf8")]) {
      expect(told).not.toContain("every message and step");
      expect(told).toContain("without their steps");
      if (older) expect(told).toContain(older);
      else expect(told).not.toMatch(/more was said|may be missing/);
    }
  });
}

test("the agent of a copied chat is told that the steps aren't in it; one of a chat written here has every step", async () => {
  const h = setup();
  await h.ask("Fix the parser");
  const copy = await duplicateChat(h.app, h.room.id, { provider: "claude", account: "default", model: null, effort: null, helperModel: null, folder: "same" });
  const id = h.store.listMembers(copy.id)[0].id;
  await h.app.switches.switch(id, { provider: "codex" });
  h.engine.postHumanMessage(copy.id, "Go on", "Phone");
  await h.engine.whenIdle();
  expect(h.calls.at(-1)!.input.systemNote).toContain("All that Crosstalk has of it is in");
  expect(h.calls.at(-1)!.input.systemNote).toContain("without their steps");
  await h.change();
  await h.ask("Go on");
  expect(h.calls.at(-1)!.input.systemNote).toContain("All of it, every message and step with its output, is in");
  expect(h.app.chats.context(h.room, h.store.getMember(h.id)!)!.notes).toContain("every message and step with its output");
});

test("what was said in the Codex app just before a switch goes along, however recently the chat looked there", async () => {
  const h = setup();
  const { room, id, goOn } = await openedFromCodex(h, 1);
  goOn();
  await h.app.switches.switch(id, { provider: "claude" });
  h.engine.postHumanMessage(room.id, "Go on", "Phone");
  await h.engine.whenIdle();
  expect(h.calls[0].input.systemNote).toContain("Answer 2 in the app");
});

test("where the last agent was heading goes along: its newest reasoning in the note, all of it in the record", async () => {
  const h = setup();
  h.replies.push((sink) => {
    sink.taken?.();
    sink.activity({ kind: "command", title: "bun test", detail: "1 fail: date.test.ts", status: "done" });
    for (const n of [1, 2, 3, 4, 5]) sink.activity({ kind: "thinking", title: "Thinking", detail: `Idea ${n}: the month is off by one. ${"It counts from zero. ".repeat(200)}`, status: "done" });
    sink.activity({ kind: "thinking", title: "Thinking", detail: "", status: "done" });
    return { ok: false, error: "No credit" };
  });
  await h.ask("Fix the failing test");
  expect(h.plan().steps).toBe(1);
  await h.change("claude", { carryOn: true });
  await h.engine.whenIdle();
  const note = h.calls[1].input.systemNote!;
  const record = readFileSync(recordPath(h.id), "utf8");
  const ideas = (s: string) => [...s.matchAll(/^• Thought:\n {4}Idea (\d)/gm)].map((m) => m[1]);
  expect(ideas(note)).toEqual(["2", "3", "4", "5"]);
  expect(ideas(record)).toEqual(["1", "2", "3", "4", "5"]);
  expect(record.match(/• Thought:/g)).toHaveLength(5);
  const thought = note.slice(note.indexOf("• Thought:"), note.indexOf("• Thought:", note.indexOf("• Thought:") + 1));
  expect(thought).toMatch(/characters left out/);
  expect(thought.length).toBeLessThan(1_700);
});

for (const [what, to] of [["model", { model: "gpt-b" }], ["effort", { model: "gpt-a", effort: "high" }]] as const) {
  test(`an agent of a group chat whose ${what} is changed goes on reading where it was`, async () => {
    const h = setup();
    const group = h.app.chats.createGroup({ answers: "lead", members: [{ provider: "codex", model: "gpt-a" }, { provider: "claude" }] });
    const lead = h.store.listMembers(group.id)[0];
    const send = async (text: string) => {
      h.engine.postHumanMessage(group.id, text, "Phone");
      await h.engine.whenIdle();
    };
    await send("Plan the importer");
    h.replies.push(() => ({ ok: true, text: "The dates are written the wrong way round." }));
    await send("@claude check the dates in the file");
    const { threadId } = h.store.getMemberSession(lead.id);
    await h.app.switches.switch(lead.id, { provider: "codex", ...to });
    await send("@codex go on");
    const last = h.calls.at(-1)!;
    expect(last.ctx.session.threadId).toBe(threadId);
    expect(last.input.prompt).toContain("check the dates in the file");
    expect(last.input.prompt).toContain("The dates are written the wrong way round.");
    expect(last.input.prompt).not.toContain("Plan the importer");
  });
}

test("delayed chat settings can't switch back to the old account or change another account's permissions", () => {
  const h = setup();
  const stale = { provider: "codex" as const, expectedAccount: "default" };
  h.store.updateMember(h.id, { config: { account: "work" }, permissionMode: "ask" });
  h.store.setMemberSession(h.id, { threadId: "work-thread" });
  expect(() => h.app.updateMember(h.id, { ...stale, permissionMode: "full" })).toThrow("account changed");
  expect(() => h.app.updateMember(h.id, { ...stale, config: { effort: "low" } })).toThrow("account changed");
  expect(h.store.getMember(h.id)).toMatchObject({ permissionMode: "ask", config: { account: "work" } });
  expect(h.session().threadId).toBe("work-thread");
  expect(h.app.updateMember(h.id, { ...stale, expectedAccount: "work", permissionMode: "edits" }).permissionMode).toBe("edits");
});
