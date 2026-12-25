import { expect, test } from "bun:test";
import type { Message, ModelOption, SwitchPlan } from "@crosstalk/shared";
import { asDefaults } from "./chatSettings";
import { hiddenWords, withHidden } from "./hidden";
import { carriesOnFirst, fullestLimit, modelOut, outUntil, startsOn, toldLines } from "./switchAgent";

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

test("returning to an agent remembers the selected effort if the model supports it", () => {
  const to = { provider: "codex" as const, account: "default", where: null, model: null };
  const member = { provider: "claude" as const, model: "opus", config: { effort: "high" } };
  const model: ModelOption = { id: "model-a", label: "A", description: null, isDefault: true, efforts: ["high", "ultra"], defaultEffort: null };
  const ran = { model: model.id, effort: "ultra" };
  expect(startsOn(to, { member, ran, models: [model] })).toEqual(ran);
  expect(startsOn(to, { member, ran, models: [{ ...model, efforts: ["low"] }] })).toEqual({ model: model.id, effort: "" });
  expect(startsOn(to, { member, ran: null, models: [model] })).toEqual({ model: "", effort: "" });
});

test("a handoff preview explains shortened and hidden messages and respects a deliberate stop", () => {
  const plan: SwitchPlan = { same: false, back: false, ran: null, messages: 7, whole: 5, steps: 3, hidden: 1, tokens: 1200, window: 12000, record: true, unfinished: "limit" };
  const lines = toldLines(plan, "Codex").join(" ");
  expect(lines).toContain("2 messages will be shortened");
  expect(lines).toContain("look up");
  expect(lines).toContain("10%");
  expect(lines).toContain("1 hidden message stays out");
  expect(carriesOnFirst("limit")).toBe(true);
  expect(carriesOnFirst("stopped")).toBe(false);
  expect(carriesOnFirst(null)).toBe(false);
});

test("hiding leaves unrelated messages alone and warns about files and prior recipients", () => {
  const before = [{ id: "p", authorKind: "human", text: "/api/rooms/r1/uploads/file" }, { id: "a" }, { id: "b" }] as Message[];
  const messages = withHidden(before, ["p", "a"], 42);
  expect(messages[2]).toBe(before[2]);
  expect(messages[1].hiddenAt).toBe(42);
  const result = hiddenWords(before[0], { messages: messages.slice(0, 2), knows: ["Codex"] }, true);
  expect(result.level).toBe("warn");
  expect(result.text).toContain("Message and reply");
  expect(result.text).toContain("Codex already received it");
  expect(result.text).toContain("shared folder");
  expect(withHidden(messages, ["p", "a"], null)).toEqual(before);
});

test("saving settings for new chats cannot turn on command auto-accept", () => {
  const member = { permissionMode: "full" as const, autoAcceptCommands: true, model: null, config: {} };
  expect(asDefaults(member)).not.toHaveProperty("autoAcceptCommands");
});
