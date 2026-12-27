// What is (and isn't) delivered to a new model. Inspect the actual driver input as well as the chat's record on disk.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TurnResult } from "../src/agents/driver";
import { duplicateChat, exportChat } from "../src/duplicate";
import { hideMessage } from "../src/hide";
import { recordPath } from "../src/takeoverRecord";
import { closeHubs, setup } from "./switch-fixture";

afterEach(closeHubs);

type Hub = ReturnType<typeof setup>;
const record = (h: Hub) => readFileSync(recordPath(h.id), "utf8");
const askCopy = { provider: "claude", account: "default", model: null, effort: null, helperModel: null, folder: "same" };
const text = (h: Hub) => JSON.stringify(h.calls.at(-1)!.input);
const show = (h: Hub, id: string) => hideMessage(h.app, id, { hidden: false });

test("a hidden prompt and its reply, steps and reminder are absent from a takeover", async () => {
  const h = setup();
  h.replies.push((sink) => {
    sink.taken?.();
    sink.activity({ kind: "thinking", title: "Thinking", detail: "PRIVATE reasoning", status: "done" });
    sink.activity({ kind: "command", title: "PRIVATE step", detail: "PRIVATE output", status: "done" });
    sink.activity({ kind: "file_change", title: "Write PRIVATE.txt", status: "done" });
    return { ok: true, text: "PRIVATE answer" };
  });
  const q = await h.ask("PRIVATE subject");
  await h.ask("Keep the importer changes");
  const hidden = h.hide(q.id);
  expect(hidden.messages.map((m) => m.text)).toEqual(["PRIVATE subject", "PRIVATE answer"]);
  expect(hidden.knows).toEqual([]);
  expect(h.plan().hidden).toBe(2);
  expect(JSON.stringify(h.store.kvGet("carryNotes"))).not.toContain("PRIVATE");
  await h.change();
  expect(record(h)).not.toContain("PRIVATE");
  expect(record(h)).toContain("Keep the importer changes");
  await h.ask("Continue");
  expect(text(h)).not.toContain("PRIVATE");
  expect(text(h)).toContain("Keep the importer changes");
  expect(h.store.getMessage(q.id)?.text).toBe("PRIVATE subject");
});

test("an answer can be hidden alone and stays hidden when a later hide of the question is undone", async () => {
  const h = setup();
  h.replies.push(() => ({ ok: true, text: "PRIVATE answer" }));
  const q = await h.ask("Public question");
  const a = h.store.listMessages(h.room.id).at(-1)!;
  expect(h.hide(a.id).messages.map((m) => m.id)).toEqual([a.id]);
  h.hide(q.id);
  expect(show(h, q.id).messages.map((m) => m.id)).toEqual([q.id]);
  expect(h.store.hiddenMessages(h.room.id).map((m) => m.id)).toEqual([a.id]);
  await h.change();
  await h.ask("Next");
  expect(text(h)).toContain("Public question");
  expect(text(h)).not.toContain("PRIVATE");
});

test("hiding during an answer also hides the part it finishes after that tap", async () => {
  const h = setup();
  const ended = Promise.withResolvers<TurnResult>();
  h.replies.push((sink) => {
    sink.taken?.();
    sink.text("PRIVATE streamed");
    return ended.promise;
  });
  const q = h.say("PRIVATE prompt");
  const hidden = h.hide(q.id);
  ended.resolve({ ok: true });
  await h.engine.whenIdle();
  expect(hidden.messages.map((m) => m.status)).toEqual(["done", "streaming"]);
  expect(h.store.hiddenMessages(h.room.id).at(-1)?.text).toBe("PRIVATE streamed");
  await h.change();
  await h.ask("Next");
  expect(record(h)).not.toContain("PRIVATE");
  expect(text(h)).not.toContain("PRIVATE");
});

test("a pending takeover is rebuilt if the person hides a message, including a long-message file", async () => {
  const h = setup();
  const q = await h.ask("PRIVATE original");
  await h.ask("Public details");
  await h.change();
  expect(record(h)).toContain("PRIVATE");
  const dir = join(h.room.cwd, ".crosstalk", "messages");
  mkdirSync(dir, { recursive: true });
  const full = join(dir, q.id + ".md");
  writeFileSync(full, q.text);
  const writing = h.app.switches.records.write(h.id);
  const hidden = h.hide(q.id);
  expect(hidden.knows).toEqual([]);
  expect(existsSync(full)).toBe(false);
  expect(existsSync(recordPath(h.id))).toBe(false);
  await writing;
  expect(record(h)).not.toContain("PRIVATE");
  expect(record(h)).toContain("Public details");
  await h.ask("Finish");
  expect(text(h)).not.toContain("PRIVATE");
  show(h, q.id);
  await h.app.switches.records.write(h.id);
  expect(record(h)).toContain("PRIVATE");
});

test("a model that read a handoff is named on a later hide, and its own hidden replies stay off disk", async () => {
  const h = setup();
  const q = await h.ask("PRIVATE earlier");
  await h.change();
  await h.ask("PRIVATE later");
  expect(text(h)).toContain("PRIVATE earlier");
  expect(h.hide(q.id).knows).toEqual(["Claude Code"]);
  const later = h.store.listMessages(h.room.id).find((m) => m.text === "PRIVATE later")!;
  h.hide(later.id);
  await h.app.switches.records.write(h.id);
  expect(record(h)).not.toContain("PRIVATE");
});

test("a hidden prompt doesn't leak via an auto-title, duplicate banner, export, Ask others or direct read by number", async () => {
  const h = setup();
  h.app.setHubSettings({ agentsAcrossChats: true });
  const q = await h.ask("private-phrase");
  h.app.updateRoom(h.room.id, { name: q.text });
  h.hide(q.id);
  await expect(h.app.asks.start({ roomId: h.room.id, messageId: q.id, targets: [] })).rejects.toMatchObject({ code: "hidden" });
  expect(JSON.stringify(await exportChat(h.app, h.room.id))).not.toContain(q.text);
  const copy = await duplicateChat(h.app, h.room.id, { ...askCopy, folder: "new", name: `${q.text} (copy)` });
  const { xchat } = h.app;
  const caller = xchat.selfCaller();
  expect(JSON.stringify(xchat.listChats(caller))).not.toContain(q.text);
  expect(JSON.stringify(xchat.read(caller, copy.id))).not.toContain(q.text);
  expect(JSON.stringify(xchat.read(caller, h.room.id))).not.toContain(q.text);
  expect(() => xchat.read(caller, h.room.id, { seq: h.store.messageSeq(q.id) })).toThrow(/keeps message/);
  const member = h.app.chats.member(copy.id)!;
  const kept = h.engine.keptFrom(copy, member);
  const copied = h.store.hiddenMessages(copy.id);
  expect(copied).toHaveLength(2);
  expect(copied.every(kept)).toBe(true);
  expect(h.store.getMemberSession(member.id).handoff).not.toContain(q.text);
});

test("hiding a copied question before the copy's first reply redacts its prewritten handoff too", async () => {
  const h = setup();
  h.replies.push(() => ({ ok: true, text: "PRIVATE answer" }));
  await h.ask("PRIVATE question");
  await h.ask("Public part");
  const copy = await duplicateChat(h.app, h.room.id, askCopy);
  const member = h.app.chats.member(copy.id)!;
  const q = h.store.listMessages(copy.id).find((m) => m.text === "PRIVATE question")!;
  expect(h.store.getMemberSession(member.id).handoff).toContain("PRIVATE answer");
  expect(h.hide(q.id).messages).toHaveLength(2);
  h.engine.postHumanMessage(copy.id, "Continue", "Phone");
  await h.engine.whenIdle();
  expect(text(h)).not.toContain("PRIVATE");
  expect(text(h)).toContain("Public part");
});

test("hidden group messages are omitted from another member's next prompt and counted if already read", async () => {
  const h = setup();
  const group = h.app.chats.createGroup({ answers: "lead", members: [{ provider: "codex" }, { provider: "claude" }] });
  h.replies.push(() => ({ ok: true, text: "PRIVATE reply" }));
  const send = async (text: string) => {
    const m = h.engine.postHumanMessage(group.id, text, "Phone");
    await h.engine.whenIdle();
    return m;
  };
  const q = await send("@codex PRIVATE question");
  const read = await send("@codex Another question");
  expect(h.hide(q.id).knows).toEqual([]);
  await send("@claude Next task");
  expect(h.calls.at(-1)?.ctx.member.provider).toBe("claude");
  expect(text(h)).not.toContain("PRIVATE");
  expect(text(h)).toContain("Another question");
  expect(h.hide(read.id).knows).toEqual(["@claude (Claude Code)"]);
});

test("invalid hide requests leave the transcript unchanged", async () => {
  const h = setup();
  const q = await h.ask("Public");
  expect(() => hideMessage(h.app, q.id, { hidden: "false" })).toThrow(/whether to hide/);
  expect(() => h.hide("not-a-message")).toThrow(/isn't in this chat/);
  await h.change();
  const notice = h.store.listMessages(h.room.id).find((m) => m.authorKind === "system")!;
  expect(() => h.hide(notice.id)).toThrow(/Only a message/);
  expect(h.store.hiddenMessages(h.room.id)).toEqual([]);
});

/** The turn that answered a message. */
const turnOf = (h: Hub, messageId: string) => h.store.turnsFor(messageId)[0].id;
/** Work an agent still has going in the background, begun just now. */
const running = (h: Hub, command: string) => {
  const tasks = (h.engine as unknown as { tasks: Map<string, { roomId: string; tasks: unknown[] }> }).tasks;
  tasks.set(h.id, { roomId: h.room.id, tasks: [...(tasks.get(h.id)?.tasks ?? []), { id: command, kind: "local_bash", description: command, background: true, status: "running", startedAt: Date.now(), endedAt: null }] });
};

test("a late helper report from a hidden turn is not passed on by a switch or restart", async () => {
  const h = setup();
  const q = await h.ask("PRIVATE work");
  const task = h.store.listTurns(h.room.id)[0];
  await h.ask("Public work");
  h.hide(q.id);
  h.engine.carry(h.id, "PRIVATE queued result", { of: [task.id] });
  h.store.kvSet("helpers.kept", JSON.stringify({ lost: { roomId: h.room.id, memberId: h.id, turnId: task.id, state: "done", name: "PRIVATE task", report: "PRIVATE delayed result" } }));
  await h.change();
  h.app.helpers.restore();
  await h.engine.whenIdle();
  expect(h.calls).toHaveLength(2);
  await h.ask("Next");
  expect(text(h)).not.toContain("PRIVATE");
  expect(text(h)).toContain("Public work");
});

test("something hidden keeps back only the reports and ended work that came from it, and the next agent is told so", async () => {
  const h = setup();
  const hidden = await h.ask("PRIVATE work");
  running(h, "PRIVATE command");
  await Bun.sleep(2);
  const open = await h.ask("Public work");
  running(h, "npm run dev");
  h.hide(hidden.id);
  h.engine.carry(h.id, "PRIVATE report", { of: [turnOf(h, hidden.id)] });
  h.engine.carry(h.id, "All 40 importer tests pass.", { of: [turnOf(h, open.id)] });
  await h.change();
  await h.ask("Next");
  const note = h.calls.at(-1)!.input.systemNote!;
  expect(text(h)).not.toContain("PRIVATE");
  expect(note).toContain("- This was waiting for Codex's next reply, and nobody has done anything with it yet: All 40 importer tests pass.\n");
  expect(note).toContain('- Codex still had this going, and it ended with the switch: the command "npm run dev". Start it again if it\'s still needed.');
  expect(note).toContain("- Left out here, because it may quote what the user keeps from other models or took back: a report that was waiting for Codex's next reply and something that was still going and ended with the switch.");
  // What the last agent was to keep to itself says nothing to this one.
  expect(note).not.toContain("You may use it");
});

test("another model doesn't get a conversation with something hidden in it, also when another agent was writing as that was said", async () => {
  // Straight from it, or back from another agent.
  for (const between of [false, true]) {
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
    const q = await say("@codex PRIVATE plan");
    written({ ok: true, text: "The notes are ready." });
    await h.engine.whenIdle();
    if (between) await h.app.switches.switch(codex, { provider: "claude" });
    h.hide(q.id);
    await h.app.switches.switch(codex, { provider: "codex", model: "gpt-b" });
    expect(h.store.getMemberSession(codex).threadId).toBeUndefined();
  }
});

test("a report that waits for the next agent stays out when what it came from is hidden before it's read", async () => {
  const h = setup();
  const hidden = await h.ask("PRIVATE work");
  const open = await h.ask("Public work");
  await h.change();
  h.engine.carry(h.id, "PRIVATE report", { of: [turnOf(h, hidden.id)] });
  h.engine.carry(h.id, "All 40 importer tests pass.", { of: [turnOf(h, open.id)] });
  h.hide(hidden.id);
  await h.ask("Next");
  expect(text(h)).not.toContain("PRIVATE");
  expect(h.calls.at(-1)!.input.prompt).toBe("All 40 importer tests pass.\n\n(A report that was waiting for you is left out here: the user keeps what it's about from other models.)\n\nNext");
});

test("a report kept by an older version, which doesn't say what it came from, stays out only while something is hidden", async () => {
  for (const hidden of [true, false]) {
    const h = setup();
    const q = await h.ask("Some work");
    await h.change();
    if (hidden) h.hide(q.id);
    const session = h.session();
    h.store.setMemberSession(h.id, { ...session, takeovers: [{ ...(session.takeovers as object[])[0], left: "Report of an older version", lost: 'the command "npm test"' }] });
    await h.ask("Next");
    const note = h.calls.at(-1)!.input.systemNote!;
    expect(note.includes("nobody has done anything with it yet: Report of an older version")).toBe(!hidden);
    expect(note.includes('it ended with the switch: the command "npm test".')).toBe(!hidden);
    expect(note.includes("Left out here, because it may quote what the user keeps from other models")).toBe(hidden);
  }
});

test("a group lead change cannot make an earlier hidden question or answer available to the new lead", async () => {
  const h = setup();
  const group = h.app.chats.createGroup({ answers: "lead", members: [{ provider: "codex" }, { provider: "claude" }] });
  const [oldLead, newLead] = h.store.listMembers(group.id);
  const q = h.engine.postHumanMessage(group.id, "PRIVATE question", "Phone");
  await h.engine.whenIdle();
  h.app.updateRoom(group.id, { leadMemberId: newLead.id });
  const hidden = h.hide(q.id);
  expect(hidden.messages).toHaveLength(2);
  expect(hidden.messages[0].hiddenFor).toEqual([oldLead.id]);
  h.engine.postHumanMessage(group.id, "Next task", "Phone");
  await h.engine.whenIdle();
  expect(h.calls.at(-1)?.ctx.member.id).toBe(newLead.id);
  expect(text(h)).not.toContain("PRIVATE");
});

test("a hidden answer to a Codex question stays out of the decisions section too", async () => {
  const h = setup();
  h.replies.push((sink) => {
    sink.askLater?.("Choose a label", [{ id: "label", header: "", question: "Choose a label", options: [], multiSelect: false, allowOther: true }]);
    return { ok: true, text: "Please choose a label" };
  });
  await h.ask("Plan the project");
  const [a] = h.store.listPendingApprovals();
  h.engine.decideApproval(a.id, "approve", "Phone", { label: ["PRIVATE name"] });
  await h.engine.whenIdle();
  const answer = h.store.listMessages(h.room.id).find((m) => m.text.includes("PRIVATE name"))!;
  h.hide(answer.id);
  await h.change();
  await h.ask("Continue");
  expect(text(h)).not.toContain("PRIVATE");
  expect(record(h)).not.toContain("PRIVATE");
});

test("showing a copied prompt leaves an independently hidden answer private", async () => {
  const h = setup();
  h.replies.push(() => ({ ok: true, text: "PRIVATE answer" }));
  const q = await h.ask("Public question");
  h.hide(h.store.listMessages(h.room.id).at(-1)!.id);
  h.hide(q.id);
  const copy = await duplicateChat(h.app, h.room.id, askCopy);
  const [prompt] = h.store.hiddenMessages(copy.id);
  show(h, prompt.id);
  expect(h.store.hiddenMessages(copy.id).map((m) => m.text)).toEqual(["PRIVATE answer"]);
  const handoff = h.store.getMemberSession(h.app.chats.member(copy.id)!.id).handoff;
  expect(handoff).toContain("Public question");
  expect(handoff).not.toContain("PRIVATE");
});
