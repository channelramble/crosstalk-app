import { expect, test } from "bun:test";
import { choiceWords } from "./chatSettings";

const MODELS = [
  { id: "opus", resolvedModel: "claude-opus-5-5", label: "Opus 5.5", description: "", isDefault: true, efforts: ["low", "high"], defaultEffort: null },
  { id: "sonnet", resolvedModel: "claude-sonnet-5", label: "Sonnet 5", description: "", isDefault: false, efforts: ["low", "high"], defaultEffort: null },
];

test("what new chats start with names the model, also when it was saved by its full name", () => {
  expect(choiceWords("claude", { model: "sonnet", effort: "high", permissionMode: "edits" }, MODELS, { permissions: true })).toBe("Sonnet 5 · High · Can edit");
  // "Use these for new chats too" saves the concrete model a chat runs: the list still says its name.
  expect(choiceWords("claude", { model: "claude-sonnet-5", effort: "high", permissionMode: "edits" }, MODELS, { permissions: true })).toBe("Sonnet 5 · High · Can edit");
  expect(choiceWords("claude", { model: "", effort: "", permissionMode: "ask" }, MODELS)).toBe("Claude Code's default model (Opus 5.5)");
  expect(choiceWords("claude", { model: "my-own-model", effort: "", permissionMode: "ask" }, MODELS)).toBe("my-own-model");
});
