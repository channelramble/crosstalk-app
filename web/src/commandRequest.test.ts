import { expect, test } from "bun:test";
import { commandRequest, shortPath } from "./commandRequest";

test("a command is said once, with why and where beside it, however the agent sends it", () => {
  // Claude Code: "# why" above the command.
  expect(commandRequest("npm test && npm run build", "# Run the tests, then build\nnpm test && npm run build")).toEqual({ command: "npm test && npm run build", why: "Run the tests, then build", folder: null });
  // Codex: a reason and the folder above it.
  expect(commandRequest("ls", "ls is needed to see what's there\nin /Users/me/garden\nls")).toEqual({ command: "ls", why: "ls is needed to see what's there", folder: "/Users/me/garden" });
  // Nothing but the command, and a folder under it.
  expect(commandRequest("git status", "")).toEqual({ command: "git status", why: "", folder: null });
  expect(commandRequest("git status", "in C:\\garden")).toEqual({ command: "git status", why: "", folder: "C:\\garden" });
});

test("a command of many lines, or one whose title was cut, is shown whole and as it was written", () => {
  const many = "for bed in north south; do\n  water \"$bed\"\ndone";
  expect(commandRequest('for bed in north south; do water "$bed" done', `# Water both beds\n${many}`)).toEqual({ command: many, why: "Water both beds", folder: null });
  const long = `echo ${"seed ".repeat(80)}&& rm -rf old-beds`;
  expect(commandRequest(`${long.slice(0, 120)}…`, `# Tidy up\n${long}`).command).toBe(long);
  expect(commandRequest(`${long.slice(0, 66)}\n\n[… 200 characters cut …]\n\n${long.slice(-134)}`, long)).toEqual({ command: long, why: "", folder: null });
  // One that starts with a comment of its own keeps it.
  expect(commandRequest("# tidy rm old", "# tidy\nrm old")).toEqual({ command: "# tidy\nrm old", why: "", folder: null });
});

test("what isn't understood is still all there", () => {
  const r = commandRequest("rm old", "Something else entirely\nrm new");
  expect(r.command).toBe("rm old");
  expect(r.why).toBe("Something else entirely\nrm new");
});

test("a path reads short: the home folder as ~, and only the end of a deep one", () => {
  expect(shortPath("/Users/me/Projects/garden")).toBe("~/Projects/garden");
  expect(shortPath("/home/me")).toBe("~");
  expect(shortPath("/srv/a/b/c/d/e")).toBe("…/c/d/e");
  expect(shortPath("/srv/garden")).toBe("/srv/garden");
});
