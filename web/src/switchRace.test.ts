import { expect, test } from "bun:test";
import type { Member, Message } from "@crosstalk/shared";
import { hiddenWords, withHidden, withHideResult } from "./hidden";
import { switchHistoryKey, withSwitchResult } from "./switchAgent";

const question = { id: "q", authorKind: "human", updatedAt: 1, text: "Draw a triangle" } as Message;
const reply = { id: "a", authorKind: "agent", text: "![Triangle](/api/rooms/r1/uploads/triangle.png)" } as Message;
const before = [question, reply];
const hidden = withHidden(before, ["q", "a"], 10);

test("a late Hide response cannot overwrite Show from a second device, even if the end state matches the starting state", () => {
  const shown = withHidden(hidden, ["q", "a"], null);
  expect(withHideResult(before, shown, hidden)).toBe(shown);
  const hiddenAgain = withHidden(shown, ["a"], 11);
  expect(withHideResult(hidden, hiddenAgain, shown)).toBe(hiddenAgain);
});

test("the first response applies to untouched messages only, without reverting live text or restoring removed replies", () => {
  expect(withHideResult(before, before, hidden)).toEqual(hidden);
  expect(withHideResult(hidden, hidden, before)).toEqual(before);
  const changed = { ...reply, text: "More" };
  expect(withHideResult(before, [question, changed], hidden)).toEqual([hidden[0], changed]);
  expect(withHideResult(before, [question], hidden)).toEqual([hidden[0]]);
});

test("hiding a question warns if only the reply has shared files", () => {
  const words = hiddenWords(question, { messages: hidden, knows: [] }, true);
  expect(words.level).toBe("warn");
  expect(words.text).toContain("The files stay in the chat's folder");
});

test("the preview follows hidden messages, new messages and rewinds without refreshing on each streamed token", () => {
  expect(switchHistoryKey(hidden)).not.toEqual(switchHistoryKey(before));
  expect(switchHistoryKey(withHidden(before, ["q"], 10))).not.toEqual(switchHistoryKey(withHidden(before, ["a"], 10)));
  expect(switchHistoryKey(before)).not.toEqual(switchHistoryKey([question]));
  expect(switchHistoryKey(before)).not.toEqual(switchHistoryKey([question, { ...reply, id: "new" }]));
  expect(switchHistoryKey(before)).not.toEqual(switchHistoryKey([{ ...question, updatedAt: 2 }, reply]));
  const stream = { ...reply, status: "streaming" as const };
  expect(switchHistoryKey([question, stream])).toEqual(switchHistoryKey([question, { ...stream, text: "more text" }]));
  expect(switchHistoryKey([question, stream])).not.toEqual(switchHistoryKey(before));
});

test("a late switch response cannot resurrect a removed agent or replace a newer live reply or provider", () => {
  const old = { id: "m", provider: "claude", status: "idle" } as Member;
  const done = { ...old, provider: "codex" as const };
  expect(withSwitchResult({ m: old }, old, done)).toEqual({ m: done });
  expect(withSwitchResult({}, old, done)).toEqual({});
  const working = { m: { ...done, status: "working" as const } };
  expect(withSwitchResult(working, old, done)).toBe(working);
  const switchedBack = { m: { ...old } };
  expect(withSwitchResult(switchedBack, old, done)).toBe(switchedBack);
});
