import { CHAT_PROVIDERS, PROVIDER_INFO, type ChatProvider, type UsageWindow } from "@crosstalk/shared";
import type { AgentCard } from "@crosstalk/shared/native";
import { accountKey, plansOf } from "../accounts";
import type { Machine } from "../store";
import { timeUntil } from "../usageWords";

/** An agent's card without what the bridge adds to it (its picture and what a tap on it does). */
export type AgentFacts = Omit<AgentCard, "act" | "mark"> & { provider: ChatProvider };

const share = (w: UsageWindow) => Math.max(0, Math.min(100, Math.round(w.usedPercent ?? 0)));
const level = (percent: number) => (percent >= 90 ? "full" : percent >= 70 ? "warn" : "ok");
const AT_WORK = ["thinking", "working", "approval"];

/**
 * The agents of the machine on screen, as its first screen has them (HomeScreen.tsx): an app that draws the chat list
 * itself shows them above it. One plan says its first two limits; with several, each says the one that's nearest its end.
 */
export function agentFacts(m: Pick<Machine, "providers" | "accounts" | "usage" | "members" | "rooms">, now = Date.now()): AgentFacts[] {
  return CHAT_PROVIDERS.map((provider) => {
    const info = PROVIDER_INFO[provider];
    const status = m.providers[provider];
    const plans = plansOf(m.accounts, provider);
    const several = plans.length > 1;
    const signedIn = !!status?.signedIn || Object.values(m.accounts).some((a) => a.provider === provider && a.signedIn);
    const known = (key: string) => (m.usage[key]?.windows ?? []).filter((w) => w.usedPercent !== null && (!several || !w.resetsAt || w.resetsAt > now));
    const line = (label: string, w: UsageWindow) => ({ label, percent: share(w), level: level(share(w)), line: w.resetsAt ? timeUntil(w.resetsAt, now) : "" }) as const;
    const limits = several
      ? plans.filter((a) => a.signedIn).flatMap((a) => {
          const worst = known(accountKey(provider, a.id)).sort((x, y) => share(y) - share(x))[0];
          return worst ? [line(a.label, worst)] : [];
        })
      : known(accountKey(provider)).slice(0, 2).map((w) => line(w.label, w));
    const busy = Object.values(m.members).filter((x) => x.provider === provider && m.rooms[x.roomId]?.chat && !m.rooms[x.roomId]?.chat?.group && AT_WORK.includes(x.status)).length;
    const plan = several ? null : m.usage[accountKey(provider)]?.plan;
    return {
      provider,
      title: info.name,
      line: plan ? `${info.vendor} · ${plan}` : info.vendor,
      note: !status?.checkedAt ? "Checking…" : !status.installed ? "Not installed" : signedIn ? undefined : "Sign in needed",
      busy: busy === 0 ? undefined : busy === 1 ? "Working in 1 chat" : `Working in ${busy} chats`,
      limits,
    };
  });
}
