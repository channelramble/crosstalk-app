// Execute the real native bootstrap with synthetic windows. No browser profile or live hub.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(0, "utf8");
function boot(address, top = true) {
  let listener, keydown;
  const sent = [];
  const window = { addEventListener(kind,fn) { assert.equal(kind, "keydown"); keydown = fn; }, chrome: { webview: {
    addEventListener(kind, fn) { assert.equal(kind, "message"); listener = fn; },
    postMessage(value) { sent.push(value); },
  } } };
  window.top = top ? window : {};
  const disk = new Map();
  class Storage {
    getItem(k) { return disk.get(k) ?? null; }
    setItem(k, v) { disk.set(k, v); }
    removeItem(k) { disk.delete(k); }
    clear() { disk.clear(); }
  }
  window.localStorage = new Storage();
  runInNewContext(source, { window, location: new URL(address), Storage, URL, queueMicrotask });
  return { window, sent, listener, keydown, disk };
}

for (const [address, top] of [
  ["https://hub.invalid/", false], ["https://other.invalid/"], ["https://hub.invalid:4000/"],
  ["http://hub.invalid/"], ["https://hub.invalid/?download=file"], ["https://hub.invalid/files/file"],
]) {
  const { window, listener } = boot(address, top);
  assert.equal("crosstalkNative" in window, false);
  assert.equal("crosstalkNativeSession" in window, false);
  assert.equal(listener, undefined);
}

const { window, listener, sent } = boot("https://hub.invalid/#/room/garden");
const host = window.crosstalkNative;
assert.equal(host.can.filter(name => /^update\.windows-(x64|arm64)$/.test(name)).length, 1);
assert.ok(Object.isFrozen(host) && Object.isFrozen(host.draws));
assert.ok(Object.isFrozen(host.previews) && host.previews.includes("pdf") && host.previews.includes("png"));
assert.ok(!host.previews.includes("exe") && !host.previews.includes("svg") && !("previews" in host.app));
const alerts = host.app.settings.find(row => row.about === "notifications");
assert.equal(alerts.act, "windows.notifications");
assert.equal(alerts.on, true);
const session = window.crosstalkNativeSession;
assert.equal(session.t, "session");
assert.ok(host.device.name.length && host.can.includes("listOutlines"));
assert.deepEqual(JSON.parse(JSON.stringify(session.machines)), [
  { key: "", name: host.device.name, url: "https://hub.invalid", token: "demo-token", home: true },
]);
assert.ok(delete window.crosstalkNativeSession);
assert.equal("crosstalkNativeSession" in window, false);
host.post({}); host.post("ready");
assert.deepEqual(sent, ["ready"]);
const received = [];
window.crosstalkNativeReceive = value => received.push(value);
listener({ data: {} }); listener({ data: "hello" });
assert.deepEqual(received, ["hello"]);
assert.equal(window.localStorage.getItem("crosstalk.conn.v1"), null);
const old = boot("https://hub.invalid/");
const storage = old.window.localStorage;
assert.equal(JSON.parse(storage.getItem("crosstalk.conn.v1")).token, "demo-token");
storage.setItem("crosstalk.machines.v1", storage.getItem("crosstalk.machines.v1"));
storage.setItem("draft", "Garden");
await Promise.resolve();
assert.equal(old.sent.length, 1);
assert.equal(JSON.parse(old.sent[0]).machines[0].token, "demo-token");
assert.deepEqual([...old.disk], [["draft", "Garden"]]);
storage.removeItem("crosstalk.conn.v1");
storage.removeItem("crosstalk.machines.v1");
await Promise.resolve();
assert.deepEqual(JSON.parse(old.sent[1]).machines, []);
console.log("Windows document bootstrap, legacy memory-only storage and messaging passed.");

const other = boot("https://hub.invalid/");
const keys = [{ act: "find", rev: 5, control: true, shift: false, alt: false, key: 70 }];
const packet = items => ({ data: JSON.stringify({ t: "windows.keys", items }) });
other.listener(packet(keys));
let consumed = 0;
const key = { keyCode: 70, ctrlKey: true, shiftKey: false, altKey: false, isTrusted: true,
  preventDefault() { consumed++; }, stopImmediatePropagation() {} };
for (const ignore of [{ isTrusted: false }, { isComposing: true }, { keyCode: 80 }, { shiftKey: true },
  {target: {closest: () => true}}, {metaKey: true}]) other.keydown({ ...key, ...ignore });
assert.equal(consumed, 0);
other.keydown(key);
other.listener(packet([]));
other.keydown(key);
assert.equal(consumed, 1);
assert.deepEqual(JSON.parse(other.sent.at(-1)), { t: "windows.key", rev: 5, act: "find" });
assert.equal(sent.length, 1);
console.log("Window-local browser focus shortcuts, terminal exclusion and retirement passed.");
