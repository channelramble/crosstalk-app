import { expect, test } from "bun:test";
import { outUntil, type AgentAccount, type Message, type ModelOption, type SwitchPlan } from "@crosstalk/shared";
import { asDefaults } from "./chatSettings";
import { hiddenWords, withHidden } from "./hidden";
import { carriesOnFirst, fullestLimit, goesToLine, modelOut, startsOn, switchRows, toldLines, whoCanGoOn } from "./switchAgent";

test("an account can still answer when only one model, expired windows, or extra usage ran out", () => {
  const windows = [
    { label: "Weekly (Fable)", usedPercent: 100, resetsAt: 1000 },
    { label: "5-hour", usedPercent: 100, resetsAt: 200 },
    { label: "Extra usage", usedPercent: 100, resetsAt: null },
    { label: "Weekly", usedPercent: 77, resetsAt: 1200 },
  ];
  expect(outUntil(windows, [], 300)).toBeUndefined();
  expect(modelOut(windows, "claude-fable", 300)).toContain("Fable");
  expect(modelOut(windows, "claude-opus", 300)).toBeNull();
  expect(fullestLimit(windows, 300)).toEqual(windows[3]);
  expect(outUntil(windows, [{ label: "Weekly", kind: "usage", resetsAt: 1500 }], 100)).toBe(1500);
});

test("an agent's own account goes by its name once there's another plan beside it, whichever agent it is", () => {
  const account = (over: Partial<AgentAccount>): AgentAccount => ({ provider: "claude", id: "default", label: "Main", signedIn: true, account: null, plan: null, authMethod: null, error: null, checkedAt: 0, ...over });
  const names = (accounts: AgentAccount[]) => switchRows({ accounts, providers: { claude: { installed: true }, codex: { installed: true } } }).map((r) => `${r.title} / ${r.name}`);
  const mains = [account({}), account({ provider: "codex" })];
  expect(names([...mains, account({ provider: "codex", id: "work", label: "Work" }), account({ id: "key", label: "API key", kind: "apikey" })])).toEqual([
    "Claude Code / Claude Code",
    "Claude Code · API key / Claude Code (API key)",
    "Codex · Main / Codex (Main)",
    "Codex · Work / Codex (Work)",
  ]);
});

test("an account that's signed out can be picked, to sign in to, and says so in the words Accounts has", () => {
  const account = (over: Partial<AgentAccount>): AgentAccount => ({ provider: "claude", id: "default", label: "Main", signedIn: true, account: null, plan: null, authMethod: null, error: null, checkedAt: 0, ...over });
  const accounts = [
    account({}),
    account({ id: "key", label: "API key", kind: "apikey", signedIn: false }),
    account({ id: "work", label: "Work", signedIn: false }),
    account({ provider: "codex", signedIn: false }),
    account({ provider: "codex", id: "work", label: "Work" }),
  ];
  const rows = switchRows({ accounts, providers: { claude: { installed: true }, codex: { installed: true } } });
  expect(rows.map((r) => [r.name, r.why, r.signIn])).toEqual([
    ["Claude Code (Main)", null, false],
    ["Claude Code (API key)", "Key was refused", false],
    ["Claude Code (Work)", "Not signed in", true],
    ["Codex (Main)", "Not signed in", true],
    ["Codex (Work)", null, false],
  ]);
  // Those that can answer, then those to sign in to, then the rest.
  expect(whoCanGoOn(rows, { provider: "claude", config: {} }).map((r) => r.name)).toEqual(["Codex (Work)", "Claude Code (Work)", "Codex (Main)", "Claude Code (API key)"]);
  // An agent that isn't on the machine can't be signed in to.
  expect(switchRows({ accounts: [], providers: { codex: { installed: false } } }).some((r) => r.signIn)).toBe(false);
});

test("returning to an agent remembers the selected effort if the model supports it", () => {
  const to = { provider: "codex" as const, account: "default", where: null, model: null };
  const member = { provider: "claude" as const, model: "opus", config: { effort: "high" } };
  const model: ModelOption = { id: "model-a", label: "A", description: null, isDefault: true, efforts: ["high", "ultra"], defaultEffort: null };
  const ran = { model: model.id, effort: "ultra" };
  expect(startsOn(to, { member, ran, models: [model] })).toEqual(ran);
  expect(startsOn(to, { member, ran, models: [{ ...model, efforts: ["low"] }] })).toEqual({ model: model.id, effort: "" });
  expect(startsOn(to, { member, ran: null, models: [model] })).toEqual({ model: "", effort: "" });
});

test("the preview says what's told in full, what isn't and what stays hidden, and respects a deliberate stop", () => {
  const plan: SwitchPlan = { same: false, back: false, ran: null, messages: 7, whole: 5, steps: 3, hidden: 1, tokens: 1200, window: 12000, record: true, unfinished: "limit" };
  expect(toldLines(plan, "Codex", "GPT-5.6")).toEqual([
    "Codex is told this chat so far: 5 of 7 messages in full, the rest shortened or left out, and 3 steps. It can look up the rest whenever it needs it.",
    "That takes about 10% of what GPT-5.6 can remember.",
    "The message hidden here stays hidden from it.",
  ]);
  expect(toldLines({ ...plan, whole: 7, tokens: 0, hidden: 2 }, "Codex")).toEqual(["Codex is told this chat so far: 7 messages and 3 steps.", "The 2 messages hidden here stay hidden from it."]);
  // A chat kept private from other agents has no file of all of it.
  expect(toldLines({ ...plan, whole: 0, steps: 0, tokens: 0, hidden: 0, record: false }, "Codex")).toEqual(["Codex is told this chat so far: 7 messages, shortened."]);
  expect(carriesOnFirst("limit")).toBe(true);
  expect(carriesOnFirst("stopped")).toBe(false);
  expect(carriesOnFirst(null)).toBe(false);
});

test("with nothing said yet there's nothing to tell, and one that comes back is told what it missed", () => {
  const plan: SwitchPlan = { same: false, back: false, ran: null, messages: 0, whole: 0, steps: 0, hidden: 0, tokens: 0, window: 1000, record: true, unfinished: null };
  expect(toldLines(plan, "Codex")).toEqual([]);
  expect(toldLines({ ...plan, back: true }, "Codex")).toEqual(["Codex goes on from an earlier conversation here, and knows what was said up to then.", "Nothing was said here since."]);
  expect(toldLines({ ...plan, back: true, messages: 2, whole: 2 }, "Codex").at(-1)).toBe("It's told what was said since: 2 messages.");
  expect(toldLines({ ...plan, back: true, hidden: 1 }, "Codex").at(-1)).toBe("The message hidden here stays hidden from it.");
});

test("where the chat goes is said when that changes", () => {
  const claude = { goesTo: "Anthropic", where: null };
  expect(goesToLine({ goesTo: "OpenAI", where: null }, claude)).toBe("From here on, this chat goes to OpenAI.");
  expect(goesToLine(claude, claude)).toBeNull();
  expect(goesToLine({ goesTo: null, where: "local" }, claude, "Mac mini")).toBe("It runs on Mac mini, so from here on the chat stays there.");
});

test("another Claude account goes on in the same conversation, and the preview says what that takes", () => {
  const plan: SwitchPlan = { same: true, back: false, ran: null, messages: 0, whole: 0, steps: 0, hidden: 0, tokens: 420_000, window: 1_000_000, record: false, unfinished: null, rereads: "plan" };
  expect(toldLines(plan, "Claude Code (Work)", "Opus 5.6")).toEqual([
    "Claude Code (Work) goes on in this same conversation, and knows all of it.",
    "That takes about 42% of what Opus 5.6 can remember.",
    "Its first reply reads all of it again, so it uses more of its plan than usual.",
  ]);
  expect(toldLines({ ...plan, rereads: "key" }, "Claude Code (Key)").at(-1)).toContain("costs more than usual");
  const { rereads: _none, ...settings } = plan;
  expect(toldLines({ ...settings, tokens: 0 }, "Claude Code")).toEqual(["Claude Code goes on in this same conversation, and still knows all of it."]);
});

test("the preview names what the last agent still has going, which the switch ends", () => {
  const plan: SwitchPlan = { same: false, back: false, ran: null, messages: 1, whole: 1, steps: 0, hidden: 0, tokens: 0, window: null, record: true, unfinished: null, ends: 'the command "npm run dev" and a prompt scheduled for later' };
  const line = `Switching ends what's still going here: ${plan.ends}.`;
  expect(toldLines(plan, "Codex")).toEqual(["Codex is told this chat so far: 1 message.", line]);
  expect(toldLines({ ...plan, same: true }, "Claude Code")).toEqual(["Claude Code goes on in this same conversation, and still knows all of it.", line]);
});

test("hiding leaves unrelated messages alone, and says who has read it and where its files are", () => {
  const before = [{ id: "p", authorKind: "human", text: "/api/rooms/r1/uploads/file" }, { id: "a", authorKind: "agent", text: "Done." }, { id: "b" }] as Message[];
  const messages = withHidden(before, ["p", "a"], 42);
  expect(messages[2]).toBe(before[2]);
  expect(messages[1].hiddenAt).toBe(42);
  const result = hiddenWords(before[0], { messages: messages.slice(0, 2), knows: ["Codex"] }, true);
  expect(result).toEqual({ level: "warn", text: "Hidden from other models, with the answer to it. Codex has read it already, and can't unread it. The files stay in the chat's folder, where any agent here can open them." });
  expect(withHidden(messages, ["p", "a"], null)).toEqual(before);
});

test("hiding says who keeps it, and what went with it", () => {
  const prompt = { id: "p", authorKind: "human", text: "Plan it" } as Message;
  const answer = { id: "a", authorKind: "agent", text: "Done." } as Message;
  // Crosstalk's own line about that reply went too: it isn't an answer.
  const line = { id: "s", authorKind: "system", text: "Codex's process ended." } as Message;
  const to = (hiddenFor: string[]) => [{ ...prompt, hiddenFor }, answer, line];
  const said = (m: Message, messages: Message[], hidden = true) => hiddenWords(m, { messages, knows: [] }, hidden).text;
  expect(said(prompt, to(["m1"]))).toBe("Hidden from other models, with the answer to it. Only the model it was sent to keeps it.");
  expect(said(prompt, [...to(["m1", "m2"]), { ...answer, id: "b" }])).toBe("Hidden from other models, with the 2 answers to it. Only the models it was sent to keep it.");
  // A copy of a group chat: its messages were for the agents of the original.
  expect(said(prompt, to([]))).toBe("Hidden from other models, with the answer to it.");
  expect(said(answer, [answer, line])).toBe("Hidden from other models. Only the model that wrote it keeps it.");
  expect(said(prompt, [prompt, answer], false)).toBe("Other models here can read it again, with the answer to it.");
  expect(said(answer, [answer], false)).toBe("Other models here can read it again.");
});

test("saving settings for new chats cannot turn on command auto-accept", () => {
  const member = { permissionMode: "full" as const, autoAcceptCommands: true, model: null, config: {} };
  expect(asDefaults(member)).not.toHaveProperty("autoAcceptCommands");
});
