import { expect, test } from "bun:test";
import { fromApp, fromPage, isHost, isItem, isSession } from "@crosstalk/shared/native";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const example = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../../native/protocol/fixtures", name + ".json"), "utf8"));

test("older and additive future hosts keep the known controls", () => {
  const host = { protocol: 1, platform: "ios", app: {version: "1", build: 1}, device: {name: "Test", os: "iOS"},
    draws: [], can: [], post() {}, look: {scheme: "light"} };
  expect(isHost(host)).toBe(true);
  expect(isHost({...host, protocol: 7, draws: ["future"], can: ["future"], extra: true})).toBe(true);
  expect(fromPage(example("future-chrome"))).toBe(true);
  expect(fromPage(example("future"))).toBe(false);
  expect(fromApp({t:"look", scheme:"dark", future:true})).toBe(true);
});

test("malformed native settings and field replies cannot reach the renderer", () => {
  expect(isItem({act:"preferences", label:"Theme", hint:{bad:1}})).toBe(false);
  expect(fromApp({t:"look", scheme:"light", contrast:{}})).toBe(false);
  expect(fromApp({t:"reply", id:"f", value:{button:"find", text:[]}})).toBe(false);
  expect(fromApp({t:"reply", id:"f", value:{button:"find", text:"mint", extra:[]}})).toBe(true);
  expect(fromApp({t:"reply", id:"f", value:null})).toBe(true);
});

test("session replacement must have one home, unique machines and consistent keys", () => {
  const session = example("session");
  const home = session.machines[0];
  const peer = {...home, home:false, key:"https://peer.invalid", url:"https://peer.invalid"};
  for (const machines of [[home, home], [peer], [home, peer, peer], [home, {...peer, key:"elsewhere"}]]) {
    expect(isSession({...session, machines})).toBe(false);
  }
  expect(isSession({...session, machines:[home, peer]})).toBe(true);
  expect(isSession(example("signed-out"))).toBe(true);
});

test("reject invalid required fields, repeated choices, and oversized shared file batches", () => {
  const chrome = example("chrome");
  const alert = example("alert");
  const list = example("list");
  expect(fromPage({...chrome, back: false})).toBe(false);
  expect(fromPage({...list, sections:[{title:"Broken",rows:[]}]})).toBe(false);
  expect(fromPage({...alert, buttons:[alert.buttons[0],alert.buttons[0]]})).toBe(false);
  expect(fromPage({...example("menu"), at:{x:0}})).toBe(false);
  expect(fromPage({t:"badge",count:1.25})).toBe(false);
  expect(fromApp({...example("compose"), attachments:Array(5000).fill({name:"basil",url:"/api/rooms/garden/uploads/basil"})})).toBe(false);
});
