// One home per test process. config.ts caches its paths on first import, so a suite that
// replaces the home can accidentally redirect all later suites to its temporary folder.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const testHome = mkdtempSync(join(tmpdir(), "crosstalk-tests-"));
process.on("exit", () => rmSync(testHome, { recursive: true, force: true }));
