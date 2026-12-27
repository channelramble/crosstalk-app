import { createCipheriv, createECDH, ECDH, hkdfSync, randomBytes } from "node:crypto";
import type { PushPayload } from "./push";

export type SubscriptionKeys = { p256dh: string; auth: string };

/** Raw uncompressed P-256 key and the 16-byte authentication secret from PushSubscription.toJSON(). */
export function subscriptionKeys(value: unknown): SubscriptionKeys | null {
  if (value == null) return null;
  const { p256dh, auth } = value as Partial<SubscriptionKeys>;
  if (typeof p256dh !== "string" || typeof auth !== "string" || !/^[\w-]{87}=?$/.test(p256dh) || !/^[\w-]{22}(?:==)?$/.test(auth)) return null;
  const publicKey = Buffer.from(p256dh, "base64url");
  if (publicKey[0] !== 4) return null;
  try {
    ECDH.convertKey(publicKey, "prime256v1");
    return { p256dh, auth };
  } catch { return null; }
}

// RFC 8291 §§3–4. One final RFC 8188 record per push. This ephemeral key is independent of VAPID.
export function pushPayload(note: PushPayload, keys: SubscriptionKeys, maxText = 3993): Buffer {
  const receiver = Buffer.from(keys.p256dh, "base64url");
  const sender = createECDH("prime256v1");
  const publicKey = sender.generateKeys();
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), receiver, publicKey]);
  const ikm = Buffer.from(hkdfSync("sha256", sender.computeSecret(receiver), Buffer.from(keys.auth, "base64url"), info, 32));
  const salt = randomBytes(16);
  const derive = (label: string, size: number) => Buffer.from(hkdfSync("sha256", ikm, salt, `Content-Encoding: ${label}\0`, size));
  const cipher = createCipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
  const header = Buffer.alloc(21);
  salt.copy(header);
  header.writeUInt32BE(4096, 16);
  header[20] = publicKey.length;
  // Never truncate JSON or offer approval for an instruction whose text didn't fit.
  let text = Buffer.from(JSON.stringify(note));
  if (text.length > maxText && "url" in note) text = Buffer.from(JSON.stringify({ title: "Crosstalk", body: "Open the chat to see the full message.", url: note.url.slice(0, 256), tag: note.tag.slice(0, 128), request: note.request, question: note.question }));
  if (text.length > maxText) throw new Error("Push payload too large");
  return Buffer.concat([header, publicKey, cipher.update(text), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
}
