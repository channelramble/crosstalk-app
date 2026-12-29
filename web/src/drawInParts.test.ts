import { expect, test } from "bun:test";
import { nextBatch } from "./drawInParts";

test("a chat's older messages are drawn in batches that take about a frame, on a fast machine and a slow one", () => {
  // Quick: twice as many next time, up to a limit.
  expect(nextBatch(8, 2)).toBe(16);
  expect(nextBatch(64, 2)).toBe(64);
  // About right: the same again.
  expect(nextBatch(16, 15)).toBe(16);
  // Slow (long replies with code and tables, an old phone): fewer, and it always gets on.
  expect(nextBatch(32, 60)).toBe(16);
  expect(nextBatch(8, 400)).toBe(8);
});
