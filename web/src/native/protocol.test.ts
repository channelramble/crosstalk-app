import { test, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fromApp, fromPage, isHost } from "@crosstalk/shared/native";

const examples = join(import.meta.dir, "../../../native/protocol/fixtures");
test("both endpoints recognize the shared examples, tolerate future fields and ignore unknown messages", () => {
  const app = new Set<string>(), page = new Set<string>();
  // (seal.json is no message: the keys and the sealed text that the watch and the hub are both tested with.)
  for (const file of readdirSync(examples).filter(n => n.endsWith(".json") && n !== "seal.json")) {
    const example = JSON.parse(readFileSync(join(examples, file), "utf8"));
    if (fromApp(example)) app.add(example.t);
    if (fromPage(example)) page.add(example.t);
    expect([file, fromApp(example) || fromPage(example)]).toEqual([file, file !== "future.json"]);
  }
  expect([...app].sort()).toEqual(["act","compose","go","look","reply","settings","state"]);
  expect([...page].sort()).toEqual(["alert","badge","chrome","composed","connection","haptic","list","look","menu","open","preview","ready","reply","save","seen","session","setting","share","window"]);
});
test("a notification's address says it's its own machine's chat", () => {
  expect(fromApp({ t: "go", url: "#/room/garden/home" })).toBe(true);
  for (const url of ["#/room/garden/away", "#/room/garden/home/more", "#/room//home", "#/settings/device/home"]) expect(fromApp({ t: "go", url })).toBe(false);
  expect(fromPage({ t: "window", url: "#/room/garden/home" })).toBe(true);
});
test("malformed replies, frames and unsafe navigation have no effect", () => {
  for (const v of [null, {}, { t: "go", url: "https://unknown.invalid/" }, { t: "go", url: "#/room/../../pair" },
    { t: "act", act: {} }, { t: "reply", id: "a", error: "", value: true },
    { t: "compose", room: null, text: "", attachments: [], id: 4 }, { t: "settings" }, { t: "settings", items: [{ act: "a" }] },
    { t: "compose", room: null, text: "", attachments: [{ url: "file:///no", name: "file" }] }]) expect(fromApp(v)).toBe(false);
  expect(fromPage({ t: "open", url: "javascript:bad()" })).toBe(false);
  expect(isHost({ protocol: 0 })).toBe(false);
});
