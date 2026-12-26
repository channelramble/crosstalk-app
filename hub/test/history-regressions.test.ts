import { afterEach, expect, test } from "bun:test";
import { duplicateChat, exportChat } from "../src/duplicate";
import { hideMessage } from "../src/hide";
import { closeHubs, setup } from "./switch-fixture";

afterEach(closeHubs);

test("hiding a prompt in a copied group hides the actual reply, even when someone other than the lead answered", async () => {
  const h = setup();
  const group = h.app.chats.createGroup({ answers: "lead", members: [{ provider: "codex" }, { provider: "claude" }] });
  const send = async (roomId: string, text: string) => {
    h.engine.postHumanMessage(roomId, text, "Phone");
    await h.engine.whenIdle();
  };
  h.replies.push(() => ({ ok: true, text: "PRIVATE answer" }));
  await send(group.id, "@claude PRIVATE question");
  const copy = await duplicateChat(h.app, group.id, { group: true, folder: "same" });
  const prompt = h.store.listMessages(copy.id).find((m) => m.authorKind === "human")!;
  const hidden = h.hide(prompt.id);
  await send(copy.id, "@codex Public task");
  expect(JSON.stringify(h.calls.at(-1)!.input)).not.toContain("PRIVATE");
  expect(hidden.messages.map((m) => m.text)).toEqual([prompt.text, "PRIVATE answer"]);
  expect(JSON.stringify(await exportChat(h.app, copy.id))).not.toContain("PRIVATE");
  expect(h.store.hiddenMessages(group.id)).toHaveLength(0);
  const shown = hideMessage(h.app, prompt.id, { hidden: false });
  expect(shown.messages.map((m) => m.text)).toEqual([prompt.text, "PRIVATE answer"]);
});

test("rewinding before a switch leaves reports about removed work out of the rebuilt handoff", async () => {
  const h = setup();
  await h.ask("Keep this part");
  const old = await h.ask("Outdated task");
  h.engine.carry(h.id, "Report on Outdated task");
  await h.change();
  await h.ask("Continue");
  expect(h.calls.at(-1)?.input.systemNote).toContain("Report on Outdated task");
  await h.engine.reviseMessage(old.id, "New task", "Phone");
  await h.engine.whenIdle();
  expect(h.calls.at(-1)?.input.prompt).toBe("New task");
  expect(h.calls.at(-1)?.input.systemNote).toContain("Keep this part");
  expect(h.calls.at(-1)?.input.systemNote).not.toContain("Outdated task");
});

test("copied group prompts sent together keep their shared reply separate from later live work", async () => {
  const h = setup();
  const group = h.app.chats.createGroup({ answers: "lead", members: [{ provider: "codex" }, { provider: "claude" }] });
  const now = Date.now();
  h.store.insertMessage({
    id: "queued", roomId: group.id, authorKind: "human", memberId: null, authorName: "Phone",
    text: "First question", mentions: [], turnId: null, status: "done", createdAt: now, updatedAt: now,
  });
  h.replies.push(() => ({ ok: true, text: "Shared reply" }));
  h.engine.postHumanMessage(group.id, "@claude Further details", "Phone");
  await h.engine.whenIdle();
  h.store.insertMessage({
    id: "unanswered", roomId: group.id, authorKind: "human", memberId: null, authorName: "Phone",
    text: "Not yet answered", mentions: [], turnId: null, status: "done", createdAt: Date.now(), updatedAt: Date.now(),
  });
  const copy = await duplicateChat(h.app, group.id, { group: true, folder: "same" });
  const prompts = h.store.listMessages(copy.id).filter((m) => m.authorKind === "human");
  expect(prompts.map((m) => m.text)).toEqual(["First question", "@claude Further details"]);
  h.replies.push(() => ({ ok: true, text: "Public reply" }));
  const live = h.engine.postHumanMessage(copy.id, "@codex Public task", "Phone");
  await h.engine.whenIdle();
  for (const m of prompts) {
    const hidden = h.hide(m.id);
    expect(hidden.messages.map((x) => x.text)).toEqual([m.text, "Shared reply"]);
    expect(hidden.messages.every((x) => x.hiddenFor?.length === 0)).toBe(true);
    expect((await exportChat(h.app, copy.id)).messages.map((x) => x.text)).toContain("Public reply");
    hideMessage(h.app, m.id, { hidden: false });
  }
  const hidden = h.hide(live.id);
  expect(hidden.messages.map((x) => x.text)).toEqual([live.text, "Public reply"]);
  expect(hidden.messages[0].hiddenFor).toEqual([copy.leadMemberId!]);
});

test("a shared reply stays private until the last hidden prompt is shown, in either order", async () => {
  for (const reverse of [false, true]) {
    const h = setup();
    const now = Date.now();
    const first = "first-detail";
    h.store.insertMessage({
      id: first, roomId: h.room.id, authorKind: "human", memberId: null, authorName: "Phone",
      text: "Add a field", mentions: [], turnId: null, status: "done", createdAt: now, updatedAt: now,
    });
    h.replies.push(() => ({ ok: true, text: "Shared answer" }));
    const second = await h.ask("Make it optional");
    const answer = h.store.listMessages(h.room.id).at(-1)!;
    const order = [first, second.id];
    h.hide(first);
    h.hide(second.id);
    if (reverse) order.reverse();
    hideMessage(h.app, order[0], { hidden: false });
    expect(h.store.getMessage(answer.id)?.hiddenAt).toBeTruthy();
    expect(JSON.stringify(await exportChat(h.app, h.room.id))).not.toContain("Shared answer");
    const shown = hideMessage(h.app, order[1], { hidden: false });
    expect(shown.messages.map((x) => x.id)).toEqual([order[1], answer.id]);
    expect(h.store.hiddenMessages(h.room.id)).toHaveLength(0);
  }
});
