import { useEffect, useId, useState } from "react";
import { api, ApiError } from "../api";
import { native } from "../nativeHost";
import { useStore } from "../store";
import { Switch, timeAgo } from "../ui";
import { useReconnected } from "../useReconnected";
import { useMachineName } from "./MachinePicker";

interface Door {
  on: boolean;
  url: string | null;
  problem: string | null;
  /** A page of Tailscale's where it can be allowed, or a line to run on the machine. */
  link?: string;
  command?: string;
}
interface Watches {
  watches: { id: string; name: string; phone: string | null; lastSeenAt: number | null; doorAt: number | null }[];
  door: Door;
}

/**
 * Settings → This device → Apple Watch: whether the watch reaches this machine without its iPhone. Only for someone
 * with a watch: one that's signed in here, or one this iPhone is paired with.
 */
export function WatchSection() {
  const machine = useMachineName();
  const toast = useStore((s) => s.toast);
  const [state, setState] = useState<Watches | null>(null);
  const [busy, setBusy] = useState(false);
  const help = useId();
  // An older machine has no such address: there's nothing to show then.
  const load = () => api<Watches>("GET", "/api/watches").then(setState).catch(() => {});
  useEffect(() => void load(), []);
  useReconnected(() => void load());
  const on = !!state?.door.on;
  // The watch comes in for the first time while this is open.
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => void load(), 10_000);
    return () => clearInterval(timer);
  }, [on]);
  if (!state || !(state.watches.length || state.door.on || native?.host.can.includes("watch"))) return null;
  const { door, watches } = state;
  const turn = async (next: boolean) => {
    setBusy(true);
    try {
      const said = await api<Door>("PUT", "/api/watches/door", { on: next });
      setState((s) => s && { ...s, door: said });
    } catch (e) {
      toast("error", e instanceof ApiError ? e.message : "Couldn't reach the machine. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const used = Math.max(0, ...watches.map((w) => w.doorAt ?? 0));
  return (
    <>
      <h2 className="settings-heading" id="watch">
        Apple Watch
      </h2>
      <div className="card">
        {!watches.length ? (
          <p style={{ margin: 0 }}>Open Crosstalk on your watch with this iPhone near it. The watch signs itself in.</p>
        ) : (
          <>
            <div className="row" style={{ gap: 12, alignItems: "flex-start" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>Works without the iPhone</div>
                <div className="help" id={help}>
                  A watch can't join your Tailscale network, so on cellular it needs an address on the internet. This opens a small one on {machine} that answers only your watch. The rest of Crosstalk stays private.
                </div>
              </div>
              <Switch checked={door.on} disabled={busy} onChange={(v) => void turn(v)} label="Apple Watch works without the iPhone" describedBy={help} />
            </div>
            {busy ? (
              <p className="small muted" role="status" style={{ margin: "10px 0 0" }}>
                Asking Tailscale…
              </p>
            ) : door.problem ? (
              <div role="alert" className="small" style={{ marginTop: 10 }}>
                <p style={{ margin: 0, color: "var(--red)" }}>{door.problem}</p>
                {door.command && <pre className="mono" style={{ margin: "8px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{door.command}</pre>}
                {door.link && (
                  <a className="btn small" style={{ marginTop: 8 }} href={door.link} target="_blank" rel="noreferrer">
                    Open Tailscale's page
                  </a>
                )}
              </div>
            ) : (
              on && (
                <p className="small muted" role="status" style={{ margin: "10px 0 0" }}>
                  {used ? `Your watch last came in this way ${timeAgo(used)}.` : "Your watch hasn't come in this way yet. A new address can take a few minutes to work everywhere."}
                </p>
              )
            )}
          </>
        )}
      </div>
    </>
  );
}
