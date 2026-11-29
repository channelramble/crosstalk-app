// Saying a plan's limit is nearly used up, before it runs out (a weekly limit at 80% and 95%, a shorter one at 90%:
// shared limitWarnAt), so the person can switch a chat to another model or pace things, instead of finding a reply
// stopped. Once per limit, per threshold, per period: the next period (a new reset time) warns again. Said on every
// device that's open (a notice) and as a notification. What was said is kept, so a restart doesn't say it twice.

import { limitNearWords, limitWarnAt, PROVIDER_INFO, type Provider, type UsageSnapshot } from "@crosstalk/shared";
import { logger } from "./util/log";

const log = logger("limits");
const KEPT = "limit-warnings.v1";
/** Two readings of one period's reset time can differ by a little: they're the same period. */
const SAME_PERIOD_MS = 15 * 60_000;

export interface LimitWarningDeps {
  kvGet(key: string): string | null;
  kvSet(key: string, value: string): void;
  /** What to call a second account ("Work"); null for an agent's own sign-in. */
  accountLabel(provider: Provider, account: string): string | null;
  /** On every open device. */
  notice(text: string): void;
  /** As a notification. */
  push(note: { title: string; body: string; url: string; tag: string }): void;
  now?(): number;
}

interface Said {
  key: string;
  resetsAt: number;
}

export class LimitWarnings {
  /** What was said, read from the database at the first reading (the app is ready by then). */
  private said: Said[] | null = null;

  constructor(private deps: LimitWarningDeps) {}

  private load(): Said[] {
    try {
      const raw = JSON.parse(this.deps.kvGet(KEPT) ?? "[]");
      return Array.isArray(raw) ? raw.filter((x) => x && typeof x.key === "string" && typeof x.resetsAt === "number") : [];
    } catch {
      // Unreadable: nothing was said.
      return [];
    }
  }

  /** A new reading of an agent's usage (every `usage` event). */
  seen(u: UsageSnapshot) {
    this.said ??= this.load();
    const now = this.deps.now?.() ?? Date.now();
    // What was said for a period that has ended is forgotten: the next period can be warned about.
    const before = this.said.length;
    this.said = this.said.filter((x) => x.resetsAt + SAME_PERIOD_MS > now);
    let changed = this.said.length !== before;
    const account = u.accountId ?? "default";
    for (const w of u.windows) {
      const used = w.usedPercent ?? 0;
      // A limit already used up is a reply that stops, and says so itself; one with no reset time can't be told apart
      // from the last period's.
      if (!w.resetsAt || w.resetsAt <= now || used >= 100) continue;
      // The highest threshold passed: one warning, not two, when a reading jumps past both.
      const passed = limitWarnAt(w.label).filter((t) => used >= t);
      if (!passed.length) continue;
      const top = passed[passed.length - 1];
      const key = `${u.provider}|${account}|${w.label}|${top}`;
      if (this.said.some((x) => x.key === key && Math.abs(x.resetsAt - w.resetsAt!) < SAME_PERIOD_MS)) continue;
      // A lower threshold of this period isn't said after a higher one.
      if (this.said.some((x) => x.key.startsWith(`${u.provider}|${account}|${w.label}|`) && Number(x.key.split("|").pop()) > top && Math.abs(x.resetsAt - w.resetsAt!) < SAME_PERIOD_MS)) continue;
      this.said.push({ key, resetsAt: w.resetsAt });
      changed = true;
      const text = limitNearWords({ provider: u.provider, account, accountLabel: this.deps.accountLabel(u.provider, account), label: w.label, resetsAt: w.resetsAt }, used, now);
      log.info(`${PROVIDER_INFO[u.provider]?.name ?? u.provider} is at ${Math.round(used)}% of its ${w.label} limit: said so`);
      this.deps.notice(text);
      this.deps.push({ title: "Nearly at a limit", body: text, url: "./#/settings/usage", tag: `limit-near-${u.provider}-${account}-${w.label}` });
    }
    if (changed) this.deps.kvSet(KEPT, JSON.stringify(this.said.slice(-200)));
  }
}
