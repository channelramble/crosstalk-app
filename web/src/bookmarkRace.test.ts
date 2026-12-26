import { expect, test } from "bun:test";
import type { Bookmark } from "@crosstalk/shared";
import { finishBookmarks, showBookmarkFilter, type BookmarkSlot } from "./bookmarks";
import { currentSearch, type SearchSlot } from "./search";

const conn = { baseUrl: "", token: "test", deviceName: "Tablet" };
test("late bookmark lists and errors cannot replace a newer list, or interfere with another machine", () => {
  const early = {}, recent = {};
  const slot: BookmarkSlot = { conn, request: recent, bookmarks: null, busy: true, problem: null };
  const initial = { one: slot, two: { ...slot, request: early } };
  const loaded = finishBookmarks(initial, "one", recent, { bookmarks: [] });
  expect(loaded.one).toMatchObject({ bookmarks: [], busy: false, problem: null });
  expect(finishBookmarks(loaded, "one", early, { bookmarks: [{ messageId: "removed" } as Bookmark] })).toBe(loaded);
  expect(finishBookmarks(loaded, "one", early, { problem: "offline" })).toBe(loaded);
  expect(finishBookmarks(loaded, "two", early, { problem: "offline" }).two.problem).toBe("offline");
});

test("removing the sixth bookmark while filtering leaves a way to clear the query", () => {
  expect(showBookmarkFilter(6, "")).toBe(true);
  expect(showBookmarkFilter(5, "example")).toBe(true);
  expect(showBookmarkFilter(5, "")).toBe(false);
});

test("an offline machine's previous results disappear for new words or a new pairing at the same address", () => {
  const slot: SearchSlot = { conn, term: "old", busy: false, problem: null, answer: { query: "old", hits: [], truncated: true } };
  expect(currentSearch(slot, "old", conn)).toBe(slot);
  expect(currentSearch(slot, "new", conn)).toBeUndefined();
  expect(currentSearch(slot, "old", { ...conn })).toBeUndefined();
});
