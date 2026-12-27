// A working socket and delayed HTTP replies, as when a phone returns to an open chat.
import { afterEach, expect, test } from "bun:test";

const originals = new Map<string, PropertyDescriptor | undefined>();
function replace(key: string, value: unknown) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, value });
}
afterEach(() => {
  for (const [key, desc] of originals) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else Reflect.deleteProperty(globalThis, key);
  }
  originals.clear();
});

class Socket {
  static OPEN = 1;
  static current: Socket;
  readyState = 0;
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor() { Socket.current = this; }
  send() {}
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  message(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
}

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { release, wait };
}

async function chat() {
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  replace("WebSocket", Socket);
  replace("document", doc);
  replace("window", new EventTarget());
  replace("location", { origin: "http://localhost", href: "http://localhost/" });
  replace("navigator", { userAgent: "test" });
  const room = { id: "chat", name: "Chat", updatedAt: 1 };
  const members = ["one", "two", "three"].map((id) => ({ id, roomId: room.id }));
  const state = { hub: {}, device: {}, rooms: [room], members, approvals: [], usage: [], providers: [], bookmarked: { old: 1, kept: 2 } };
  const history = { room, messages: [] as unknown[], turns: [] as unknown[], activities: [] as unknown[], approvals: [] as unknown[], hasMore: false, tasks: {} as Record<string, unknown[]> };
  const control = { states: 0, histories: 0, stateReply: Promise.resolve(), historyReply: Promise.resolve(), stepReply: Promise.resolve(), sendReply: Promise.resolve() };
  replace("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/messages")) {
      await control.sendReply;
      return Response.json({ id: "sent", roomId: room.id, text: "Draft", createdAt: 10 });
    }
    if (path === "/api/state") {
      control.states++;
      const made = JSON.stringify(state);
      await control.stateReply;
      return new Response(made);
    }
    if (path.endsWith("/history")) {
      control.histories++;
      const made = JSON.stringify(history);
      await control.historyReply;
      return new Response(made);
    }
    if (path === "/api/activities/step") {
      await control.stepReply;
      return new Response(JSON.stringify({ id: "step", roomId: "chat", turnId: "old", detail: "done" }));
    }
    return new Response("[]");
  });
  const { createHubStore } = await import("./hubStore");
  const store = createHubStore({ baseUrl: "http://hub", token: "test", deviceName: "Phone" }, {
    openRoomId: () => room.id, toast() {}, roomGone() {}, signedOut() {}, approval() {}, ptyData() {},
  });
  const started = store.getState().start();
  const socket = Socket.current;
  socket.open();
  await started;
  return { doc, socket, history, control, read: store.getState };
}

test("one long sleep with a healthy connection does one catch-up, even if the pong is late", async () => {
  const { doc, socket, control, read } = await chat();
  const now = Date.now;
  try {
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    Date.now = () => now() + 6 * 60_000;
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(read().syncing).toBe(true);
    // The phone already has its fresh state and chat by the time the socket answers.
    for (let i = 0; i < 100 && read().syncing; i++) await Bun.sleep(5);
    expect(read().syncing).toBe(false);
    socket.message({ t: "pong" });
    expect(control.states).toBe(2); // startup and wake
    expect(control.histories).toBe(2);
  } finally {
    Date.now = now;
    read().stop();
  }
});

test("a slow history cannot reverse a helper starting or finishing, but still repairs missed changes", async () => {
  const { socket, history, control, read } = await chat();
  const running = [{ id: "job", status: "running" }];
  const held = gate();
  try {
    history.tasks = { one: running, three: running };
    control.historyReply = held.wait;
    const loading = read().loadHistory("chat");
    socket.message({ t: "tasks", roomId: "chat", memberId: "one", tasks: [] });
    socket.message({ t: "tasks", roomId: "chat", memberId: "two", tasks: running });
    held.release();
    await loading;
    expect(read().tasks).toEqual({ one: [], two: running, three: running });
  } finally {
    held.release();
    read().stop();
  }
});

test("a rewind received during a history load keeps removed turns, steps and past requests out", async () => {
  const { socket, history, control, read } = await chat();
  const held = gate();
  try {
    for (const id of ["old", "kept"]) {
      history.messages.push({ id, roomId: "chat", turnId: id, status: "done" });
      history.turns.push({ id, roomId: "chat", replyMessageId: id, status: "error" });
      history.activities.push({ id, roomId: "chat", turnId: id });
      history.approvals.push({ id, roomId: "chat", turnId: id, status: "denied", decidedAt: 1 });
    }
    control.historyReply = held.wait;
    const loading = read().loadHistory("chat");
    socket.message({ t: "messages.removed", roomId: "chat", ids: ["old"] });
    socket.message({ t: "turns.removed", roomId: "chat", ids: ["old"] });
    held.release();
    await loading;
    const { messages, turns, activities } = read().roomData.chat;
    expect(messages.map((m) => m.id)).toEqual(["kept"]);
    expect(Object.keys(turns)).toEqual(["kept"]);
    expect(Object.keys(activities)).toEqual(["kept"]);
    expect(Object.keys(read().approvals)).toEqual(["kept"]);
  } finally {
    held.release();
    read().stop();
  }
});

test("a rewind received during a refresh keeps an unsent message out of bookmarks", async () => {
  const { socket, control, read } = await chat();
  const held = gate();
  try {
    control.stateReply = held.wait;
    const refresh = read().refresh({ missed: true });
    socket.message({ t: "messages.removed", roomId: "chat", ids: ["old"] });
    held.release();
    await refresh;
    expect(read().bookmarked).toEqual({ kept: 2 });
  } finally {
    held.release();
    read().stop();
  }
});

test("a step opened before a rewind cannot put its output back into the chat after it", async () => {
  const { socket, history, control, read } = await chat();
  const held = gate();
  try {
    history.activities.push({ id: "step", roomId: "chat", turnId: "old", detail: "do", detailLength: 4 });
    history.turns.push({ id: "old", roomId: "chat", status: "done" });
    await read().loadHistory("chat");
    control.stepReply = held.wait;
    const loading = read().loadActivity("step");
    socket.message({ t: "turns.removed", roomId: "chat", ids: ["old"] });
    held.release();
    await loading;
    expect(read().roomData.chat.activities).toEqual({});
  } finally {
    held.release();
    read().stop();
  }
});

test("a question put on hold during a history load stays on hold", async () => {
  const { socket, history, control, read } = await chat();
  const held = gate();
  const question = { id: "question", turnId: "turn", roomId: "chat", status: "pending", kind: "question", autoResolveAt: 42 };
  try {
    history.approvals.push(question);
    control.historyReply = held.wait;
    const loading = read().loadHistory("chat");
    socket.message({ t: "approval", approval: { ...question, autoResolveAt: null } });
    held.release();
    await loading;
    expect(read().approvals.question.autoResolveAt).toBeNull();
  } finally {
    held.release();
    read().stop();
  }
});

test("a refresh does not clear newer storage and memory warnings", async () => {
  const { socket, control, read } = await chat();
  const held = gate();
  try {
    control.stateReply = held.wait;
    const refresh = read().refresh({ missed: true });
    socket.message({ t: "storage", status: { low: true } });
    socket.message({ t: "memory", memory: { band: "full" } });
    held.release();
    await refresh;
    expect(read().storage?.low).toBe(true);
    expect(read().memory?.band).toBe("full");
  } finally {
    held.release();
    read().stop();
  }
});

test("a late Send fills in a lost event but never restores an unsent message", async () => {
  const { socket, control, read } = await chat();
  const hold = gate();
  try {
    await read().postMessage("chat", { id: "send-0001", text: "Draft" });
    const messages = () => read().roomData.chat.messages;
    expect(messages().map((m) => m.id)).toEqual(["sent"]);
    socket.message({ t: "messages.removed", roomId: "chat", ids: ["sent"] });
    control.sendReply = hold.wait;
    const sent = read().postMessage("chat", { id: "send-0002", text: "Draft" });
    socket.message({ t: "message", message: { id: "sent", roomId: "chat", text: "Draft" } });
    expect(messages()).toHaveLength(1);
    socket.message({ t: "messages.removed", roomId: "chat", ids: ["sent"] });
    hold.release();
    await sent;
    expect(messages()).toHaveLength(0);
  } finally {
    hold.release();
    read().stop();
  }
});
