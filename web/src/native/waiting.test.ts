import { afterEach, beforeEach, expect, test } from "bun:test";
import { draftTaken, dropDraft, keepDraft, savedDrafts, shareKey, takeDraft, wasTaken, type Draft } from "./waiting";

const data = new Map<string, string>();
let full = false;
const was = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
  data.clear(); full = false;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { if (full) throw new DOMException("full", "QuotaExceededError"); data.set(k, v); },
    removeItem: (k: string) => data.delete(k),
  } });
});
afterEach(() => { if (was) Object.defineProperty(globalThis, "localStorage", was); else Reflect.deleteProperty(globalThis, "localStorage"); });

const share = (more: Partial<Draft> = {}): Draft => ({ t: "compose", id: "one", room: "r_garden", text: "Turn the heap", attachments: [], ...more });
const waiting = (value: Draft, machine = "") => ({ key: shareKey(machine, value), at: Date.now(), machine, value });

test("a share offered again is known by its id and all it says, to the same chat on the same machine", () => {
  const key = shareKey("", share());
  expect(shareKey("", share())).toBe(key);
  const others = [
    shareKey("", share({ id: "two" })), shareKey("", share({ text: "Turn the heap!" })), shareKey("", share({ room: "r_orchard" })),
    shareKey("https://other.test", share()), shareKey("", share({ attachments: [{ name: "plan.txt", url: "/api/rooms/r_garden/uploads/plan.txt" }] })),
  ];
  expect(new Set([key, ...others]).size).toBe(6);
  // Without an id there's nothing to know it by: each is its own.
  expect(shareKey("", share({ id: undefined }))).not.toBe(shareKey("", share({ id: undefined })));
});

test("one that got into its chat is remembered, one whose machine is gone isn't", () => {
  const draft = waiting(share()), gone = waiting(share({ id: "two" }), "https://other.test");
  expect(keepDraft(draft) && keepDraft(gone) && keepDraft(draft)).toBe(true);
  expect(savedDrafts().map((d) => d.key).sort()).toEqual([draft.key, gone.key].sort());
  expect([takeDraft(draft.key), takeDraft(draft.key), wasTaken(draft.key)]).toEqual([true, false, true]);
  expect([dropDraft(gone.key), wasTaken(gone.key), savedDrafts()]).toEqual([true, false, []]);
  // None of its words stay behind.
  expect([...data.values()].join()).not.toContain("heap");
});

test("with the storage full nothing is said to be safe, and an old or broken note is no draft", () => {
  full = true;
  expect(keepDraft(waiting(share()))).toBe(false);
  draftTaken("one");
  expect(wasTaken("one")).toBe(false);
  full = false;
  data.set("crosstalk.native.taken.v1", JSON.stringify([["old", Date.now() - 25 * 3600_000], ["new", Date.now()], "broken"]));
  expect([wasTaken("old"), wasTaken("new")]).toEqual([false, true]);
  data.set("crosstalk.native.taken.v1", "{");
  expect(wasTaken("new")).toBe(false);
  for (let i = 0; i < 60; i++) draftTaken(`share ${i}`);
  expect([wasTaken("share 9"), wasTaken("share 10"), wasTaken("share 59")]).toEqual([false, true, true]);
});
