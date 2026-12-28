// The entrance an Apple Watch uses away from its iPhone. A watch can't join a tailnet, so on cellular it needs an address
// anyone could reach. This is that address, and it's as little as it can be: a listener of its own on this machine,
// there only while the person has it switched on (Settings → This device → Apple Watch), that takes one kind of request
// and only when one of their watches sealed it (watch.ts). Anyone else, asking for anything, gets the same empty "not
// found": it doesn't say that Crosstalk is here. The app itself stays inside the tailnet.
//
// Tailscale Funnel gives it its address (funnel.ts). CROSSTALK_WATCH_URL names another, for someone with a proxy of
// their own: that's then what has to lead to this listener (CROSSTALK_WATCH_PORT).

import type { App } from "./app";
import { closeFunnel, FUNNEL_PATH, funnelUrl, openFunnel } from "./funnel";
import { readBody, SMALL_BODY, SMALL_BODY_MS } from "./routes";
import { askTailscale, type TailscaleDeps } from "./tailscale";
import { logger } from "./util/log";

const log = logger("watch");
const KEY = "watch.door";
/** Next to the hub's own port, so it's easy to recognize; another one when that's taken. */
const PORT = 7421;
/** More watches than a person has, all waiting at once. */
const AT_ONCE = 24;

interface Kept { port: number; url: string }
export interface DoorStatus {
  on: boolean;
  url: string | null;
  /** Why the watch can't come in though it's switched on, in words; what to do about it. */
  problem: string | null;
  link?: string;
  command?: string;
}

const nothing = (status = 404) => new Response(null, { status });

export class WatchDoor {
  private server: ReturnType<typeof Bun.serve> | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private busy = 0;
  private refused = 0;
  private refusedAt = 0;
  private problem: Pick<DoorStatus, "problem" | "link" | "command"> = { problem: null };
  private turning: Promise<unknown> = Promise.resolve();

  constructor(private app: App, private tailscale: TailscaleDeps = {}) {
    app.watches.door = () => this.kept()?.url ?? null;
  }

  private kept(): Kept | null {
    try {
      const k = JSON.parse(this.app.store.kvGet(KEY) ?? "null") as Kept | null;
      return k && typeof k.url === "string" && Number.isInteger(k.port) ? k : null;
    } catch {
      return null;
    }
  }

  status(): DoorStatus {
    const kept = this.kept();
    return { on: !!kept, url: kept?.url ?? null, ...this.problem };
  }

  /** With the hub: open again if it was. Tailscale keeps its half by itself; whether it still does is only looked at. */
  start(tries = 10) {
    const kept = this.kept();
    if (!kept) return;
    if (!this.server && !this.listen(kept.port)) {
      // The hub this one takes over from may still be letting go of it.
      if (tries > 0) this.retry = setTimeout(() => this.start(tries - 1), 3000);
      else this.problem = { problem: `Another program uses port ${kept.port} on this machine now. Turn this off and on again.` };
      return;
    }
    if (process.env.CROSSTALK_WATCH_URL) return;
    void askTailscale({ serve: true }, this.tailscale).then(({ serve }) => {
      if (serve && !funnelUrl(serve, this.target(kept.port))) this.problem = { problem: "Tailscale no longer leads to this machine from outside your tailnet. Turn this off and on again." };
    });
  }

  stop() {
    clearTimeout(this.retry);
    void this.server?.stop(true);
    this.server = null;
  }

  /** The person's switch. */
  turn(on: boolean): Promise<DoorStatus> {
    const next = this.turning.then(() => (on ? this.open() : this.close()));
    this.turning = next.catch(() => {});
    return next;
  }

  private target = (port: number) => `http://127.0.0.1:${port}${FUNNEL_PATH}`;

  private async open(): Promise<DoorStatus> {
    const own = process.env.CROSSTALK_WATCH_URL;
    const wanted = this.kept()?.port ?? (Number(process.env.CROSSTALK_WATCH_PORT) || PORT);
    // The listener first: the address never leads to a port something else has.
    const server = this.server ?? this.listen(wanted) ?? (own ? null : this.listen(0));
    if (!server) return { on: false, url: null, problem: `Another program uses port ${wanted} on this machine.` };
    const port = server.port!;
    const opened = own ? { url: own } : await openFunnel(this.target(port), this.tailscale);
    if ("error" in opened) {
      this.app.store.kvDelete(KEY);
      this.stop();
      this.problem = { problem: null };
      return { on: false, url: null, problem: opened.error, link: opened.link, command: opened.command };
    }
    this.app.store.kvSet(KEY, JSON.stringify({ port, url: opened.url } satisfies Kept));
    this.problem = { problem: null };
    log.info("the watch's entrance is open");
    return this.status();
  }

  private async close(): Promise<DoorStatus> {
    const kept = this.kept();
    this.stop();
    this.app.store.kvDelete(KEY);
    this.problem = { problem: null };
    const problem = kept && !process.env.CROSSTALK_WATCH_URL ? await closeFunnel(this.target(kept.port), this.tailscale) : null;
    if (kept) log.info("the watch's entrance is closed");
    return { on: false, url: null, problem };
  }

  private listen(port: number) {
    try {
      this.server = Bun.serve({
        port,
        hostname: "127.0.0.1",
        idleTimeout: 60,
        maxRequestBodySize: SMALL_BODY,
        development: false,
        fetch: (req) => this.take(req),
        error: () => nothing(500),
      });
      return this.server;
    } catch {
      return null;
    }
  }

  private async take(req: Request): Promise<Response> {
    if (req.method !== "POST" || new URL(req.url).pathname !== FUNNEL_PATH) return this.refuse();
    if (this.busy >= AT_ONCE) return nothing(503);
    this.busy++;
    try {
      const raw = JSON.parse(await readBody(req, SMALL_BODY, SMALL_BODY_MS)) as unknown;
      const answer = await this.app.watches.answer(raw, "door", req.signal);
      return answer ? Response.json(answer, { headers: { "cache-control": "no-store" } }) : this.refuse();
    } catch {
      return this.refuse();
    } finally {
      this.busy--;
    }
  }

  /** The internet knocks on every address there is. Said once an hour, so the log stays readable. */
  private refuse(): Response {
    this.refused++;
    if (Date.now() - this.refusedAt > 3600_000) {
      log.info(`the watch's entrance turned away ${this.refused === 1 ? "a request" : `${this.refused} requests`} that didn't come from a watch of this hub`);
      this.refused = 0;
      this.refusedAt = Date.now();
    }
    return nothing();
  }
}
