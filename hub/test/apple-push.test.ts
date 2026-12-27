import { expect, spyOn, test } from "bun:test";
import { createECDH, generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { chmodSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testHome } from "./test-home";
import { ApplePush, type AppleRequest } from "../src/applePush";

process.env.CROSSTALK_HOME = testHome;
const { App } = await import("../src/app");
const { startServer } = await import("../src/server");

test("the owner opts into Apple delivery, each device registers itself, and no message or identifier is sent in the clear", async () => {
  const app = new App({dbPath:":memory:", config:{port:0,host:"127.0.0.1",publicUrl:null,workspaceRoot:testHome,maxHopsDefault:5}});
  const server = startServer(app);
  const endpoint = "http://127.0.0.1:"+server.port+"/api/push/apple";
  const file = join(testHome,"apple-push.json");
  const provider = generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const recipient = createECDH("prime256v1");
  const deviceToken = randomBytes(32).toString("hex");
  const keys = {p256dh:recipient.generateKeys().toString("base64url"),auth:randomBytes(16).toString("base64url")};
  const requests: AppleRequest[] = [];
  // No external network. Intercept before opening any socket or testing the sender.
  const load = ApplePush.load;
  const stub = spyOn(ApplePush,"load").mockImplementation(path => load(path,async request => {
    requests.push(request);
    return new Response(null,{status:200});
  }));
  let created = false;
  try {
    const {token} = (await app.auth.pair((await app.auth.createPairingCode()).code,"Test phone","iPhone"))!;
    const api = (method: string, body?: object) => fetch(endpoint,{method,headers:{authorization:"Bearer "+token,
      "content-type":"application/json"},body:body ? JSON.stringify(body) : undefined});
    expect((await fetch(endpoint)).status).toBe(401);
    await app.push.init();
    expect(await (await api("GET")).json()).toEqual({configured:false,subscribed:false});
    expect((await api("PUT",{keys,deviceToken})).status).toBe(409);
    writeFileSync(file,JSON.stringify({keyId:"A".repeat(10),teamId:"B".repeat(10),topic:"invalid.sample",
      privateKey:provider.privateKey.export({type:"pkcs8",format:"pem"}),environment:"sandbox"}),{mode:0o600,flag:"wx"});
    created = true;
    if (process.platform !== "win32") {
      chmodSync(file,0o644);
      expect(() => ApplePush.load(file)).toThrow("Restrict");
      expect(await (await api("GET")).json()).toEqual({configured:false,subscribed:false});
      chmodSync(file,0o600);
    }
    // The hub that was running all along reads it.
    expect(await (await api("GET")).json()).toEqual({configured:true,subscribed:false});
    expect((await api("PUT",{keys,deviceToken:"bad"})).status).toBe(400);
    expect(await (await api("PUT",{keys,deviceToken})).json()).toEqual({configured:true,subscribed:true});
    const note = {title:"Herbs",body:"Plant basil",url:"./#/room/garden",room:"garden",tag:"task_plant"};
    await app.push.send(note);
    const first = requests[0];
    expect(first.host).toBe("https://api.sandbox.push.apple.com");
    expect(first.path).toBe("/3/device/"+deviceToken);
    const parts = first.headers.authorization.slice(7).split(".");
    expect(verify("sha256",Buffer.from(parts.slice(0,2).join(".")),{key:provider.publicKey,dsaEncoding:"ieee-p1363"},
      Buffer.from(parts[2],"base64url"))).toBe(true);
    const frame = JSON.parse(first.body);
    expect(frame.aps["mutable-content"]).toBe(1);
    expect(Buffer.from(frame.encrypted,"base64url").length).toBeGreaterThan(100);
    for (const value of Object.values(note)) expect(first.body).not.toContain(value);
    await app.push.send({...note,body:"a".repeat(3200)});
    expect(Buffer.byteLength(requests[1].body)).toBeLessThan(4096);
    app.push.drop(note.tag);
    await Bun.sleep(20);
    expect(requests[2].headers["apns-collapse-id"]).toBe(first.headers["apns-collapse-id"]);
    expect(requests[2].headers["apns-push-type"]).toBe("background");
    expect(JSON.parse(requests[2].body).aps).toEqual({"content-available":1});
    expect(await (await api("DELETE")).json()).toEqual({configured:true,subscribed:false});
    await app.push.send(note);
    expect(requests.length).toBe(3);
  } finally {
    stub.mockRestore();
    if (created) unlinkSync(file);
    server.stop(true);
    await app.shutdown();
  }
});
