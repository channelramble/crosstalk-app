import { expect, test } from "bun:test";

test("a hit on a second machine opens and loads its own copy of a chat, also when the first has the same id", async () => {
  const globals = new Map<string, PropertyDescriptor | undefined>();
  const replace = (name: string, value: unknown) => {
    globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, value });
  };
  let localCopy = true;
  const requested: string[] = [];
  const askCalls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  class Socket {
    static OPEN = 1;
    static current: Socket;
    readyState = 0;
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    constructor() { Socket.current = this; }
    send() {}
    open() { this.readyState = 1; this.onopen?.(); }
    close() { this.readyState = 3; }
  }
  replace("WebSocket", Socket);
  replace("document", Object.assign(new EventTarget(), { visibilityState: "visible", querySelectorAll: () => [] }));
  replace("window", new EventTarget());
  replace("location", { origin: "http://localhost", href: "http://localhost/#/", hash: "#/" });
  replace("navigator", { userAgent: "test" });
  replace("fetch", async (url: string) => {
    const { pathname, host } = new URL(url, "http://localhost");
    const room = { id: "same", name: host, updatedAt: 1 };
    if (pathname === "/api/state") return Response.json({ hub: {}, device: {}, rooms: host === "localhost" && !localCopy ? [] : [room], members: [], approvals: [], usage: [], providers: [] });
    if (pathname === "/api/asks") {
      askCalls.push(host);
      await gate;
      return Response.json([{ roomId: room.id, id: "review", status: "queued" }]);
    }
    if (pathname === "/api/asks/review") askCalls.push(host);
    if (pathname.endsWith("/history")) {
      requested.push(host);
      return Response.json({ room, messages: [], turns: [], activities: [], approvals: [], hasMore: false, tasks: {} });
    }
    return Response.json([]);
  });
  try {
    const { postAsks, removeAsk } = await import("./askApi");
    const { useStore, machineOfRoom, hubStore } = await import("./store");
    const { openHit } = await import("./views/useFindMessage");
    const { useFind } = await import("./findMessage");
    const machine = "http://other";
    const app = useStore.getState();
    try {
      const sockets: Socket[] = [];
      for (const baseUrl of ["", machine]) {
        const ready = app.addMachine({ baseUrl, token: "test", deviceName: "Tablet" });
        sockets.push(Socket.current);
        Socket.current.open();
        await ready;
      }
      openHit({ machineKey: machine, roomId: "same", messageId: "example", query: "" });
      expect(useStore.getState().active).toBe(machine);
      expect(machineOfRoom("same")).toBe(machine);
      expect(useFind.getState().find?.machineKey).toBe(machine);
      expect(requested).toEqual(["other"]);
      app.openRoom("same", "");
      expect(useStore.getState().active).toBe("");
      expect(requested).toEqual(["other", "localhost"]);
      // A delayed answer and a retry's cleanup both belong to the original machine.
      const pending = postAsks({ roomId: "same", messageId: "example", targets: [] });
      app.openRoom("same", machine);
      release();
      const [ask] = await pending;
      expect(hubStore("")!.getState().asks.same).toEqual([ask]);
      expect(useStore.getState().asks.same ?? []).toEqual([]);
      await removeAsk(ask, "");
      expect(askCalls).toEqual(["localhost", "localhost"]);
      expect(hubStore("")!.getState().asks.same).toEqual([]);
      expect(useStore.getState().active).toBe(machine);
      sockets[1].onmessage!({ data: JSON.stringify({ t: "room.deleted", roomId: "same" }) });
      expect(useStore.getState().active).toBe(machine);
      expect(useStore.getState().goneRoom).toBe("same");
      app.openRoom("same", "");
      expect(useStore.getState().goneRoom).toBeNull();
      expect(useStore.getState().active).toBe("");
      // Reload with the same id in the address. The other machine is faster. Fall back to it only
      // when the preferred machine finishes loading and the chat really is missing there.
      for (localCopy of [true, false]) {
        app.openRoom(null);
        app.removeMachine(machine);
        app.removeMachine("");
        useStore.setState({ view: "room", roomId: "same" });
        const slow = app.addMachine({ baseUrl: "", token: "test", deviceName: "Tablet" });
        const first = Socket.current;
        const fast = app.addMachine({ baseUrl: machine, token: "test", deviceName: "Tablet" });
        Socket.current.open();
        await fast;
        expect(useStore.getState().active).toBe("");
        first.open();
        await slow;
        expect(useStore.getState().active).toBe(localCopy ? "" : machine);
      }
    } finally {
      const find = useFind.getState().find;
      if (find) useFind.getState().clear(find);
      app.openRoom(null);
      app.removeMachine(machine);
      app.removeMachine("");
    }
  } finally {
    for (const [key, desc] of globals) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
