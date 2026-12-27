// Settings → Usage (views/UsagePage.tsx): one window of a plan's limits in plain words — how much of it is used (said to a
// screen reader too, also when nobody knows) and when it resets. The hub looks at usage again every 15 minutes
// (hub/src/main.ts), so a reset can go by before the figures do: the line then says when it reset and how to see the
// share now, never "Resets in now".

import { limitResetTime, type AgentAccount, type Provider, type ProviderStatus, type UsageSnapshot } from "@crosstalk/shared";
import { accountKey } from "./accounts";

/** The agents in the order their cards come. */
const USAGE_ORDER: readonly Provider[] = ["claude", "codex", "muse", "antigravity", "gemini", "mock"];

/** Agents that aren't listed go last. They aren't added to the list: the hub says Crosstalk's agent and OpenCode are signed in, and each would get a card of its own. */
const usageRank = (p: Provider) => {
  const i = USAGE_ORDER.indexOf(p);
  return i < 0 ? USAGE_ORDER.length : i;
};

/**
 * The cards Settings → Usage shows: every account the hub has figures for, and every agent and account that's signed in
 * (never one that's signed out: whatever is still there of its figures is nobody's), plans first, in the agents' order,
 * then services. A service Crosstalk's own agent or OpenCode runs has a card of its own
 * that says it reports no limits (UsageCard): those agents have no plan and no sign-in, so neither gets a card for itself.
 * Nor the test agent's own sign-in.
 */
export function usageCards(
  usage: Readonly<Record<string, Pick<UsageSnapshot, "provider">>>,
  accounts: Readonly<Record<string, Pick<AgentAccount, "provider" | "id" | "signedIn">>>,
  providers: Readonly<Partial<Record<Provider, Pick<ProviderStatus, "signedIn"> | undefined>>>,
): { key: string; provider: Provider }[] {
  const keys = new Set(Object.keys(usage).filter((key) => accounts[key]?.signedIn !== false));
  for (const a of Object.values(accounts)) if (a.signedIn) keys.add(accountKey(a.provider, a.id));
  for (const p of USAGE_ORDER) if (p !== "mock" && providers[p]?.signedIn) keys.add(p);
  return [...keys]
    .map((key) => ({ key, provider: usage[key]?.provider ?? accounts[key]?.provider ?? (key.split(":")[0] as Provider) }))
    .sort((a, b) => usageRank(a.provider) - usageRank(b.provider));
}

/** How long until a time: "7 min", "2 h 5 min", "3 d 4 h"; "now" once it's there. */
export function timeUntil(ts: number, now = Date.now()): string {
  const s = Math.round((ts - now) / 1000);
  if (s <= 0) return "now";
  // Rounded once, to what's said, then split: rounding the remainder alone would say "1 h 60 min" and "2 d 24 h".
  const mins = Math.max(1, Math.round(s / 60));
  if (mins < 60) return `${mins} min`;
  if (mins < 24 * 60) {
    const [h, m] = [Math.floor(mins / 60), mins % 60];
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  const hours = Math.round(s / 3600);
  const [d, h] = [Math.floor(hours / 24), hours % 24];
  return h ? `${d} d ${h} h` : `${d} d`;
}

/** "Resets in 2 h 5 min"; once that time has gone by, "Reset at 3:20 PM. Tap Refresh to see what's used now." */
export function usageResetLine(resetsAt: number, now = Date.now()): string {
  const left = timeUntil(resetsAt, now);
  return left === "now" ? `Reset at ${limitResetTime(resetsAt, now)}. Tap Refresh to see what's used now.` : `Resets in ${left}`;
}

/** What a window's meter says to a screen reader: what the eye reads beside it, and "Not known" (never 0%) when its share isn't. */
export function usageShareText(usedPercent: number | null): string {
  return usedPercent === null || !Number.isFinite(usedPercent) ? "Not known" : `${Math.round(usedPercent)}% used`;
}
