// A Codex conversation taken along to another of Codex's accounts (codexConversation.ts). The files here are made up the way
// Codex 0.169 writes them; that the real one goes on in such copies was checked by hand.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { bringCodexConversation, codexRollout, portable, refusesConversation, type End } from "../src/codexConversation";
import { testHome } from "./test-home";

type Json = Record<string, any>;
let root: string;
let one: string;
let two: string;
beforeEach(() => {
  root = mkdtempSync(join(testHome, "codex-conversation-"));
  [one, two] = [join(root, "one"), join(root, "two")];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const THREAD = "01a2b303-7ae5-7f50-aaba-5d7d14cafb67";
const PART = "01a2b305-a6b0-7443-a24e-71e94d674dc8";
const FORK = "01a2b307-7b55-76f2-9e2f-4d1451173e86";
const SECRET = `gAAAAABp${"x".repeat(60)}==`;

/** Lines from `at` on, a second apart. */
const numbered = (lines: [string, Json][], at = 0) => lines.map(([type, payload], i) => ({ timestamp: new Date(Date.UTC(2026, 11, 26, 15, 0, at + i)).toISOString(), ordinal: at + i, type, payload }));
const meta = (id: string, more: Json = {}): [string, Json] => ["session_meta", { account_scoped: true, creator_user_id: "user-one", creator_account_id: "acct-one", session_id: id, id, cwd: "/work", model_provider: "openai", history_mode: "paginated", ...more }];
const turn = (n: number): [string, Json][] => [["event_msg", { type: "task_started", turn_id: `t${n}` }], ["turn_context", { turn_id: `t${n}`, cwd: "/work" }]];
const done = (n: number): [string, Json] => ["event_msg", { type: "task_complete", turn_id: `t${n}` }];
const user = (text: string): [string, Json] => ["response_item", { type: "message", role: "user", content: [{ type: "input_text", text }] }];
const thought: [string, Json] = ["response_item", { type: "reasoning", id: "rs_1", summary: [], encrypted_content: SECRET }];
const said = (text: string): [string, Json] => ["response_item", { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text }] }];
const command = (n: number): [string, Json][] => [["response_item", { type: "function_call", id: `fc_${n}`, name: "exec_command", call_id: `c${n}`, arguments: '{"cmd":"ls"}' }], ["response_item", { type: "function_call_output", call_id: `c${n}`, output: "a.txt" }]];
const summed = (...kept: string[]): [string, Json] => {
  const items = [...kept.map((text) => user(text)[1]), { type: "reasoning", encrypted_content: SECRET }, { type: "compaction", id: "cmp_1", encrypted_content: SECRET }];
  return ["compacted", { message: "", replacement_history: items, replacement_history_metadata: items.map((_, i) => ({ history_sequence: i })), window_number: 1 }];
};
const world: [string, Json] = ["world_state", { full: true, state: {} }];

function put(home: string, name: string, lines: Json[], folder = "sessions/2026/12/26") {
  const path = join(home, folder, name);
  mkdirSync(join(home, folder), { recursive: true });
  const text = lines.map((l) => `${JSON.stringify(l)}\n`).join("");
  writeFileSync(path, name.endsWith(".zst") ? Bun.zstdCompressSync(text) : text);
  return path;
}
const read = (path: string) => readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Json);
/** The copy in the second folder, after bringing it there. */
function brought(id = THREAD, note: string | null = null, end: End | null = null) {
  const copy = portable(id, one, end);
  if (!copy) return null;
  const thread = bringCodexConversation(copy, two, note);
  return { copy, thread, lines: read(codexRollout(thread, two)!) };
}
/** What Codex would go on with: what was said and done, in order. */
const words = (lines: Json[]): string[] => lines.flatMap((l) => {
  const item = (p: Json): string[] => (p.type === "message" ? [`${p.role}: ${p.content[0].text}`] : p.type === "function_call" ? [`calls ${p.name}`] : p.type === "function_call_output" ? [`got ${p.output}`] : [p.type]);
  return l.type === "response_item" ? item(l.payload) : l.type === "compacted" ? (l.payload.replacement_history ?? []).flatMap(item) : [];
});
const NAME = `rollout-2026-12-26T10-41-19-${THREAD}.jsonl`;

test("a whole conversation goes along but for the model's encrypted thinking, as nobody's in particular; the original stays as it was", () => {
  const path = put(one, NAME, numbered([meta(THREAD), ...turn(1), user("First"), thought, ...command(1), thought, said("Done"), ...turn(2), user("Second"), said("Sure")]));
  const was = readFileSync(path, "utf8");
  const { copy, thread, lines } = brought()!;
  expect(copy).toMatchObject({ summedAt: null, turns: ["t1", "t2"] });
  expect(words(lines)).toEqual(["user: First", "calls exec_command", "got a.txt", "assistant: Done", "user: Second", "assistant: Sure"]);
  expect(lines[0]).toMatchObject({ ordinal: 0, type: "session_meta", payload: { id: thread, session_id: thread, cwd: "/work", history_mode: "paginated" } });
  for (const k of ["account_scoped", "creator_user_id", "creator_account_id"]) expect(k in lines[0].payload).toBe(false);
  // By OpenAI's ids of them, it could miss the thinking that came before a command. What a command's output belongs to stays.
  const items = lines.filter((l) => l.type === "response_item").map((l) => l.payload);
  expect(items.some((i) => "id" in i)).toBe(false);
  expect(items.map((i) => i.call_id).filter(Boolean)).toEqual(["c1", "c1"]);
  // Its places stay (Codex's index goes by them), so the ones that went leave gaps.
  expect(lines.map((l) => l.ordinal)).toEqual([0, 1, 2, 3, 5, 6, 8, 9, 10, 11, 12]);
  // A conversation of its own, named the way Codex names a new one.
  const file = codexRollout(thread, two)!;
  expect(thread).not.toBe(THREAD);
  expect(basename(file)).toMatch(new RegExp(`^rollout-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d-${thread}\\.jsonl$`));
  expect(dirname(file).endsWith(join("sessions", ...basename(file).slice(8, 18).split("-")))).toBe(true);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readdirSync(dirname(file))).toEqual([basename(file)]);
  expect(readFileSync(path, "utf8")).toBe(was);
  // Brought again it's another one: what's there is never written over.
  expect(bringCodexConversation(copy, two, null)).not.toBe(thread);
  expect(readdirSync(dirname(file))).toHaveLength(2);
});

test("it calls itself by its new id wherever Codex does, and nowhere in what was said", () => {
  put(one, NAME, numbered([meta(THREAD), ["event_msg", { type: "thread_settings_applied", thread_id: THREAD }], ...turn(1), user(THREAD), said(`It's ${THREAD}.`), ["event_msg", { type: "item_completed", thread_id: THREAD, item: { type: "note", id: "i1", text: THREAD } }], ["token_usage_record", { thread_id: THREAD, session_id: THREAD, parent_thread_id: FORK }]]));
  const { thread, lines } = brought()!;
  expect(words(lines)).toEqual([`user: ${THREAD}`, `assistant: It's ${THREAD}.`]);
  expect(lines.filter((l) => l.payload.thread_id).map((l) => [l.payload.type ?? l.type, l.payload.thread_id])).toEqual([["thread_settings_applied", thread], ["item_completed", thread], ["token_usage_record", thread]]);
  expect(lines.at(-2)!.payload.item).toEqual({ type: "note", id: "i1", text: THREAD });
  expect(lines.at(-1)!.payload).toMatchObject({ session_id: thread, parent_thread_id: FORK });
});

test("up to the end of a turn, or to before one, wherever that is", () => {
  put(one, NAME, numbered([meta(THREAD), ...turn(1), user("First"), said("One"), done(1), ...turn(2), user("Second"), said("Two"), done(2)]));
  put(one, `rollout-2026-12-26T10-43-41-${THREAD}_${PART}.jsonl`, numbered([meta(THREAD, { history_base: { thread_id: THREAD, end_ordinal_exclusive: 11 } }), ...turn(3), user("Third"), summed("First", "Second", "Third"), said("Three"), done(3), ...turn(4), user("Fourth")], 11));
  const said4 = (end: End) => words(brought(THREAD, "note", end)?.lines ?? []);
  expect(said4({ after: "t1" })).toEqual(["user: First", "assistant: One"]);
  expect(said4({ after: "t2" })).toEqual(["user: First", "assistant: One", "user: Second", "assistant: Two"]);
  // The summary counts only when it was made before that.
  expect(said4({ before: "t3" })).toEqual(["user: First", "assistant: One", "user: Second", "assistant: Two"]);
  expect(said4({ before: "t4" })).toEqual(["user: First", "user: Second", "user: Third", "user: note", "assistant: Three"]);
  expect(portable(THREAD, one, { before: "t4" })!.turns).toEqual(["t3"]);
  // One that never ended, or isn't there.
  expect(portable(THREAD, one, { after: "t4" })).toBeNull();
  expect(portable(THREAD, one, { before: "t9" })).toBeNull();
});

describe("a conversation that was summed up", () => {
  test("starts there, with the note where the encrypted summary was", () => {
    put(one, NAME, numbered([meta(THREAD), ...turn(1), user("First"), said("One"), ...turn(2), summed("First"), world, ...turn(3), user("Second"), said("Two"), ...turn(4), ["event_msg", { type: "token_count" }], summed("First", "Second"), world, user("Third"), said("Three")]));
    const { copy, lines } = brought(THREAD, "What came before: …")!;
    expect(words(lines)).toEqual(["user: First", "user: Second", "user: What came before: …", "user: Third", "assistant: Three"]);
    // When the last one was made; and the turn it was made in still has its start.
    expect(copy.summedAt).toBe(Date.UTC(2026, 11, 26, 15, 0, 16));
    expect(lines.slice(0, 5).map((l) => l.payload.type ?? l.type)).toEqual(["session_meta", "task_started", "turn_context", "compacted", "world_state"]);
    expect(lines[1].payload.turn_id).toBe("t4");
    // What's kept about each item of the summary stays with it.
    expect(lines[3].payload.replacement_history_metadata.map((x: Json) => x.history_sequence)).toEqual([0, 1, 3]);
    expect(JSON.stringify(lines)).not.toContain("gAAAA");
  });

  test("a summary anyone can read stays, whole: there's nothing to tell in its place", () => {
    const own: [string, Json] = ["compacted", { message: "", replacement_history: [user("First")[1], user("Summary: they asked for a list.")[1]] }];
    put(one, NAME, numbered([meta(THREAD), ...turn(1), user("First"), said("One"), own, user("Second")]));
    const { copy, lines } = brought(THREAD, "never used")!;
    expect(copy.summedAt).toBeNull();
    expect(words(lines)).toEqual(["user: First", "user: Summary: they asked for a list.", "user: Second"]);
    // So does a note of Crosstalk's, when a copy goes on with yet another account.
    put(one, NAME, numbered([meta(THREAD), ...turn(1), summed("First"), user("Second")]));
    const copied = brought(THREAD, "What came before: …")!;
    const again = portable(copied.thread, two)!;
    expect(again.summedAt).toBeNull();
    expect(words(again.lines)).toEqual(["user: First", "user: What came before: …", "user: Second"]);
  });

  test("without a note the summary's place is left out", () => {
    put(one, NAME, numbered([meta(THREAD), ...turn(1), summed("First"), user("Second")]));
    const { lines } = brought()!;
    expect(words(lines)).toEqual(["user: First", "user: Second"]);
    expect(lines.find((l) => l.type === "compacted")!.payload.replacement_history_metadata).toHaveLength(1);
  });

  test("a long one is read from its end, whatever its lines are cut at", () => {
    const big = "x".repeat(3_000_000);
    put(one, NAME, numbered([meta(THREAD), ...turn(1), user(big), said(big), summed("First"), world, user(`${big} é ${big}`), said("last")]));
    const { lines } = brought(THREAD, "note")!;
    expect(words(lines).map((w) => w.length)).toEqual(["user: First".length, "user: note".length, 6 + 2 * big.length + 3, "assistant: last".length]);
    expect(lines[1].payload.turn_id).toBe("t1");
  });
});

describe("a conversation in more files than one", () => {
  const base = (id: string, before: number) => ({ history_base: { thread_id: id, end_ordinal_exclusive: before, end_byte_offset: 1 } });

  test("one that went back to an earlier message: what it kept, and what came after", () => {
    put(one, NAME, numbered([meta(THREAD), ...turn(1), user("First"), said("One"), ...turn(2), user("Second"), said("Two")]));
    put(one, `rollout-2026-12-26T10-43-41-${THREAD}_${PART}.jsonl`, numbered([meta(THREAD, base(THREAD, 5)), ...turn(3), user("Second, edited"), said("Better")], 5));
    const { lines } = brought()!;
    expect(words(lines)).toEqual(["user: First", "assistant: One", "user: Second, edited", "assistant: Better"]);
    expect(lines.filter((l) => l.type === "session_meta")).toHaveLength(1);
    expect(lines[0].payload.history_base).toBeUndefined();
    // Back again, before all of it: that part names the one before by its own id.
    put(one, `rollout-2026-12-26T10-44-15-${THREAD}_01a2b306-2abb-7830-80e7-85c305163373.jsonl`, numbered([meta(THREAD, base(PART, 6)), ...turn(4), user("Another way"), said("Fine")], 6));
    expect(words(brought()!.lines)).toEqual(["user: First", "assistant: One", "user: Another way", "assistant: Fine"]);
  });

  test("a fork, from its original's last summary on when that's in the part it took", () => {
    put(one, NAME, numbered([meta(THREAD), ...turn(1), user("First"), summed("First"), world, said("One"), ...turn(2), user("Second")]));
    put(one, `rollout-2026-12-26T10-45-41-${FORK}.jsonl`, numbered([meta(FORK, { ...base(THREAD, 7), forked_from_id: THREAD, forked_from_ordinal_exclusive: 7 }), ...turn(3), user("In the fork")], 7));
    const { copy, lines } = brought(FORK, "note")!;
    expect(copy.summedAt).not.toBeNull();
    expect(words(lines)).toEqual(["user: First", "user: note", "assistant: One", "user: In the fork"]);
    expect(lines[0].payload).not.toHaveProperty("forked_from_id");
    // Without its original there's nothing to go on in.
    rmSync(join(one, "sessions/2026/12/26", NAME));
    expect(portable(FORK, one)).toBeNull();
  });

  test("files Codex packed or archived are found too", () => {
    put(one, `${NAME}.zst`, numbered([meta(THREAD), ...turn(1), user("First"), said("One")]), "archived_sessions");
    const { lines } = brought()!;
    expect(words(lines)).toEqual(["user: First", "assistant: One"]);
  });
});

test("messages between agents say they can't be read", () => {
  put(one, NAME, numbered([
    meta(THREAD), ...turn(1),
    ["response_item", { type: "function_call", namespace: "collaboration", name: "spawn_agent", call_id: "c1", arguments: JSON.stringify({ task_name: "tester", message: SECRET }) }],
    ["response_item", { type: "agent_message", author: "/root/tester", recipient: "/root", content: [{ type: "input_text", text: "Report:" }, { type: "encrypted_content", encrypted_content: SECRET }] }],
    ["response_item", { type: "something_new", encrypted_content: SECRET }],
    ["response_item", { type: "function_call", name: "exec_command", call_id: "c2", arguments: '{"cmd":"echo gAAAA"}' }],
  ]));
  const { lines } = brought()!;
  const items = lines.filter((l) => l.type === "response_item").map((l) => l.payload);
  expect(JSON.parse(items[0].arguments)).toEqual({ task_name: "tester", note: expect.stringContaining("can't be read here") });
  expect(items[1].content).toEqual([{ type: "input_text", text: "Report:" }, { type: "input_text", text: expect.stringContaining("can't be read here") }]);
  expect(items[2].arguments).toBe('{"cmd":"echo gAAAA"}');
  expect(items).toHaveLength(3);
});

describe("files of older versions of Codex", () => {
  const old = (lines: [string, Json][]) => numbered(lines).map(({ ordinal: _, ...l }) => l);

  test("go along whole; a fork has its original's lines in its own file, first line and all", () => {
    put(one, `rollout-2026-12-26T10-45-41-${FORK}.jsonl`, old([meta(FORK, { history_mode: undefined, forked_from_id: THREAD }), meta(THREAD, { history_mode: undefined }), ...turn(1), user("First"), thought, said("One"), ...turn(2), user("In the fork")]));
    const { lines } = brought(FORK)!;
    expect(words(lines)).toEqual(["user: First", "assistant: One", "user: In the fork"]);
    expect(lines.map((l) => l.ordinal)).toEqual(lines.map(() => undefined));
  });

  test("a summary without its history beside it comes with all the lines before, as Codex reads it", () => {
    put(one, NAME, old([meta(THREAD), ...turn(1), user("First"), said("One"), ["compacted", { message: "They asked for a list." }], user("Second")]));
    const { copy, lines } = brought(THREAD, "never used")!;
    expect(copy.summedAt).toBeNull();
    expect(lines.map((l) => l.payload.type ?? l.type)).toEqual(["session_meta", "task_started", "turn_context", "message", "message", "compacted", "message"]);
    expect(lines[5].payload).toEqual({ message: "They asked for a list." });
  });

  test("turns that were taken back stay so, unless they're from before the summary", () => {
    const back = (n: number): [string, Json] => ["event_msg", { type: "thread_rolled_back", num_turns: n }];
    put(one, NAME, old([meta(THREAD), ...turn(1), summed("First"), ...turn(2), user("Second"), back(1), ...turn(3), user("Third")]));
    expect(portable(THREAD, one)).not.toBeNull();
    put(one, NAME, old([meta(THREAD), ...turn(1), user("First"), ...turn(2), summed("First"), ...turn(3), user("Third"), back(3), ...turn(4), user("Fourth")]));
    expect(portable(THREAD, one)).toBeNull();
  });
});

test("what isn't there, or isn't a conversation, isn't brought", () => {
  expect(portable(THREAD, one)).toBeNull();
  expect(portable("../../etc/passwd", one)).toBeNull();
  put(one, NAME, []);
  expect(portable(THREAD, one)).toBeNull();
  writeFileSync(join(one, "sessions/2026/12/26", NAME), "not json\n");
  expect(portable(THREAD, one)).toBeNull();
  // Another conversation's first line: not this one.
  put(one, NAME, numbered([meta(FORK), user("Theirs")]));
  expect(portable(THREAD, one)).toBeNull();
  // Cut off in its last line, as Codex was ended: the rest is there.
  put(one, NAME, numbered([meta(THREAD), ...turn(1), user("First")]));
  writeFileSync(join(one, "sessions/2026/12/26", NAME), `${readFileSync(join(one, "sessions/2026/12/26", NAME), "utf8")}{"timestamp":"2026`);
  expect(words(brought()!.lines)).toEqual(["user: First"]);
});

test("knows OpenAI's refusal of a conversation", () => {
  const refused = (message: string, code: string | null = null) => JSON.stringify({ error: { message, type: "invalid_request_error", param: null, code } });
  const others = refused("The encrypted content gAAA... could not be verified. Reason: Encrypted content organization_id did not match the target organization.", "invalid_encrypted_content");
  expect(refusesConversation(others, false)).toBe(true);
  // Something else about what's in it says so only of a copy that has never worked.
  const missing = refused("Item 'fc_1' of type 'function_call' was provided without its required 'reasoning' item: 'rs_1'.");
  expect([refusesConversation(missing, false), refusesConversation(missing, true)]).toEqual([false, true]);
  // The model, the account or the moment: not the conversation.
  for (const e of [refused("The 'gpt-9' model isn't supported when using Codex with a ChatGPT account."), "You've hit your usage limit.", "stream disconnected before completion"]) expect(refusesConversation(e, true)).toBe(false);
});
