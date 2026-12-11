// A hub that shuts down leaves no timer of its own going: after shutdown the database is closed, and a timer that
// still fires reads it and throws (in tests, and in a hub that is restarted in the same process).
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "../src/app";

test("every repeating timer a hub starts is stopped by its shutdown", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-shutdown-"));
  const started = new Map<unknown, string>();
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  const realClearTimeout = globalThis.clearTimeout;
  globalThis.setInterval = ((fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
    const t = realSet(fn, ms, ...rest);
    started.set(t, `${ms} ms: ${String(fn).replace(/\s+/g, " ").slice(0, 80)}`);
    return t;
  }) as typeof setInterval;
  const cleared = (t: unknown) => started.delete(t);
  globalThis.clearInterval = ((t: Parameters<typeof clearInterval>[0]) => (cleared(t), realClear(t))) as typeof clearInterval;
  globalThis.clearTimeout = ((t: Parameters<typeof clearTimeout>[0]) => (cleared(t), realClearTimeout(t))) as typeof clearTimeout;
  try {
    const app = new App({ dbPath: ":memory:", config: { port: 0, host: "127.0.0.1", publicUrl: null, workspaceRoot: dir, maxHopsDefault: 6 } });
    await app.start();
    await app.shutdown();
    expect([...started.values()]).toEqual([]);
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
    globalThis.clearTimeout = realClearTimeout;
    for (const t of started.keys()) realClear(t as ReturnType<typeof setInterval>);
    rmSync(dir, { recursive: true, force: true });
  }
});
