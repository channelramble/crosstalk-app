import { expect, test } from "bun:test";
import { deskFor, dropEmptyDesk } from "./jobs";
import { canClaimDraft, deliveredDraft, draftId, readDraft, remainingDraft, writeDraft } from "./drafts";

test("Ask others shares the send lock after leaving and returning, including on failure", async () => {
  const id = "draft-ask";
  const desk = deskFor(id);
  try {
    const finish = desk.beginSend("@review check", true)!;
    dropEmptyDesk(id);
    const returned = deskFor(id);
    expect(returned).toBe(desk);
    const pending = returned.sending!;
    expect(pending.ask).toBe(true);
    expect(returned.beginSend("@review check", true)).toBeNull();
    expect(returned.beginSend("New text", false)).toBeNull();
    finish(false);
    expect(await pending.done).toBe(false);
    const retry = returned.beginSend("@review check", true)!;
    const active = returned.sending!;
    finish(true);
    expect(returned.sending).toBe(active);
    retry(true);
    expect(await active.done).toBe(true);
    expect(returned.sending).toBeNull();
  } finally {
    dropEmptyDesk(id);
  }
});

test("an edit after reopening the chat is a new draft, even if only the final word changed", () => {
  const sent = { text: "@review first", ask: true };
  expect(remainingDraft("@review second", sent)).toBe("@review second");
  expect(remainingDraft("@review second", sent, true)).toBe("@review second");
  expect(remainingDraft("@review ", sent, true)).toBe("@review ");
  expect(remainingDraft("@review right", { text: "@review righ", ask: true }, true)).toBe("t");
  expect(remainingDraft("@review right", { text: "@review riht", ask: true }, true)).toBe("");
  expect(remainingDraft("@review right", { text: "@review rigght", ask: true }, true)).toBe("");
  expect(remainingDraft("@review right", { text: "@review rught", ask: true }, true)).toBe("");
  expect(remainingDraft("@review first and another", sent)).toBe("and another");
  expect(remainingDraft("@review first", sent)).toBe("");
  expect(remainingDraft("@review right and another", { text: "@review rigth", ask: true }, true)).toBe("and another");
  expect(remainingDraft("new message", { text: "sent" })).toBe("new message");
  expect(remainingDraft(" sent ", { text: "sent" })).toBe("");
});

function withStorage(check: (data: Map<string, string>) => void) {
  const was = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    },
  });
  try {
    check(data);
  } finally {
    if (was) Object.defineProperty(globalThis, "localStorage", was);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

test("a late ask resolution rereads saved text after the replacement box has also closed", () => {
  withStorage(() => {
    const id = draftId("", "chat");
    const sent = { text: "@review first", ask: true };
    writeDraft(id, "@review second");
    deliveredDraft(id, sent);
    expect(readDraft(id)).toBe("@review second");
    writeDraft(id, "@review first updated text");
    deliveredDraft(id, sent);
    expect(readDraft(id)).toBe("updated text");
    writeDraft(id, "@review first");
    deliveredDraft(id, sent);
    expect(readDraft(id)).toBe("");
  });
});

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
      deliveredDraft(second, { text: "in the other" });
      expect(readDraft(first)).toBe("in one");
      expect(readDraft(second)).toBe("");
    } finally {
      a.files = [];
      dropEmptyDesk(first);
      dropEmptyDesk(second);
    }
  });
});

test("an offline machine may have another copy, so its old draft stays unclaimed", () => {
  const here = { key: "", loadedAt: 1, rooms: { r: {} } };
  const other = { key: "second", loadedAt: null, rooms: {} };
  expect(canClaimDraft([here, other], "", "r")).toBe(false);
  expect(canClaimDraft([here, { ...other, loadedAt: 2, rooms: { r: {} } }], "", "r")).toBe(false);
  expect(canClaimDraft([here, { ...other, loadedAt: 2 }], "", "r")).toBe(true);
  expect(canClaimDraft([here], "", "r")).toBe(true);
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
    deliveredDraft(id, { text: "first message" });
    expect(readDraft(id, "r")).toBe("");
  });
});
