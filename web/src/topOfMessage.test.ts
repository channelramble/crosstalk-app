import { expect, test } from "bun:test";
import { isLong, LONG_SHARE } from "./views/TopOfMessage";

test("Top is for a message whose start can be off the screen while its end is on it", () => {
  expect(LONG_SHARE).toBeGreaterThan(0.4);
  expect(LONG_SHARE).toBeLessThan(1);
  // A chat 600 px tall: a few lines don't get it, a reply that takes most of the screen or more does.
  expect(isLong(80, 600)).toBe(false);
  expect(isLong(600 * LONG_SHARE, 600)).toBe(false);
  expect(isLong(600 * LONG_SHARE + 1, 600)).toBe(true);
  expect(isLong(4000, 600)).toBe(true);
  // A chat that isn't drawn yet has no height: nothing is long in it.
  expect(isLong(4000, 0)).toBe(false);
});
