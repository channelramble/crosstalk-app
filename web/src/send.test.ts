// A message from the tap on Send until its machine has it (send.ts), through the app's own store and with a hub that answers late,
// refuses, or takes a message and is never heard: its chat left meanwhile, other words typed, this page closed and opened again.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@crosstalk/shared";
import type { Outgoing } from "./drafts";

const originals = new Map<string, PropertyDescriptor | undefined>();
function replace(key: string, value: unknown) {
  if (!originals.has(key)) originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
  for (const [key, desc] of originals) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else Reflect.deleteProperty(globalThis, key);
  }
  originals.clear();
});

class Socket {
  static OPEN = 1;
  static current: Socket;
  readyState = 1;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor() {
    Socket.current = this;
    queueMicrotask(() => this.onopen?.());
  }
  send() {}
  close() {
    this.readyState = 3;
  }
  message(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
}

const until = async (what: () => unknown) => {
  for (let i = 0; i < 400 && !what(); i++) await Bun.sleep(5);
  expect(what()).toBeTruthy();
};
function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { release, wait };
}

const CODEX = { target: { provider: "codex", account: "default", model: "gpt-5.5", effort: null }, label: "Codex · GPT-5.5", sub: "Plan", handle: "codex", paid: "no", local: false, available: true, why: null, typicalCostUsd: null };
type Sent = { id: string; text: string; attachments?: string[] };

let machines = 0;
/** The app with one machine ("Mac mini") and a chat on it, "Fix the login page". `kept`: what an earlier page was sending there (`got`: the machine has it). */
async function app({ sendIds = true, kept, got = false }: { sendIds?: boolean; kept?: Partial<Outgoing>; got?: boolean } = {}) {
  const base = `http://mac-${++machines}`;
  const id = JSON.stringify([base, "chat"]);
  const stored: Record<string, string> = kept ? { [`crosstalk.sending.${id}`]: JSON.stringify({ id: "send-0001", text: "Deploy it", at: Date.now(), chat: "Fix the login page", step: "send", attachments: [], ...kept }) } : {};
  replace("localStorage", Object.defineProperties(stored, {
    getItem: { value: (k: string) => stored[k] ?? null },
    setItem: { value: (k: string, v: string) => void (stored[k] = v) },
    removeItem: { value: (k: string) => void delete stored[k] },
  }));
  replace("WebSocket", Socket);
  replace("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  replace("window", new EventTarget());
  replace("location", { origin: "http://localhost", href: "http://localhost/", hash: "" });
  replace("navigator", { userAgent: "test" });
  const room = { id: "chat", name: "Fix the login page", createdAt: 1, updatedAt: 1, chat: { provider: "claude" } };
  const messages: Partial<Message>[] = [{ id: "first", roomId: "chat", authorKind: "human", text: "Hello", status: "done", createdAt: 5 }];
  if (got) messages.push({ id: "second", roomId: "chat", authorKind: "human", text: "Deploy it", status: "done", createdAt: 6, sendId: "send-0001" });
  const hub = {
    messages,
    posts: [] as Sent[],
    asks: [] as { note?: string; messageId: string }[],
    /** Takes a message as a hub does: one it has already is only answered. */
    take(body: Sent) {
      const here = messages.find((m) => m.sendId && m.sendId === body.id);
      if (here) return here;
      const made = { id: `m-${messages.length}`, roomId: "chat", authorKind: "human" as const, text: body.text, status: "done" as const, createdAt: Date.now(), ...(sendIds ? { sendId: body.id } : {}) };
      messages.push(made);
      return made;
    },
    post: async (body: Sent): Promise<Response> => Response.json(hub.take(body)),
    ask: async (): Promise<Response> => Response.json([]),
    list: async (): Promise<Response> => Response.json({ choices: [CODEX], machines: [] }),
  };
  replace("fetch", async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === "/api/state") return Response.json({ hub: { id: "h", name: "Mac mini", ...(sendIds ? { sendIds } : {}) }, device: { id: "d", name: "Phone" }, rooms: [room], members: [{ id: "agent", roomId: "chat", provider: "claude", handle: "claude", config: {} }], approvals: [], usage: [], providers: [], accounts: [{ provider: "codex", id: "default", label: "Codex" }], storage: null, roomActivity: {} });
    if (path.endsWith("/history")) return Response.json({ room, messages, turns: [], activities: [], approvals: [], hasMore: false, totals: null });
    if (path.endsWith("/messages")) return hub.posts.push(body), hub.post(body);
    if (path === "/api/asks/targets") return hub.list();
    if (path === "/api/asks") return hub.asks.push(body), hub.ask();
    return Response.json([]);
  });
  // Loaded only now: the app's store listens on the page from the start.
  const { hubStore, useStore } = await import("./store");
  const { deskFor } = await import("./jobs");
  const drafts = await import("./drafts");
  const send = await import("./send");
  useStore.setState({ toasts: [] });
  const added = useStore.getState().addMachine({ baseUrl: base, token: "t", deviceName: "Phone" });
  if (kept) send.resumeSends();
  await added;
  opened.push(() => useStore.getState().removeMachine(base));
  return {
    id, base, hub, stored, send, drafts,
    desk: () => deskFor(id),
    store: () => hubStore(base)!,
    load: () => hubStore(base)!.getState().loadHistory("chat"),
    notices: () => useStore.getState().toasts.map((t) => t.text),
    notice: () => useStore.getState().toasts[0],
    /** The chat's message box, with something typed in it. */
    box(words = "") {
      const box = { words, refusals: [] as string[], draw() {}, text: () => box.words, write: (v: string) => void (box.words = v), refused: (p: { text: string }) => void box.refusals.push(p.text) };
      deskFor(id).box = box;
      return box;
    },
  };
}
const CHAT = { kind: "chat" } as const;
const WAIT = { kind: "wait" } as const;

test("words that name someone are asked once the machine has said who can be, though their chat was left meanwhile", async () => {
  const a = await app();
  const held = gate();
  a.hub.list = async () => (await held.wait, Response.json({ choices: [CODEX], machines: [] }));
  const went = a.send.deliver(a.id, "@codex is this right?", WAIT);
  expect(a.desk().sending).toBe("Checking who you can ask…");
  // One at a time.
  expect(await a.send.deliver(a.id, "Something else", CHAT)).toBe(false);
  held.release();
  expect(await went).toBe(true);
  expect(a.hub.asks).toMatchObject([{ messageId: "first", note: "is this right?" }]);
  expect(a.hub.posts).toEqual([]);
  expect(a.notices()).toEqual([]);
  expect(a.desk().sending).toBeNull();
  // A name nobody has is text: the chat's own agent gets it.
  a.hub.list = async () => Response.json({ choices: [], machines: [] });
  expect(await a.send.deliver(a.id, "@codex is this right?", WAIT)).toBe(true);
  expect(a.hub.posts).toMatchObject([{ text: "@codex is this right?" }]);
  expect(Object.keys(a.stored).filter((k) => k.includes("draft") || k.includes("sending"))).toEqual([]);
});

test("who can be asked couldn't be checked: nothing goes, and the words are back", async () => {
  const a = await app();
  a.hub.list = async () => Response.json({ error: "Not now." }, { status: 500 });
  const box = a.box();
  expect(await a.send.deliver(a.id, "@codex is this right?", WAIT)).toBe(false);
  // The box says so itself.
  expect(box.words).toBe("@codex is this right?");
  expect(a.notices()).toEqual([]);
  // Left meanwhile: a notice does, and Open leads to it.
  a.desk().box = null;
  expect(await a.send.deliver(a.id, "@codex is this right?", WAIT)).toBe(false);
  expect(a.notices()).toEqual(["Your message in “Fix the login page” wasn't sent. Couldn't check who you can ask. Its words are waiting in that chat's message box."]);
  expect(a.notice().action?.label).toBe("Open");
  expect(a.drafts.readDraft(a.id)).toBe("@codex is this right?");
  expect([a.hub.posts, a.hub.asks]).toEqual([[], []]);
});

test("a message that can't go comes back above what was typed since, and the notice says where", async () => {
  const a = await app();
  a.hub.post = async () => Response.json({ error: "The disk is full." }, { status: 507 });
  const box = a.box();
  const went = a.send.deliver(a.id, "First message. ", CHAT);
  box.words = "And one more thing";
  expect(await went).toBe(false);
  expect(box.words).toBe("First message.\n\nAnd one more thing");
  expect(a.drafts.readDraft(a.id)).toBe(box.words);
  expect(a.notices()).toEqual(["Your message in “Fix the login page” wasn't sent. The disk is full. Its words are back in the message box, above what you typed since."]);
  // Nothing typed since, and the chat left: they're its draft.
  a.desk().box = null;
  a.drafts.writeDraft(a.id, "");
  expect(await a.send.deliver(a.id, "First message.", CHAT)).toBe(false);
  expect(a.drafts.readDraft(a.id)).toBe("First message.");
  expect(a.notices()[1]).toBe("Your message in “Fix the login page” wasn't sent. The disk is full. Its words are waiting in that chat's message box.");
});

test("an attachment that can't go up keeps its message back, with everything it had", async () => {
  const a = await app();
  const box = a.box();
  const held = gate();
  const photo = { id: "photo", file: new File(["x"], "error.png"), upload: undefined as { filename: string } | undefined };
  a.desk().files = [photo as never];
  a.desk().jobs.run("photo", async () => (await held.wait, Promise.reject(new Error("The upload was interrupted."))));
  const went = a.send.deliver(a.id, "Here is the photo", CHAT);
  expect(a.desk().sending).toBe("Finishing uploads…");
  box.words = "Also";
  held.release();
  expect(await went).toBe(false);
  expect(a.hub.posts).toEqual([]);
  expect(box.words).toBe("Here is the photo\n\nAlso");
  expect(a.desk().files).toHaveLength(1);
  expect(a.notices()).toEqual(["Your message in “Fix the login page” wasn't sent. An attachment didn't upload. Retry it or remove it, then send. Its words and attachments are back in the message box, above what you typed since."]);
  // Up after all: it goes with the message, and leaves the box.
  a.desk().jobs.run("photo", async () => ((photo.upload = { filename: "error.png" }), "error.png"));
  expect(await a.send.deliver(a.id, box.words, CHAT)).toBe(true);
  expect(a.hub.posts).toMatchObject([{ text: "Here is the photo\n\nAlso", attachments: ["error.png"] }]);
  expect(a.desk().files).toEqual([]);
});

test("an answer that gets lost: the message is sent again as the same one, and is there once", async () => {
  const a = await app();
  await a.load();
  let lost = 1;
  a.hub.post = async (body) => {
    const saved = a.hub.take(body);
    if (lost-- > 0) throw new TypeError("network");
    return Response.json(saved);
  };
  expect(await a.send.deliver(a.id, "Deploy it", CHAT)).toBe(true);
  expect(a.hub.posts).toHaveLength(2);
  expect(a.hub.posts[0]).toEqual(a.hub.posts[1]);
  expect(a.store().getState().roomData.chat.messages.map((m) => m.text)).toEqual(["Hello", "Deploy it"]);
  expect(a.notices()).toEqual([]);

  // The chat shows it before its answer comes: it went, whatever happens to the answer.
  a.hub.post = async (body) => {
    Socket.current.message({ t: "message", message: a.hub.take(body) });
    return new Promise<Response>(() => {});
  };
  expect(await a.send.deliver(a.id, "And restart it", CHAT)).toBe(true);
});

test("no answer at all: the words come back, go again as the same message, and leave the box if the machine had them", async () => {
  const a = await app({ sendIds: false });
  await a.load();
  const box = a.box();
  a.hub.post = async () => Promise.reject(new TypeError("network"));
  expect(await a.send.deliver(a.id, "Deploy it", CHAT)).toBe(false);
  // A machine that doesn't know a message by its id isn't sent it twice.
  expect(a.hub.posts).toHaveLength(1);
  expect(a.notices()[0]).toStartWith("Your message in “Fix the login page” wasn't sent. Can't reach the machine.");
  expect(box.words).toBe("Deploy it");
  expect(await a.send.deliver(a.id, "Deploy it", CHAT)).toBe(false);
  expect(a.hub.posts[1].id).toBe(a.hub.posts[0].id);
  // Changed, it's another message.
  expect(await a.send.deliver(a.id, "Deploy it now", CHAT)).toBe(false);
  expect(a.hub.posts[2].id).not.toBe(a.hub.posts[0].id);

  box.words = "Deploy it now\n\nThen restart it";
  a.send.sentAfterAll(a.id, [{ sendId: "another-one" } as Message]);
  expect(box.words).toBe("Deploy it now\n\nThen restart it");
  a.send.sentAfterAll(a.id, [{ sendId: a.hub.posts[2].id } as Message]);
  expect(box.words).toBe("Then restart it");
  expect(a.drafts.readDraft(a.id)).toBe("Then restart it");
});

test("someone who can't be asked: the box says why, and has the words", async () => {
  const a = await app();
  const box = a.box();
  a.hub.ask = async () => Response.json({ error: "Codex reached its limit.", code: "budget" }, { status: 409 });
  const plan = { kind: "ask", messageId: "first", targets: [CODEX.target as never], note: "is this right?" } as const;
  expect(await a.send.deliver(a.id, "@codex is this right?", plan)).toBe(false);
  expect(box.refusals).toEqual(["Codex reached its limit."]);
  expect(box.words).toBe("@codex is this right?");
  expect(a.notices()).toEqual([]);
});

test("the page closed while a message was going: opened again, it goes once", async () => {
  // The machine never got it.
  const a = await app({ kept: { text: "Deploy it ", attachments: ["error.png"] } });
  await until(() => !a.stored[`crosstalk.sending.${a.id}`]);
  expect(a.hub.posts).toEqual([{ id: "send-0001", text: "Deploy it", attachments: ["error.png"] }]);
  // Who it names was still being looked up.
  const b = await app({ kept: { text: "@codex is this right?", step: "check" } });
  await until(() => !b.stored[`crosstalk.sending.${b.id}`]);
  expect(b.hub.asks).toMatchObject([{ messageId: "first", note: "is this right?" }]);
  expect(b.hub.posts).toEqual([]);
  expect(b.notices()).toEqual([]);
});

test("the page closed while a message was going, too long ago: it's looked for in the chat, and its words come back if it isn't there", async () => {
  const old = Date.now() - 60 * 60_000;
  const a = await app({ kept: { at: old } });
  await until(() => a.notices().length);
  expect(a.notices()).toEqual(["Your message in “Fix the login page” may not have been sent. Crosstalk was closed before the machine answered. Look in the chat before you send it again. Its words are waiting in that chat's message box."]);
  expect(a.drafts.readDraft(a.id)).toBe("Deploy it");
  expect(a.hub.posts).toEqual([]);
  // It's there.
  const c = await app({ kept: { at: old }, got: true });
  await until(() => !c.stored[`crosstalk.sending.${c.id}`]);
  expect([c.notices(), c.hub.posts, c.drafts.readDraft(c.id)]).toEqual([[], [], ""]);
  // Its photo was still going up: it never went, and the photo is gone with the page.
  const b = await app({ kept: { attachments: null } });
  await until(() => b.notices().length);
  expect(b.notices()).toEqual(["Your message in “Fix the login page” wasn't sent. Crosstalk was closed before it could go. Its words are waiting in that chat's message box. Its attachments have to be added again."]);
  expect(b.hub.posts).toEqual([]);
});
