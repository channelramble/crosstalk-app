// One address of this machine that the whole internet can reach, for the Apple Watch (watchDoor.ts):
// https://<machine>.<tailnet>.ts.net:8443/watch, which Tailscale Funnel passes on to one small listener of the hub's.
// Funnel goes by port, so Crosstalk's own address (port 443) stays inside the tailnet, and by path, so nothing beside
// /watch reaches this machine at all. This is the only thing the hub ever changes in Tailscale, and only when the
// person switches it on or off.
//
// It's written the way it can be read (tailscale.ts): with the CLI where that answers, else through the macOS app's
// local API, where a change names the setting it was made from (If-Match), so nothing written meanwhile is lost.

import { askTailscale, tailscaleApi, tailscaleAppDir, type TailscaleAnswers, type TailscaleDeps } from "./tailscale";
import { logger } from "./util/log";

const log = logger("tailscale");

/** Funnel offers three ports: 443 is Crosstalk's own, in the tailnet. */
const PORTS = [8443, 10000];
export const FUNNEL_PATH = "/watch";
const SERVE_PATH = "/localapi/v0/serve-config";

/** What Tailscale keeps about `serve` and `funnel`: only the parts this reads and writes, everything else is kept as it is. */
interface ServeConfig {
  TCP?: Record<string, { HTTPS?: boolean }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
  Foreground?: Record<string, ServeConfig>;
  [more: string]: unknown;
}

export type Opened = { url: string } | { error: string; /** A page of Tailscale's to allow it on. */ link?: string; /** What to run instead. */ command?: string };

/** Runs the CLI for a change: what it said on either output. It waits when Funnel first has to be allowed online, so it's given a while and then stopped. */
async function change(bin: string, args: string[], ms = 20_000): Promise<{ ok: boolean; said: string }> {
  const p = Bun.spawn([bin, ...args], { env: { ...process.env, SHLVL: process.env.SHLVL || "1" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill("SIGKILL"), ms);
  try {
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { ok: (await p.exited) === 0, said: `${out}\n${err}` };
  } finally {
    clearTimeout(timer);
  }
}

const self = (a: TailscaleAnswers) => (a.status?.Self ?? {}) as { DNSName?: string; CapMap?: Record<string, unknown> | null; Capabilities?: string[] | null };
const hostOf = (a: TailscaleAnswers) => (self(a).DNSName ?? "").replace(/\.$/, "").toLowerCase();

/** The address that's passed on to `target` now; null: none is. */
export function funnelUrl(serve: Record<string, unknown> | null, target: string): string | null {
  const cfg = (serve ?? {}) as ServeConfig;
  for (const [at, web] of Object.entries(cfg.Web ?? {})) {
    if (web.Handlers?.[FUNNEL_PATH]?.Proxy === target && cfg.AllowFunnel?.[at] === true) return `https://${at}${FUNNEL_PATH}`;
  }
  return null;
}

/** Which ports this machine may open with Funnel; null when it may not at all (Tailscale's rules for the tailnet say so). */
function allowed(a: TailscaleAnswers): number[] | null {
  const caps = [...Object.keys(self(a).CapMap ?? {}), ...(self(a).Capabilities ?? [])];
  if (!caps.some((c) => c === "funnel" || c === "https://tailscale.com/cap/funnel")) return null;
  const said = caps.find((c) => c.startsWith("https://tailscale.com/cap/funnel-ports?ports="))?.split("=")[1];
  if (!said) return PORTS;
  const ranges = said.split(",").map((r) => r.split("-").map(Number));
  return PORTS.filter((p) => ranges.some(([from, to = from]) => p >= from && p <= to));
}

const taken = (cfg: ServeConfig, port: number): boolean => !!cfg.TCP?.[port] || Object.values(cfg.Foreground ?? {}).some((f) => taken(f, port));

/** Asks Tailscale where Funnel is allowed for this tailnet (a page of its own, for the person to open). */
async function askToAllow(a: TailscaleAnswers, deps: TailscaleDeps): Promise<Opened> {
  let link: string | undefined;
  if (a.from === "app") {
    const api = await tailscaleApi(deps.appDir ?? tailscaleAppDir(), 10_000);
    const r = await api?.("POST", "/localapi/v0/query-feature?feature=funnel").catch(() => null);
    const said = r?.ok ? ((await r.json().catch(() => null)) as { URL?: unknown } | null) : null;
    if (typeof said?.URL === "string" && said.URL.startsWith("https://login.tailscale.com/")) link = said.URL;
  }
  return { error: "Tailscale hasn't allowed this machine to be reached from outside your tailnet yet. Allow Funnel on its page, then turn this on again.", link: link ?? "https://login.tailscale.com/admin/acls/file" };
}

/** Has Tailscale pass `target` on to the internet, under this machine's name. */
export async function openFunnel(target: string, deps: TailscaleDeps = {}): Promise<Opened> {
  const a = await askTailscale({ serve: true }, deps);
  if (!a.tried.length) return { error: "Tailscale isn't on this machine." };
  if (!a.status || !a.serve) return { error: "Tailscale didn't answer. Open it on this machine, then try again." };
  const host = hostOf(a);
  if (a.status.BackendState !== "Running" || !host) return { error: "Tailscale isn't connected on this machine. Connect it, then try again." };
  const here = funnelUrl(a.serve, target);
  if (here) return { url: here };
  const ports = allowed(a);
  if (!ports) return askToAllow(a, deps);
  const port = ports.find((p) => !taken(a.serve as ServeConfig, p));
  if (!port) return { error: `Something else on this machine already uses the ports Tailscale can open to the internet (${PORTS.join(" and ")}).` };
  if (a.from === "cli" && a.cli) {
    const args = ["funnel", "--bg", `--https=${port}`, `--set-path=${FUNNEL_PATH}`, target];
    const { ok, said } = await change(a.cli, args);
    const link = said.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0];
    if (!ok) {
      log.warn("Tailscale didn't open the watch's address");
      if (link) return { error: "Tailscale hasn't allowed this machine to be reached from outside your tailnet yet. Allow Funnel on its page, then turn this on again.", link };
      if (/denied|operator|root/i.test(said)) return { error: "Tailscale lets only this machine's administrator change that. Run this there once, then turn it on again.", command: "sudo tailscale set --operator=$USER" };
      return { error: "Tailscale didn't open the address. Run this on the machine to see why.", command: `tailscale ${args.join(" ")}` };
    }
  } else {
    const wrote = await rewrite(deps, (cfg) => {
      const at = `${host}:${port}`;
      cfg.TCP = { ...cfg.TCP, [port]: { HTTPS: true } };
      cfg.Web = { ...cfg.Web, [at]: { Handlers: { [FUNNEL_PATH]: { Proxy: target } } } };
      cfg.AllowFunnel = { ...cfg.AllowFunnel, [at]: true };
      return true;
    });
    if (wrote) return { error: wrote };
  }
  const url = funnelUrl((await askTailscale({ serve: true }, deps)).serve, target);
  return url ? { url } : { error: "Tailscale took the change but doesn't show it. Open Tailscale on this machine, then try again." };
}

/** Takes `target` off the internet again, and leaves everything else in Tailscale as it is. An error in words, or null. */
export async function closeFunnel(target: string, deps: TailscaleDeps = {}): Promise<string | null> {
  const a = await askTailscale({ serve: true }, deps);
  if (!a.tried.length) return null;
  if (!a.serve) return "Tailscale didn't answer, so its public address for the watch may still be set up. It leads nowhere now.";
  const url = funnelUrl(a.serve, target);
  if (!url) return null;
  if (a.from === "cli" && a.cli) {
    const { ok } = await change(a.cli, ["funnel", `--https=${new URL(url).port}`, `--set-path=${FUNNEL_PATH}`, "off"]);
    return ok ? null : "Tailscale didn't take the public address back. It leads nowhere now.";
  }
  return rewrite(deps, (cfg) => {
    const at = Object.keys(cfg.Web ?? {}).find((k) => cfg.Web![k].Handlers?.[FUNNEL_PATH]?.Proxy === target);
    if (!at) return false;
    const { [FUNNEL_PATH]: _ours, ...others } = cfg.Web![at].Handlers!;
    if (Object.keys(others).length) {
      cfg.Web![at].Handlers = others;
      return true;
    }
    delete cfg.Web![at];
    delete cfg.AllowFunnel?.[at];
    delete cfg.TCP?.[at.split(":").pop()!];
    // Tailscale leaves out what's empty.
    for (const k of ["Web", "AllowFunnel", "TCP"] as const) if (cfg[k] && !Object.keys(cfg[k]!).length) delete cfg[k];
    return true;
  });
}

/** Changes the macOS app's setting from what it is now; tried again when it changed meanwhile. An error in words, or null. */
async function rewrite(deps: TailscaleDeps, edit: (cfg: ServeConfig) => boolean): Promise<string | null> {
  const api = await tailscaleApi(deps.appDir ?? tailscaleAppDir(), deps.timeoutMs ?? 10_000);
  if (!api) return "Tailscale didn't answer. Open it on this machine, then try again.";
  for (let n = 0; n < 3; n++) {
    try {
      const now = await api("GET", SERVE_PATH);
      const tag = now.headers.get("etag");
      const cfg = now.ok ? ((JSON.parse((await now.text()).trim() || "{}") ?? {}) as ServeConfig) : null;
      if (!cfg || !tag) break;
      if (!edit(cfg)) return null;
      const r = await api("POST", SERVE_PATH, { body: JSON.stringify(cfg), headers: { "If-Match": tag, "Content-Type": "application/json" } });
      if (r.ok) return null;
      if (r.status !== 412) {
        log.warn(`Tailscale refused the watch's address (${r.status})`);
        break;
      }
    } catch (e) {
      log.warn(`Tailscale didn't take the watch's address: ${e instanceof Error ? e.message : "no answer"}`);
      break;
    }
  }
  return "Tailscale didn't take the change. Open it on this machine, then try again.";
}
