// How an Apple Watch and this hub talk in private. A watch can't join the person's tailnet, and Apple lets its apps make
// ordinary HTTPS requests only, so what it asks may pass through anyone: the iPhone beside it, or an address the whole
// internet can reach (watchDoor.ts). Yet "Approve" on it starts a command on this machine. So nothing between the two is
// trusted: every request and every answer is sealed with keys only the two of them can work out.
//
// Each has a P-256 key. The watch makes its own and never gives it away (it lives in its Secure Enclave, where there is
// one); the iPhone carries the public halves across when it adds the watch. What the two keys agree on (ECDH, then HKDF
// with SHA-256) makes one AES-256-GCM key for what's asked and another for what's answered. A request says which watch
// it's from and when it was made, both sealed in with it; its answer is tied to that one request.
//
// The watch's half is native/apple/Watch/Seal.swift; the fixture both are tested with is native/protocol/fixtures/seal.json.

import { createCipheriv, createDecipheriv, createECDH, ECDH, hkdfSync, randomBytes } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";

/** What goes over the air. `id`: the watch's sign-in; `at`: when it was asked (ms); `iv` and `box`: base64url. */
export interface Envelope {
  v: 1;
  id: string;
  at: number;
  iv: string;
  box: string;
}
export type Answer = Pick<Envelope, "iv" | "box">;
export interface SealKeys {
  ask: Buffer;
  answer: Buffer;
}

const CURVE = "prime256v1";
/** What's sealed is JSON, packed: a request is at most a long dictation, an answer some pages of a chat. */
const MOST = 1024 * 1024;

/** A watch's public key as it sends it (65 bytes, uncompressed), or null when it isn't a point of the curve. */
export function publicKey(value: unknown): string | null {
  if (typeof value !== "string" || !/^[\w-]{87}$/.test(value)) return null;
  const raw = Buffer.from(value, "base64url");
  if (raw.length !== 65 || raw[0] !== 4) return null;
  try {
    ECDH.convertKey(raw, CURVE);
    return value;
  } catch {
    return null;
  }
}

/** The keys this hub (`own`: its private key) shares with a watch. */
export function sealKeys(own: Buffer, watch: string): SealKeys {
  const me = createECDH(CURVE);
  me.setPrivateKey(own);
  const theirs = Buffer.from(watch, "base64url");
  const agreed = me.computeSecret(theirs);
  // Both public keys go in, the watch's first: the same secret never means the same keys to another pair.
  const salt = Buffer.concat([theirs, me.getPublicKey()]);
  const key = (use: string) => Buffer.from(hkdfSync("sha256", agreed, salt, `crosstalk watch 1 ${use}`, 32));
  return { ask: key("ask"), answer: key("answer") };
}

/** The words a request is bound to: another watch's id or another time and it doesn't open. */
export const askedBy = (e: Pick<Envelope, "id" | "at">) => `${e.id}\n${e.at}`;
/** An answer opens only for the request it answers. */
export const answerTo = (e: Pick<Envelope, "id" | "at" | "iv">) => `${askedBy(e)}\n${e.iv}`;

export function seal(key: Buffer, value: unknown, bound: string, iv = randomBytes(12)): Answer {
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(bound));
  const box = Buffer.concat([cipher.update(deflateRawSync(Buffer.from(JSON.stringify(value)))), cipher.final(), cipher.getAuthTag()]);
  return { iv: iv.toString("base64url"), box: box.toString("base64url") };
}

/** What's in the box, or null when it was sealed by someone else, for something else, or changed on its way. */
export function unseal(key: Buffer, e: Answer, bound: string): unknown {
  try {
    const box = Buffer.from(e.box, "base64url");
    const cut = box.length - 16;
    if (cut < 1) return null;
    const open = createDecipheriv("aes-256-gcm", key, Buffer.from(e.iv, "base64url"));
    open.setAAD(Buffer.from(bound));
    open.setAuthTag(box.subarray(cut));
    const packed = Buffer.concat([open.update(box.subarray(0, cut)), open.final()]);
    return JSON.parse(inflateRawSync(packed, { maxOutputLength: MOST }).toString("utf8"));
  } catch {
    return null;
  }
}

/** What arrived, read as an envelope; null for anything else. */
export function envelope(value: unknown): Envelope | null {
  const e = value as Partial<Envelope> | null;
  if (!e || typeof e !== "object" || e.v !== 1) return null;
  if (typeof e.id !== "string" || !/^d_[\w-]{4,64}$/.test(e.id) || !Number.isSafeInteger(e.at)) return null;
  if (typeof e.iv !== "string" || !/^[\w-]{16}$/.test(e.iv) || typeof e.box !== "string" || !/^[\w-]{24,}$/.test(e.box)) return null;
  return { v: 1, id: e.id, at: e.at!, iv: e.iv, box: e.box };
}
