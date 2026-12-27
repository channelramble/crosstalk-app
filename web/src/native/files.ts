import { ATTACHMENT_URL, FOLDER_URL } from "../links";

// Keep the extension visible, even when shortening a multibyte label. Reserve space
// for the desktop-safe suffix and stay under the shortest host's UTF-8 byte limit.
function displayName(value: string) {
  const safe = value.replace(/[\p{Cc}\p{Cf}\p{Cs}/\\:*?"<>|]/gu, "_").replace(/[.\s]+$/u, "");
  const bytes = new TextEncoder().encode(safe);
  let first = Math.max(0, bytes.length - 220);
  while ((bytes[first] & 0xc0) === 0x80) first++;
  let name = new TextDecoder().decode(bytes.subarray(first)).replace(/^[.\s]+/u, "") || "download";
  if (/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name)) name = "_" + name;
  if (/\.(?:lnk|url|desktop|command)$/i.test(name)) name += ".download";
  return name;
}

// Address only a download action the hub actually provides. The host checks
// the session again and fetches the result itself without following redirects.
export function fileRequest(path: string, name: string, origin: string, paired: string[]) {
  if (!paired.includes(origin) || !path.startsWith("/api/") || /[\\#]/.test(path)) return;
  // The one thing URL writes its own way in a query: an apostrophe, which encodeURIComponent leaves as it is.
  const at = path.indexOf("?");
  const written = at < 0 ? path : path.slice(0, at) + path.slice(at).replaceAll("'", "%27");
  let url: URL;
  try {
    if (/\p{Cc}/u.test(decodeURIComponent(path))) return;
    url = new URL(path, origin);
  } catch { return; }
  if (url.origin !== origin || url.href !== origin + written || url.username || url.password) return;
  const file = url.pathname;
  const query = url.searchParams;
  const single = (key: string) => [...query].length === 1 && !!query.get(key);
  const download = (!url.search && (ATTACHMENT_URL.test(file) || /^\/api\/chats\/[\w-]+\/export\.md$/.test(file))) ||
    (FOLDER_URL.test(file) && single("file")) || (/^\/api\/rooms\/[\w-]+\/files$/.test(file) && single("path"));
  if (!download) return;
  return { url: url.href, name: displayName(name) };
}
