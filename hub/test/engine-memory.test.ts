// What the engine remembers about chains of hand-offs stays bounded: a hub that runs for weeks with group chats handing
// work around doesn't keep every reply it ever passed on in memory.
import { expect, test } from "bun:test";
import type { Member, Room, Turn } from "@crosstalk/shared";
import { Bus } from "../src/bus";
import { Store } from "../src/db";
import { Engine } from "../src/engine/engine";
import { MockDriver } from "../src/agents/mock";
import { newId } from "../src/util/ids";

function setup() {
  const store = new Store(":memory:");
  const engine = new Engine({ store, bus: new Bus(), createDriver: (ctx) => new MockDriver(ctx), mcpLaunch: () => ({ command: "true", args: [], env: {} }) });
  const now = Date.now();
  const room: Room = { id: newId("r"), name: "Team", cwd: "/tmp", mode: "relay", leadMemberId: null, maxHops: 6, rounds: 1, parallel: false, createdAt: now, updatedAt: now, archived: false };
  store.insertRoom(room);
  const member: Member = { id: newId("mb"), roomId: room.id, handle: "builder", provider: "mock", model: null, role: "", permissionMode: "ask", status: "idle", statusDetail: null, config: {}, createdAt: now, position: 0 };
  store.insertMember(member);
  // The loop guard as a finished turn uses it (Engine.repeatGuard): true when the reply may be handed on.
  const guard = (chainId: string, text: string): boolean => (engine as unknown as { repeatGuard(roomId: string, turn: Pick<Turn, "chainId">, from: Member, text: string): () => boolean }).repeatGuard(room.id, { chainId }, member, text)();
  const kept = () => (engine as unknown as { chainReplies: Map<string, Set<string>> }).chainReplies;
  return { store, engine, guard, kept };
}

test("the loop guard still stops a repeated reply, and keeps only recent chains, not every reply's text", async () => {
  const t = setup();
  try {
    // A reply said again word for word in its chain is a loop; in another chain it isn't.
    expect(t.guard("ch_a", "Done. @checker please look")).toBe(true);
    expect(t.guard("ch_a", "done.   @CHECKER please look")).toBe(false);
    expect(t.guard("ch_b", "Done. @checker please look")).toBe(true);
    // Weeks of chains, each with a long reply.
    const long = "x".repeat(20_000);
    for (let i = 0; i < 2000; i++) t.guard(`ch_${i}`, `${long} ${i}`);
    expect(t.kept().size).toBeLessThanOrEqual(500);
    const held = [...t.kept().values()].flatMap((s) => [...s]).reduce((n, s) => n + s.length, 0);
    expect(held).toBeLessThan(500 * 200);
    // The newest chains are still guarded.
    expect(t.guard("ch_1999", `${long} 1999`)).toBe(false);
  } finally {
    await t.engine.shutdown();
    t.store.close();
  }
});
