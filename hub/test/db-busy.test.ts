// Two programs on one database: the running hub, and `crosstalk-hub pair` (or the menu-bar app running it) making a
// pairing code beside it. One that finds the other writing waits a moment for it, instead of failing at once with
// "database is locked".
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db";

test("a second program writing to the database waits for the hub's write to end instead of failing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-db-busy-"));
  const path = join(dir, "crosstalk.db");
  const hub = new Store(path);
  try {
    // The hub is in the middle of a write.
    hub.db.exec("BEGIN IMMEDIATE");
    hub.kvSet("writing", "yes");
    const script = `
      const { Store } = await import(${JSON.stringify(join(import.meta.dir, "../src/db.ts"))});
      const s = new Store(${JSON.stringify(path)});
      s.insertPairingCode("a-code-hash", Date.now() + 60_000);
      s.close();
      console.log("made");
    `;
    const other = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
    // The write ends a moment later, as the hub's own writes do.
    await Bun.sleep(400);
    hub.db.exec("COMMIT");
    const [code, out, err] = await Promise.all([other.exited, new Response(other.stdout).text(), new Response(other.stderr).text()]);
    expect({ code, out: out.trim(), locked: /locked|busy/i.test(err) }).toEqual({ code: 0, out: "made", locked: false });
    expect(hub.db.query("SELECT COUNT(*) AS n FROM pairing_codes").get()).toEqual({ n: 1 });
  } finally {
    hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
