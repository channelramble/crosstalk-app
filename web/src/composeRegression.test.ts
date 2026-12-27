import { expect, test } from "bun:test";
import { deskFor, dropEmptyDesk } from "./jobs";
import { canClaimDraft, draftId, keepOutgoing, outgoing, outgoingChats, readDraft, savedOutgoing, writeDraft, type Outgoing } from "./drafts";

/** `room`: how many characters fit. */
function withStorage(check: (data: Map<string, string>) => void, room = Infinity) {
  const was = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      let used = k.length + v.length;
      for (const [key, value] of data) if (key !== k) used += key.length + value.length;
      if (used > room) throw new DOMException("full", "QuotaExceededError");
      data.set(k, v);
    },
    removeItem: (k: string) => data.delete(k),
  };
  // Its keys are what it holds, as a browser's are.
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new Proxy(storage, { ownKeys: () => [...data.keys()], getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }) }) });
  try {
    check(data);
  } finally {
    if (was) Object.defineProperty(globalThis, "localStorage", was);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

test("two machines with a shared room ID keep independent drafts and uploads", () => {
  withStorage(() => {
    const first = draftId("", "chat");
    const second = draftId("other", "chat");
    const a = deskFor(first);
    const b = deskFor(second);
    try {
      writeDraft(first, "in one");
      writeDraft(second, "in the other");
      a.files = [{ id: "a", file: new File(["a"], "a.txt") }];
      expect(b.files).toHaveLength(0);
      writeDraft(second, "");
      expect(readDraft(first)).toBe("in one");
      expect(readDraft(second)).toBe("");
    } finally {
      a.files = [];
      dropEmptyDesk(first);
      dropEmptyDesk(second);
    }
  });
});

test("an older draft shows wherever one machine alone has its chat among those that answered: one that's off doesn't hide it", () => {
  const here = { key: "", rooms: { r: {} } };
  const other = { key: "second", rooms: {} };
  expect(canClaimDraft([here, other], "", "r")).toBe(true);
  expect(canClaimDraft([here, { ...other, rooms: { r: {} } }], "", "r")).toBe(false);
  expect(canClaimDraft([here], "", "r")).toBe(true);
  expect(canClaimDraft([other], "", "r")).toBe(false);
  expect(canClaimDraft([], "", "r")).toBe(false);
});

test("a legacy draft migrates once, and only to an unambiguous chat", () => {
  withStorage((data) => {
    const id = draftId("other", "r");
    data.set("crosstalk.draft.r", "first message");
    expect(readDraft(id)).toBe("");
    expect(data.get("crosstalk.draft.r")).toBe("first message");
    expect(readDraft(id, "r")).toBe("first message");
    expect(readDraft(id)).toBe("first message");
    expect(data.has("crosstalk.draft.r")).toBe(false);
    writeDraft(id, "");
    expect(readDraft(id, "r")).toBe("");
  });
});

test("with the storage full an older draft still shows, and never comes back once it was sent or deleted", () => {
  // Room for what's there, and not a character more.
  const room = "crosstalk.draft.r".length + "deploy it".length;
  withStorage((data) => {
    const id = draftId("other", "r");
    data.set("crosstalk.draft.r", "deploy it");
    expect(readDraft(id, "r")).toBe("deploy it");
    // Left and opened again, it's still there.
    expect(readDraft(id)).toBe("deploy it");
    writeDraft(id, "");
    expect(readDraft(id, "r")).toBe("");
    expect(data.size).toBe(0);
  }, room);
});

test("a message on its way is kept apart from the chat's draft, also for a page opened again", () => {
  withStorage((data) => {
    const id = draftId("", "chat");
    const out: Outgoing = { id: "send-0001", text: "first", at: 1, chat: "Chat", step: "send", attachments: [] };
    keepOutgoing(id, out);
    writeDraft(id, "typed since");
    expect(readDraft(id)).toBe("typed since");
    expect(outgoing(id)).toEqual(out);
    // What another page kept, and that it's done with it.
    const other = draftId("", "other");
    data.set(`crosstalk.sending.${other}`, JSON.stringify(out));
    expect(outgoingChats().sort()).toEqual([id, other].sort());
    expect(savedOutgoing(other)).toEqual(out);
    data.delete(`crosstalk.sending.${other}`);
    expect(savedOutgoing(other)).toBeUndefined();
    keepOutgoing(id, null);
    expect(outgoing(id)).toBeUndefined();
    expect([...data.keys()]).toEqual([`crosstalk.draft.${id}`]);
  });
});
