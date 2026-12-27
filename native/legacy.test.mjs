import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function launch({paired = true, subframe = false} = {}) {
  const sent = [], disk = new Map();
  class Storage {
    getItem(key) { return disk.get(key) ?? null; }
    setItem(key,value) { disk.set(key,value); }
    removeItem(key) { disk.delete(key); }
    clear() { disk.clear(); }
  }
  const url = "https://studio.invalid";
  const page = {Storage,URL,localStorage:new Storage(),location:{origin:url},queueMicrotask,
    crosstalkNative:{post:json => sent.push(JSON.parse(json))},
    crosstalkNativeSession:paired ? { machines:[{key:"",url,home:true,token:"fixture",name:"Studio"}] } : undefined};
  page.window = page;
  page.top = subframe ? {} : page;
  const original = Storage.prototype.getItem;
  runInNewContext(readFileSync(new URL("./legacy.js",import.meta.url),"utf8"),page);
  return {page,storage:page.localStorage,disk,sent,installed:Storage.prototype.getItem !== original};
}
const one = "crosstalk.conn.v1", many = "crosstalk.machines.v1";

test("don't intercept other origins without an injected session or any subframes", () => {
  assert.equal(launch({paired:false}).installed,false);
  assert.equal(launch({subframe:true}).installed,false);
});
test("current page consumes its session once", () => {
  const {storage,page,disk} = launch();
  delete page.crosstalkNativeSession;
  storage.setItem(one,"ignored");
  assert.equal(storage.getItem(one),null);
  assert.equal(storage.getItem(many),null);
  assert.equal(disk.size,0);
});
test("legacy auth stays in memory through profile changes and clears all machines on sign-out", async () => {
  const {storage,page,disk,sent} = launch();
  const value = storage.getItem(many);
  assert.equal(JSON.parse(value).list[0].token,"fixture");
  assert.equal(JSON.parse(storage.getItem(one)).baseUrl,"");
  assert.equal("crosstalkNativeSession" in page,false);
  storage.setItem(many,value);
  storage.setItem(one,storage.getItem(one));
  storage.setItem("theme","Paper");
  await Promise.resolve();
  assert.equal(sent.length,1);
  assert.equal(sent[0].machines[0].url,page.location.origin);
  assert.deepEqual([...disk],[["theme","Paper"]]);
  storage.removeItem(one);
  storage.removeItem(many);
  await Promise.resolve();
  assert.deepEqual(sent.at(-1),{t:"session",machines:[]});
  assert.equal(storage.getItem(one),null);
});
