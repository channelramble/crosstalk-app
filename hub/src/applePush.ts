// APNs provider. Loading is opt-in on the hub itself, never from a phone
// request. Only the fixed Apple hosts receive a signed provider request.
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { connect } from "node:http2";
import type { PushPayload } from "./push";
import type { WorkState } from "./workActivity";
import { pushPayload, type SubscriptionKeys } from "./pushPayload";

export type AppleRequest = { host: string; path: string; headers: Record<string,string>; body: string };
type Transport = (request: AppleRequest) => Promise<Response>;

async function deliver(request: AppleRequest): Promise<Response> {
  return new Promise((resolve,reject) => {
    const client = connect(request.host);
    const timer = setTimeout(() => fail(new Error("request timed out")), 30_000);
    function fail(error: Error) {
      clearTimeout(timer);
      client.destroy();
      reject(error);
    }
    client.on("error",fail);
    const stream = client.request({":method":"POST",":path":request.path,...request.headers});
    let status = 0, body = "";
    stream.on("response", h => { status = Number(h[":status"]); });
    stream.on("error", fail);
    stream.on("data", chunk => { if (body.length < 1024) body += chunk.toString("utf8"); });
    stream.on("end", () => {
      clearTimeout(timer);
      client.close();
      if (!status) return reject(new Error("missing response"));
      resolve(new Response(body || null, {status}));
    });
    stream.end(request.body);
  });
}

interface Settings { keyId: string; teamId: string; topic: string; privateKey: string; environment: "sandbox" | "production" }

export class ApplePush {
  private issued = 0;
  private jwt = "";
  private readonly signingKey: KeyObject;
  private readonly host: string;
  private constructor(private settings: Settings, private transport: Transport) {
    if (!/^[0-9A-Z]{10}$/.test(settings.teamId) || !/^[0-9A-Z]{10}$/.test(settings.keyId) ||
      !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(settings.topic) ||
      !["sandbox","production"].includes(settings.environment)) throw Error("Invalid Apple push configuration");
    this.signingKey = createPrivateKey(settings.privateKey);
    if (this.signingKey.asymmetricKeyType !== "ec" || this.signingKey.asymmetricKeyDetails?.namedCurve !== "prime256v1")
      throw Error("Apple push requires a P-256 key");
    this.host = settings.environment === "production" ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com";
  }

  static load(file: string, transport: Transport = deliver) {
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > 8192 ||
        (process.platform !== "win32" && (info.uid !== process.getuid?.() || info.mode & 0o077)))
        throw Error("Restrict the Apple push configuration to its owner");
      return new ApplePush(JSON.parse(readFileSync(fd,"utf8")), transport);
    } finally { closeSync(fd); }
  }

  private authorization() {
    const now = Math.floor(Date.now()/1000);
    if (!this.jwt || this.issued > now || now - this.issued >= 3000) {
      const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const input = part({alg:"ES256",kid:this.settings.keyId}) + "." + part({iss:this.settings.teamId,iat:now});
      const signature = sign("sha256", Buffer.from(input), {key:this.signingKey,dsaEncoding:"ieee-p1363"});
      this.jwt = input + "." + signature.toString("base64url");
      this.issued = now;
    }
    return "bearer " + this.jwt;
  }

  /** `topic`: what it's about (a newer one takes its place). `watch`: the token is the watch app's. */
  async send(token: string, keys: SubscriptionKeys, note: PushPayload, topic: string, watch = false) {
    // APNs caps the whole JSON object at 4096 bytes, including base64 expansion.
    const encrypted = pushPayload(note, keys, 2750).toString("base64url");
    const withdrawal = "t" in note;
    const aps = withdrawal ? {"content-available":1} : {
      alert:{title:"Crosstalk",body:"Something needs your attention."}, "mutable-content":1,
    };
    const body = JSON.stringify({aps,encrypted});
    if (Buffer.byteLength(body) > 4096) throw Error("Notification too large");
    return this.transport({
      host:this.host, path:"/3/device/" + token, body,
      headers:{authorization:this.authorization(),"apns-topic":this.settings.topic + (watch ? ".watchkitapp" : ""),"apns-collapse-id":topic,
        "apns-push-type":withdrawal ? "background" : "alert","apns-priority":withdrawal ? "5" : "10",
        "apns-expiration":String(Math.floor(Date.now()/1000)+86400),"content-type":"application/json"},
    });
  }

  /** One change of a Live Activity, or its end (`state` null). Apple reads this one: it never has a name or a word of a chat. */
  async activity(token: string, state: WorkState | null, staleS: number, urgent: boolean) {
    const now = Math.floor(Date.now() / 1000);
    const aps = state
      ? { timestamp: now, event: "update", "content-state": state, "stale-date": now + staleS }
      : { timestamp: now, event: "end", "dismissal-date": now };
    return this.transport({
      host: this.host, path: "/3/device/" + token, body: JSON.stringify({ aps }),
      headers: { authorization: this.authorization(), "apns-topic": this.settings.topic + ".push-type.liveactivity", "apns-push-type": "liveactivity",
        "apns-priority": urgent ? "10" : "5", "apns-expiration": String(now + staleS), "content-type": "application/json" },
    });
  }
}
