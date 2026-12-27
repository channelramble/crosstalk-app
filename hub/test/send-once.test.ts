// A message the app sends again because the machine's answer got lost on its way: the chat has it once (Message.sendId).
// Nothing here runs an agent: a stand-in takes the messages and never finishes its reply.
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@crosstalk/shared";
import type { EngineDeps } from "../src/engine/engine";
import { App } from "../src/app";
import { startServer } from "../src/server";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function hub(dir: string) {
  const app = new App({ dbPath: join(dir, "hub.db"), config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
  const deps = (app.engine as unknown as { deps: EngineDeps }).deps;
  const prompts: string[] = [];
  let end = () => {};
  deps.createDriver = (ctx) => ({
    provider: ctx.member.provider,
    runTurn: (input) => {
      prompts.push(input.prompt);
      return new Promise((done) => (end = () => done({ ok: false, error: "stopped" })));
    },
    interrupt: async () => end(),
    dispose: async () => end(),
  });
  deps.agentEnv = () => ({});
  deps.resolveBin = () => "";
  deps.endpointFor = () => null;
  deps.turnNotice = () => null;
  app.storage.check = async () => {};
  const server = startServer(app);
  return {
    app,
    prompts,
    send: async (token: string, room: string, body: { id?: unknown; text: string; attachments?: string[] }) => {
      const r = await fetch(`http://127.0.0.1:${server.port}/api/rooms/${room}/messages`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: r.status, message: (await r.json()) as Message };
    },
    stop: async () => {
      server.stop(true);
      await app.shutdown();
    },
  };
}

test("a message sent again with its own id is in the chat once: while it's answered, while it waits its turn, and after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-send-once-"));
  dirs.push(dir);
  let h = hub(dir);
  const { token } = (await h.app.auth.pair((await h.app.auth.createPairingCode()).code, "iPhone", "Web"))!;
  const chat = h.app.chats.create({ provider: "claude", cwd: dir, name: "Release" }).id;
  const other = h.app.chats.create({ provider: "claude", cwd: dir, name: "Site" }).id;
  const said = (room = chat) => h.app.store.listMessages(room).filter((m) => m.authorKind === "human").map((m) => m.text);
  const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
  try {
    expect(h.app.hubInfo().sendIds).toBe(true);
    // Twice at the same time, and once more: the same message each time, and the agent gets it once.
    const [a, b] = await Promise.all([1, 2].map(() => h.send(token, chat, { id: first, text: "Run the tests" })));
    const again = await h.send(token, chat, { id: first, text: "Run the tests" });
    expect(a.message).toMatchObject({ text: "Run the tests", sendId: first, authorKind: "human" });
    expect([a.status, b.status, again.status]).toEqual([200, 200, 200]);
    expect([b.message.id, again.message.id]).toEqual([a.message.id, a.message.id]);
    expect(said()).toEqual(["Run the tests"]);
    // One that waits for the running reply to end.
    const waiting = (await h.send(token, chat, { id: second, text: "Then deploy" })).message;
    expect((await h.send(token, chat, { id: second, text: "Then deploy" })).message.id).toBe(waiting.id);
    expect(h.app.store.listTurns(chat).map((t) => [t.triggerMessageId, t.status]).sort()).toEqual([[a.message.id, "running"], [waiting.id, "queued"]].sort());
    expect(h.prompts).toHaveLength(1);
    // The id is the send's, not the words': the same words again are another message, and so is the id in another chat.
    expect((await h.send(token, chat, { id: crypto.randomUUID(), text: "Then deploy" })).message.id).not.toBe(waiting.id);
    expect((await h.send(token, other, { id: first, text: "Run the tests" })).message.id).not.toBe(a.message.id);
    expect(said(other)).toEqual(["Run the tests"]);

    await h.stop();
    h = hub(dir);
    expect((await h.send(token, chat, { id: second, text: "Then deploy" })).message.id).toBe(waiting.id);
    expect(said()).toEqual(["Run the tests", "Then deploy", "Then deploy"]);
  } finally {
    await h.stop();
  }
});

test("an app that sends no id, or an odd one, sends as before; and a database from before the ids takes them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-send-plain-"));
  dirs.push(dir);
  let h = hub(dir);
  const { token } = (await h.app.auth.pair((await h.app.auth.createPairingCode()).code, "iPhone", "Web"))!;
  const chat = h.app.chats.create({ provider: "claude", cwd: dir, name: "Release" }).id;
  try {
    for (const id of [undefined, 5, "", "a b", "x".repeat(200)]) {
      const { status, message } = await h.send(token, chat, { id, text: "Hello" });
      expect([status, message.text, message.sendId]).toEqual([200, "Hello", undefined]);
    }
    expect(h.app.store.listMessages(chat).filter((m) => m.authorKind === "human")).toHaveLength(5);

    await h.stop();
    const older = new Database(join(dir, "hub.db"));
    older.exec("DROP INDEX messages_send");
    older.exec("ALTER TABLE messages DROP COLUMN send_id");
    older.close();
    h = hub(dir);
    expect(h.app.store.listMessages(chat).filter((m) => m.authorKind === "human")).toHaveLength(5);
    const id = crypto.randomUUID();
    const sent = (await h.send(token, chat, { id, text: "Hello again" })).message;
    expect((await h.send(token, chat, { id, text: "Hello again" })).message.id).toBe(sent.id);
    expect(h.app.store.listMessages(chat).filter((m) => m.text === "Hello again")).toHaveLength(1);
  } finally {
    await h.stop();
  }
});
