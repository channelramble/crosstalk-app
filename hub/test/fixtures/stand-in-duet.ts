// Claude Duet and its way in, for tests: calls to the connector as Claude makes them (MCP over HTTP, from one of its
// addresses, a tool's answer as a stream), and a program in the entrance's place that says what the test has it say.

import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Said {
  text: string;
  images: { data: string; mimeType: string }[];
  error: boolean;
}

export function standInDuet(at: () => { port: number | null; key: string }, from = "160.79.106.12") {
  let id = 0;
  const post = (body: unknown, o: { key?: string | null; from?: string | null; path?: string; method?: string; signal?: AbortSignal } = {}) => {
    const { port, key } = at();
    const k = o.key === undefined ? key : o.key;
    const ip = o.from === undefined ? from : o.from;
    return fetch(`http://127.0.0.1:${port}${o.path ?? "/mcp"}`, {
      method: o.method ?? "POST",
      headers: { ...(k ? { authorization: `Bearer ${k}` } : {}), ...(ip ? { "crosstalk-door-from": ip } : {}), "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" },
      ...(o.method === "GET" ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      signal: o.signal,
    });
  };
  const ask = async (method: string, params: Json = {}): Promise<Json> => (await post({ jsonrpc: "2.0", id: ++id, method, params })).json();
  /** A tool's answer. */
  const call = async (name: string, args: Json = {}, signal?: AbortSignal): Promise<Said> => {
    const res = await post({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }, { signal });
    if (!res.ok) throw new Error(`${name}: ${res.status}`);
    const text = await res.text();
    const m = JSON.parse(text.split("\n").findLast((l) => l.startsWith("data: "))!.slice(6)) as Json;
    if (m.error) throw new Error(m.error.message);
    const c = m.result.content as Json[];
    return { text: c.filter((x) => x.type === "text").map((x) => x.text).join("\n"), images: c.filter((x) => x.type === "image"), error: !!m.result.isError };
  };
  return {
    post,
    ask,
    call,
    /** Takes the next job; its id, and what it says. */
    next: async () => {
      const { text } = await call("next_job");
      return { id: /^# Job (\S+),/.exec(text)?.[1] ?? "", text };
    },
  };
}

/** The entrance's program: it says each line the test gives it, and writes down how it was started and what it was told. */
export function standInDoor() {
  const dir = mkdtempSync(join(tmpdir(), "ct-door-"));
  const file = (name: string) => join(dir, name);
  writeFileSync(file("says"), "");
  writeFileSync(
    file("door"),
    `#!${process.execPath}
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const at = process.argv[process.argv.indexOf("--dir") + 1];
writeFileSync(${JSON.stringify(file("args"))}, JSON.stringify(process.argv.slice(2)));
writeFileSync(at + "/tailscaled.state", "{}");
mkdirSync(at + "/certs", { recursive: true });
let n = 0;
console.log(JSON.stringify({ state: "starting" }));
setInterval(() => {
  const lines = readFileSync(${JSON.stringify(file("says"))}, "utf8").split("\\n").filter(Boolean);
  for (; n < lines.length; n++) {
    if (lines[n] === "die") process.exit(3);
    console.log(lines[n]);
  }
}, 10);
for await (const line of console) {
  appendFileSync(${JSON.stringify(file("heard"))}, line + "\\n");
  if (line === "sign out") console.log(JSON.stringify({ state: "signed out" }));
}
appendFileSync(${JSON.stringify(file("heard"))}, "closed\\n");
process.exit(0);
`,
    { mode: 0o755 },
  );
  const read = (name: string) => (existsSync(file(name)) ? readFileSync(file(name), "utf8") : "");
  return {
    dir,
    program: file("door"),
    says: (state: string, more: Record<string, unknown> = {}) => appendFileSync(file("says"), `${JSON.stringify({ state, ...more })}\n`),
    dies: () => appendFileSync(file("says"), "die\n"),
    get args(): string[] {
      return JSON.parse(read("args") || "[]");
    },
    get heard(): string[] {
      return read("heard").split("\n").filter(Boolean);
    },
    gone: () => rmSync(dir, { recursive: true, force: true }),
  };
}
