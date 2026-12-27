import { test, expect } from "bun:test";
import { fileRequest } from "./files";

const here = "https://studio.invalid";
const other = "https://garden.invalid:8443";
const path = "/api/rooms/garden/uploads/guide.pdf";

test("native files stay on the selected paired machine, with no credentials or path in the display name", () => {
  const get = (p: string, host = other) => fileRequest(p, "../guide.pdf", host, [here,other]);
  expect(get(path)).toEqual({url: other + path, name:"_guide.pdf"});
  for (const p of ["/api/chats/garden/export.md","/api/rooms/garden/files?path=herbs%2Fspring.txt",
    "/api/rooms/garden/folders/plans/beds?file=herbs%2Fsummer.txt"]) expect(get(p)?.url).toBe(other + p);
  // A name with an apostrophe: in a query URL writes it as %27, in a path it stays.
  expect(get("/api/rooms/garden/files?path=herbs%2F" + encodeURIComponent("it's spring.txt"))?.url).toBe(other + "/api/rooms/garden/files?path=herbs%2Fit%27s%20spring.txt");
  expect(get("/api/rooms/garden/folders/plans/beds?file=" + encodeURIComponent("'beds'.txt"))?.url).toBe(other + "/api/rooms/garden/folders/plans/beds?file=%27beds%27.txt");
  expect(get("/api/rooms/garden/uploads/it's.png")?.url).toBe(other + "/api/rooms/garden/uploads/it's.png");
  for (const p of ["/api/devices", "//studio.invalid"+path, path+"?token=value", path+"#fragment", "/api/chats/garden/export",
    "/api/rooms/garden/uploads/..", "/api/rooms/garden/uploads/%2e%2e", "/api/rooms/garden/uploads/one%2ftwo",
    "/api/rooms/garden/files?path=one&path=two", "/api/rooms/garden/files?path="]) expect(get(p)).toBeUndefined();
  for (const host of [here+":4321","https://unpaired.invalid","https://garden.invalid","http://garden.invalid:8443"]) expect(get(path,host)).toBeUndefined();
});

import { fromApp } from "@crosstalk/shared/native";
test("shared file names accept spaces and unicode, never a path or a malformed escape", () => {
  const accepts = (name: string) => fromApp({t:"compose", room:"garden", machine:"", text:"", attachments:[
    {name:"Planting guide", url:"/api/rooms/garden/uploads/"+name}
  ]});
  for (const name of ["Guide%20for%20spring.pdf","%E8%8A%B1.png"]) expect(accepts(name)).toBe(true);
  for (const name of ["..","%2e%2e","%2Fetc","test%5cfile", "%00name", "%notvalid", "a/b"]) expect(accepts(name)).toBe(false);
});
