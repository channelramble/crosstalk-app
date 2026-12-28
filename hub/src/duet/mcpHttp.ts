// A tool server Claude on the web reaches (MCP over Streamable HTTP, stateless): what stands behind a custom connector on
// claude.ai, where Claude Duet works. One address takes everything: a request's answer is JSON, or, for a tool call
// that may wait (for a job, a command, the person), a stream that keeps the line alive until the answer is there.

import { timingSafeEqual, createHash } from "node:crypto";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface WebTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}

/** A tool's answer: text, and pictures the model can look at. */
export interface WebAnswer {
  text: string;
  images?: { data: string; mimeType: string }[];
  error?: boolean;
}

export interface WebCall {
  /** Ends when the caller hangs up. */
  signal: AbortSignal;
  /** What to do when the answer couldn't be given: the caller was gone by then. */
  lost(then: () => void): void;
}

export interface WebServer {
  name: string;
  title: string;
  version: string;
  instructions: string;
  tools: WebTool[];
  /** Whether a key is the right one. */
  allowed(key: string): boolean;
  call(name: string, args: Record<string, unknown>, call: WebCall): Promise<WebAnswer>;
  /** What happened, for the hub's log (never keys or what was in a call). */
  heard?(what: { method: string; tool?: string; client?: string; version?: string }): void;
}

/** The versions of the protocol this speaks, newest first: they're the same as far as this server goes. */
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/** The biggest request it reads: a file Duet writes can be long. */
const MAX_BODY = 16 * 1024 * 1024;
/** How often a waiting call's stream says something, so nothing on the way takes it for dead. */
const ALIVE_MS = 10_000;

const PARSE = -32700;
const INVALID = -32600;
const NO_METHOD = -32601;
const BAD_PARAMS = -32602;

/** Compares keys in the same time whatever they hold. */
export function sameKey(a: string, b: string): boolean {
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(a), h(b));
}

/** The key a request carries ("" without one). */
export const bearer = (req: Request) => /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
const empty = (status: number, headers: Record<string, string> = {}) => new Response(null, { status, headers: { "cache-control": "no-store", ...headers } });
const ok = (id: Json, result: unknown) => ({ jsonrpc: "2.0", id, result });
const failed = (id: Json, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function answerMcp(req: Request, server: WebServer): Promise<Response> {
  // Without the right key there's nothing to see, whatever is asked.
  const key = bearer(req);
  if (!key || !server.allowed(key)) return empty(401, { "www-authenticate": "Bearer" });
  // A stream of its own (GET) and ending a session (DELETE) are optional, and this keeps no sessions.
  if (req.method !== "POST") return empty(405, { allow: "POST" });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return empty(413);
  let msg: Json;
  try {
    msg = await req.json();
  } catch {
    return json(failed(null, PARSE, "Not JSON"), 400);
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || (msg.method !== undefined && typeof msg.method !== "string")) return json(failed(null, INVALID, "Not a JSON-RPC message"), 400);
  // A notification, or an answer to something never asked: heard, nothing to say.
  if (msg.method === undefined || msg.id === undefined || msg.id === null) return empty(202);
  const { id, method, params } = msg as { id: string | number; method: string; params?: Json };
  const tool = method === "tools/call" ? String(params?.name ?? "") : undefined;
  server.heard?.({ method, tool, client: params?.clientInfo?.name, version: params?.protocolVersion ?? req.headers.get("mcp-protocol-version") ?? undefined });
  switch (method) {
    case "initialize":
      return json(
        ok(id, {
          protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: server.name, title: server.title, version: server.version },
          instructions: server.instructions,
        }),
      );
    case "ping":
      return json(ok(id, {}));
    case "tools/list":
      return json(ok(id, { tools: server.tools }));
    case "tools/call": {
      const known = server.tools.find((t) => t.name === tool);
      if (!known) return json(failed(id, BAD_PARAMS, `There's no tool called ${tool}`));
      const args = params?.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {};
      const ifLost: (() => void)[] = [];
      const run = (signal: AbortSignal) =>
        server
          .call(known.name, args, { signal, lost: (then) => void ifLost.push(then) })
          .catch((e): WebAnswer => ({ text: e instanceof Error ? e.message : String(e), error: true }))
          .then((a) => {
            if (signal.aborted) for (const then of ifLost) then();
            return ok(id, { content: [{ type: "text", text: a.text }, ...(a.images ?? []).map((i) => ({ type: "image", ...i }))], isError: !!a.error });
          });
      if (!/\btext\/event-stream\b/.test(req.headers.get("accept") ?? "")) return json(await run(req.signal));
      return stream(run, params?._meta?.progressToken);
    }
    default:
      return json(failed(id, NO_METHOD, `Unknown method ${method}`));
  }
}

/** The answer as a stream of one message, with a sign of life until it's there. */
function stream(run: (signal: AbortSignal) => Promise<unknown>, progressToken: string | number | undefined): Response {
  const gone = new AbortController();
  const enc = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      const send = (text: string) => {
        try {
          c.enqueue(enc.encode(text));
        } catch {
          // The caller hung up.
        }
      };
      const event = (m: unknown) => send(`event: message\ndata: ${JSON.stringify(m)}\n\n`);
      send(": working\n\n");
      let n = 0;
      timer = setInterval(() => {
        send(": still working\n\n");
        if (progressToken !== undefined) event({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: ++n } });
      }, ALIVE_MS);
      void run(gone.signal).then((m) => {
        clearInterval(timer);
        if (gone.signal.aborted) return;
        event(m);
        c.close();
      });
    },
    cancel() {
      clearInterval(timer);
      gone.abort();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
}
