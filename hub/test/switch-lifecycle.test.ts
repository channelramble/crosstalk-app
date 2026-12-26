import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { recordPath } from "../src/takeoverRecord";
import type { TurnResult } from "../src/agents/driver";
import { pendingTakeover, takeoversOf } from "../src/engine/takeovers";
import { closeHubs, setup } from "./switch-fixture";

afterEach(closeHubs);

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
  h.replies.push(() => ({ ok: false, error: "Over limit", limit: { kind: "usage", label: "Weekly", resetsAt: Date.now() + 600_000, source: "text" } }));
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
  h.calls[0].sink.saveSession({ threadId: "late" });
  expect(h.session().threadId).toBeUndefined();
  expect(h.store.parkedSessions(h.id)[0]?.session.threadId).toBe("thread-1");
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
  h.replies.push((sink, input) => {
    fallback.push(input.forNew?.() ?? "");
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

test("a long chat keeps recent context and searchable older work, without reasoning in either form", async () => {
  const h = setup();
  h.replies.push((sink) => {
    sink.taken?.();
    sink.activity({ kind: "thinking", title: "Thinking", detail: "Internal draft excerpt", status: "done" });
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
  expect(record).not.toContain("Internal draft excerpt");
  expect(note).not.toContain("Internal draft excerpt");
});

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
