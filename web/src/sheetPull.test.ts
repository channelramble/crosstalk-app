import { expect, test } from "bun:test";
import { pullCloses } from "./sheetPull";
import { swipeGoesBack } from "./native/swipeBack";

test("a sheet closes when it's pulled well down or flicked, and stays when it's let go early", () => {
  expect(pullCloses(300, 0, 800)).toBe(true);
  expect(pullCloses(80, 1.5, 800)).toBe(true);
  expect(pullCloses(80, 0, 800)).toBe(false);
  // Flicked back up at the last moment.
  expect(pullCloses(300, -1, 800)).toBe(false);
  expect(pullCloses(-10, 3, 800)).toBe(false);
  // A low sheet needs less.
  expect(pullCloses(100, 0, 200)).toBe(true);
});

test("a swipe goes back from far enough across or with a flick, not from a nudge", () => {
  expect(swipeGoesBack(200, 0, 390)).toBe(true);
  expect(swipeGoesBack(60, 0.8, 390)).toBe(true);
  expect(swipeGoesBack(60, 0.1, 390)).toBe(false);
  expect(swipeGoesBack(20, 2, 390)).toBe(false);
});
