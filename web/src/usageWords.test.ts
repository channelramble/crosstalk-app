import { expect, test } from "bun:test";
import { limitResetTime } from "@crosstalk/shared";
import { timeUntil, usageCards, usageResetLine, usageShareText } from "./usageWords";

const NOW = new Date(2026, 9, 31, 10, 0).getTime();
const MIN = 60_000;

test("a window's reset counts down in minutes, hours and days", () => {
  expect(usageResetLine(NOW + 30_000, NOW)).toBe("Resets in 1 min");
  expect(usageResetLine(NOW + 7 * MIN, NOW)).toBe("Resets in 7 min");
  expect(usageResetLine(NOW + 125 * MIN, NOW)).toBe("Resets in 2 h 5 min");
  expect(usageResetLine(NOW + 180 * MIN, NOW)).toBe("Resets in 3 h");
  expect(usageResetLine(NOW + (3 * 24 + 4) * 60 * MIN, NOW)).toBe("Resets in 3 d 4 h");
  // Just short of a whole hour or day rounds up to it, never to "60 min" or "24 h" beside a smaller one.
  expect(usageResetLine(NOW + 2 * 60 * MIN - 1000, NOW)).toBe("Resets in 2 h");
  expect(usageResetLine(NOW + 60 * MIN - 10_000, NOW)).toBe("Resets in 1 h");
  expect(usageResetLine(NOW + 24 * 60 * MIN - 1000, NOW)).toBe("Resets in 1 d");
  expect(usageResetLine(NOW + (3 * 24 * 60 - 20) * MIN, NOW)).toBe("Resets in 3 d");
  expect(usageResetLine(NOW + (2 * 24 * 60 + 5 * 60 - 20) * MIN, NOW)).toBe("Resets in 2 d 5 h");
  // The short one beside a meter (an account's row, the agent's page) counts the same way.
  expect(timeUntil(NOW + 2 * 60 * MIN - 1000, NOW)).toBe("2 h");
  expect(timeUntil(NOW + (3 * 24 * 60 - 20) * MIN, NOW)).toBe("3 d");
  expect(timeUntil(NOW, NOW)).toBe("now");
});

test("an account that's signed out has no card, whatever is still there of its figures", () => {
  const usage = { claude: { provider: "claude" as const }, "claude:work": { provider: "claude" as const } };
  const accounts = { claude: { provider: "claude" as const, id: "default", signedIn: false }, "claude:work": { provider: "claude" as const, id: "work", signedIn: true } };
  expect(usageCards(usage, accounts, { claude: { signedIn: false } }).map((c) => c.key)).toEqual(["claude:work"]);
});

test("a reset that has gone by says when it was and how to see the share now, never \"Resets in now\"", () => {
  for (const ago of [0, 400, 4 * MIN, 14 * MIN]) {
    const line = usageResetLine(NOW - ago, NOW);
    expect(line).toBe(`Reset at ${limitResetTime(NOW - ago, NOW)}. Tap Refresh to see what's used now.`);
    expect(line).not.toContain("Resets in now");
  }
});

test("a meter whose share nobody knows is never read out as 0% used", () => {
  expect(usageShareText(null)).toBe("Not known");
  expect(usageShareText(Number.NaN)).toBe("Not known");
  expect(usageShareText(0)).toBe("0% used");
  expect(usageShareText(41.6)).toBe("42% used");
  expect(usageShareText(100)).toBe("100% used");
});
