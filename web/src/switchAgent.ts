// Switch agent, as plain functions (views/SwitchDialog.tsx draws them): who else can go on in a chat, how much of their
// limits is used, what the one that goes on is told of the chat, and which model it starts on. The switch itself is the
// hub's (hub/src/switchAgent.ts).

import { DEFAULT_ACCOUNT, PROVIDER_INFO, SERVICE_AGENTS, accountBeside, isDuet, isPlan, isServiceOnlyAgent, limitModelScope, limitResetTime, limitsAll, outUntil, type AccountSpend, type AgentAccount, type AgentDefaults, type Member, type Message, type ModelOption, type Provider, type ServiceAgent, type SwitchPlan, type Unfinished, type UsageWindow } from "@crosstalk/shared";
import { accountKey, memberAccount } from "./accounts";
import { accountState } from "./accountsList";
import { ApiError } from "./api";
import { serviceWhere, serviceWhereWords, type ServiceWhere } from "./chatIdentity";
import { DUET_HELP } from "./duet";
import { groupAgentOptions } from "./groupChat";
import { listedModel } from "./models";
import { usedOfLimit } from "./spend";

/** One that can answer in a chat: an agent on one of its accounts, or an AI service with the agent that runs it. */
export interface SwitchTo {
  /** The agent and the account: "codex:default". */
  id: string;
  provider: ServiceAgent;
  account: string;
  /** Its row's name: "Codex", "Claude Code · Work", or a service's own. */
  title: string;
  /** What a sentence calls it, as the chat's own line about the switch does: "Claude Code (Work)". */
  name: string;
  /** The line under its name: whose plan, an API key, or a service's model and where it runs. */
  help: string;
  /** Null for an agent's own accounts (its avatar); where a service of yours runs (its own avatar). */
  where: ServiceWhere | null;
  /** The model a service starts on (its first); null for an agent's own accounts. */
  model: string | null;
  /** Who gets the chat along with it: "OpenAI", or the address a service answers at. Null for a model on this machine. */
  goesTo: string | null;
  /** Why it can't go on here now, in a few words; null when it can. */
  why: string | null;
  /** It's signed out, so it can be picked all the same: signing it in is the way on. */
  signIn: boolean;
  /** It has nothing left to answer with: until when, or its spending limit. It can still be picked: figures can be old. */
  out: string | null;
  /** The limit nearest full, to show how much is left there. */
  limit: UsageWindow | null;
}

export interface SwitchInput {
  accounts: readonly AgentAccount[];
  providers: Partial<Record<Provider, { installed?: boolean; signedIn?: boolean | null } | undefined>>;
  /** What each account has used, by accountKey. */
  usage?: Readonly<Record<string, { windows?: readonly UsageWindow[] } | undefined>>;
  /** What each account has cost, with the limits set on it. */
  spend?: readonly AccountSpend[] | null;
  /** Every chat's agents: one that waits for a limit says its account is out of messages. */
  members?: readonly Pick<Member, "wait">[];
  /** A group chat takes Claude Code and Codex only. */
  group?: boolean;
  /** This machine's name, with more than one linked. */
  machine?: string | null;
  now?: number;
}

/** Until when an account on a machine (`m`) is out of messages (outUntil), by its limits and the replies that wait for one. */
export function accountOut(provider: Provider, account: string, m: Pick<SwitchInput, "usage" | "now"> & { members?: SwitchInput["members"] | Readonly<Record<string, Pick<Member, "wait">>> }): number | null | undefined {
  const waits = Object.values(m.members ?? {}).flatMap((x) => (x.wait && x.wait.provider === provider && (x.wait.account || DEFAULT_ACCOUNT) === account ? [x.wait] : []));
  return outUntil(m.usage?.[accountKey(provider, account)]?.windows, waits, m.now);
}

/** That in words, for a row; null while it can answer. */
export const outWords = (until: number | null | undefined, now?: number): string | null => (until === undefined ? null : until === null ? "Out of messages for now" : `Out of messages until ${limitResetTime(until, now)}`);

/** The limit nearest full of those that are for every model; null when none is reported. */
export function fullestLimit(windows: readonly UsageWindow[] | undefined, now = Date.now()): UsageWindow | null {
  const shown = (windows ?? []).filter((w) => w.usedPercent !== null && limitsAll(w.label) && (!w.resetsAt || w.resetsAt > now));
  return shown.length ? shown.reduce((a, b) => (b.usedPercent! > a.usedPercent! ? b : a)) : null;
}

/**
 * A limit on just the model picked, used up ("Fable's weekly limit there is used up until Thu 3:30 PM."): the account's
 * other models still answer. Null when there's none.
 */
export function modelOut(windows: readonly UsageWindow[] | undefined, model: string, now = Date.now()): string | null {
  for (const w of windows ?? []) {
    const scope = limitModelScope(w.label);
    if (!scope || (w.usedPercent ?? 0) < 100 || (w.resetsAt && w.resetsAt <= now) || !model.toLowerCase().includes(scope.toLowerCase())) continue;
    const span = w.label.replace(/\s*\([^)]*\)\s*$/, "").trim().toLowerCase();
    return `${scope}'s ${span ? `${span} ` : ""}limit there is used up${w.resetsAt ? ` until ${limitResetTime(w.resetsAt, now)}` : ""}. Its other models still answer.`;
  }
  return null;
}

/** Everyone that can be in a chat on this machine, the agents' own accounts first, then your AI services (this machine's first). */
export function switchRows(input: SwitchInput): SwitchTo[] {
  const { accounts, machine, now = Date.now() } = input;
  const find = (provider: Provider, id: string) => accounts.find((a) => a.provider === provider && a.id === id);
  const rows = groupAgentOptions({ accounts, providers: input.providers, machine }).options.map((o) => ({ provider: o.provider as ServiceAgent, account: o.account, title: o.title, help: o.help, where: o.where, model: o.model, why: o.why }));
  // Services that only Crosstalk's own agent or OpenCode run: they answer in a chat of one agent.
  if (!input.group)
    for (const a of accounts) {
      if (!isServiceOnlyAgent(a.provider) || a.kind !== "endpoint" || !a.endpoint || (a.provider !== "builtin" && input.providers[a.provider]?.installed === false)) continue;
      const model = a.endpoint.models[0] ?? null;
      if (isDuet(a.provider)) {
        rows.push({ provider: a.provider, account: a.id, title: PROVIDER_INFO.duet.name, help: DUET_HELP, where: null, model, why: null });
        continue;
      }
      rows.push({ provider: a.provider, account: a.id, title: a.label, help: [model ?? "No model yet", serviceWhereWords(a, machine), `with ${PROVIDER_INFO[a.provider].name}`].join(" · "), where: serviceWhere(a), model, why: !model ? "No model yet" : a.signedIn === false ? accountState(a, null, null).text : null });
    }
  const own = rows.filter((r) => !r.where);
  const services = rows.filter((r) => r.where).sort((x, y) => Number(x.where === "web") - Number(y.where === "web") || x.title.localeCompare(y.title) || SERVICE_AGENTS.indexOf(x.provider) - SERVICE_AGENTS.indexOf(y.provider));
  return [...own, ...services].map((r) => {
    const a = find(r.provider, r.account);
    const kind = PROVIDER_INFO[r.provider].name;
    const budget = input.spend?.find((s) => s.provider === r.provider && s.account === r.account)?.budget;
    const out = budget?.state === "stopped" ? `At its spending limit: ${usedOfLimit(budget)}` : outWords(accountOut(r.provider, r.account, { ...input, now }), now);
    const namedMain = a && r.account === DEFAULT_ACCOUNT && accountBeside(accounts, r.provider, r.account);
    // The same service can be there for two agents: then its name alone doesn't say which.
    const twin = r.where && accounts.some((x) => x !== a && x.kind === "endpoint" && x.label === a?.label);
    return {
      ...r,
      id: `${r.provider}:${r.account}`,
      title: namedMain ? `${kind} · ${a.label}` : r.title,
      name: isDuet(r.provider) ? kind : r.where ? (twin ? `${r.title} (${kind})` : r.title) : a && (namedMain || r.account !== DEFAULT_ACCOUNT) ? `${kind} (${a.label})` : kind,
      signIn: !!r.why && !r.where && (!a || isPlan(a)) && !!input.providers[r.provider]?.installed,
      goesTo: r.where === "local" ? null : r.where === "web" && a ? serviceWhereWords(a) : PROVIDER_INFO[r.provider].vendor,
      out,
      limit: out ? null : fullestLimit(input.usage?.[accountKey(r.provider, r.account)]?.windows, now),
    };
  });
}

/** Who's answering now, as one of those rows (an agent that has gone from this machine isn't among them). */
export const answeringNow = (rows: readonly SwitchTo[], member: Pick<Member, "provider" | "config">): SwitchTo | undefined => rows.find((r) => r.provider === member.provider && r.account === memberAccount(member));

/** The ones to pick from: everyone but the one that answers now. Those that can answer right away first, then those out of messages, those signed out, and those that can't. */
export function whoCanGoOn(rows: readonly SwitchTo[], member: Pick<Member, "provider" | "config">): SwitchTo[] {
  const rank = (r: SwitchTo) => (r.why ? (r.signIn ? 2 : 3) : r.out ? 1 : 0);
  const now = answeringNow(rows, member);
  return rows.filter((r) => r !== now).sort((a, b) => rank(a) - rank(b));
}

/**
 * What it starts on: the model and effort it ran on when it last answered here; else, on another of the same agent's
 * accounts, the chat's own model when that account lists it; else what new chats on that account start with. A service
 * starts on its first model. "" is the agent's own default. `models`: the account's list, null while nobody knows it.
 */
export function startsOn(to: Pick<SwitchTo, "provider" | "account" | "where" | "model">, o: { ran: SwitchPlan["ran"]; member: Pick<Member, "provider" | "model" | "config">; defaults?: AgentDefaults | null; models: readonly ModelOption[] | null }): { model: string; effort: string } {
  const { models } = o;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const fit = (model: string, effort: string) => {
    const at = models && (model ? listedModel(models, model) : models.find((m) => m.isDefault));
    return { model, effort: at && !at.efforts.includes(effort) ? "" : effort };
  };
  if (o.ran && (!o.ran.model || !models?.length || listedModel(models, o.ran.model))) return fit(o.ran.model ?? "", o.ran.effort ?? "");
  if (to.where) return fit(to.model ?? "", "");
  const mine = text(o.member.model);
  if (to.provider === o.member.provider && mine && models && listedModel(models, mine)) return fit(mine, text(o.member.config?.effort));
  const d = o.defaults;
  if (d && (d.account ?? DEFAULT_ACCOUNT) === to.account && (!d.model || !models?.length || listedModel(models, d.model))) return fit(d.model ?? "", d.effort ?? "");
  return { model: "", effort: "" };
}

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** What the one that goes on knows of the chat, a sentence or two for each line; none while nothing was said. `next`: what it's called; `model`: its model's name. */
export function toldLines(p: SwitchPlan, next: string, model?: string | null): string[] {
  const out: string[] = [];
  const room = p.window && p.tokens > 0 ? `That takes about ${Math.max(1, Math.round((p.tokens / p.window) * 100))}% of what ${model || "it"} can remember.` : null;
  if (p.same) {
    // Another of its own accounts: the conversation itself goes along.
    out.push(`${next} goes on in this same conversation, and ${p.rereads ? "" : "still "}knows all of it.`);
    if (room) out.push(room);
    if (p.rereads && p.tokens > 0) out.push(`Its first reply reads all of it again, so it ${p.rereads === "key" ? "costs more" : "uses more of its plan"} than usual.`);
  } else {
    // Its own, or one of another sign-in of the same agent.
    if (p.back) out.push(`${next} goes on from an earlier conversation here, and knows what was said up to then.`);
    if (p.messages) {
      const inFull = p.whole >= p.messages ? count(p.messages, "message") : p.whole ? `${p.whole.toLocaleString("en-US")} of ${count(p.messages, "message")} in full, the rest shortened or left out` : `${count(p.messages, "message")}, shortened`;
      const steps = p.steps ? `${p.whole < p.messages ? "," : ""} and ${count(p.steps, "step")}` : "";
      out.push(`${p.back ? "It's told what was said since" : `${next} is told this chat so far`}: ${inFull}${steps}.${p.whole < p.messages && p.record ? " It can look up the rest whenever it needs it." : ""}`);
      if (room) out.push(room);
    } else if (p.back && !p.hidden) out.push("Nothing was said here since.");
    if (p.hidden) out.push(`${p.hidden === 1 ? "The message hidden here stays" : `The ${p.hidden.toLocaleString("en-US")} messages hidden here stay`} hidden from it.`);
  }
  if (p.ends) out.push(`Switching ends what's still going here: ${p.ends}.`);
  return out;
}

/** Where the chat goes from now on, when that isn't where it goes already. `from`: who answers now (unknown once it's gone). */
export function goesToLine(to: Pick<SwitchTo, "goesTo" | "where">, from: Pick<SwitchTo, "goesTo" | "where"> | undefined, machine?: string | null): string | null {
  if (to.where === "local") return from?.where === "local" ? null : `It runs on ${machine ?? "this machine"}, so from here on the chat stays there.`;
  return to.goesTo && to.goesTo !== from?.goesTo ? `From here on, this chat goes to ${to.goesTo}.` : null;
}

/** "Carry on right away" says what it's about: what the last one left, and who takes it up. */
export function carryOnHelp(unfinished: Unfinished, was: string, next: string, on: boolean): string {
  if (!on) return `${next} waits for your next message.`;
  switch (unfinished) {
    case "working":
      return `${next} goes on with what ${was} is doing now.`;
    case "limit":
      return `${next} goes on with the reply the limit stopped.`;
    case "failed":
      return `${next} goes on with the reply that failed.`;
    case "stopped":
      return `${next} goes on with the reply you stopped.`;
    case "unanswered":
      return `${next} answers your last message.`;
  }
}

/** Whether it carries on unless you say otherwise: yes, but not with a reply you stopped yourself. */
export const carriesOnFirst = (unfinished: Unfinished | null): boolean => !!unfinished && unfinished !== "stopped";

/** A switch that didn't go through, in words. A machine on an older Crosstalk has no such route. */
export function switchProblem(e: unknown, machine?: string | null): string {
  if (e instanceof ApiError && e.status === 404 && /^not found$/i.test(e.message)) return `${machine ?? "This machine"} runs an older Crosstalk that can't switch agents in a chat. Update Crosstalk there, then try again.`;
  return e instanceof Error ? e.message : String(e);
}

/** A newer member event (including a removal) wins over the switch response, which may arrive after a reply starts. */
export function withSwitchResult(members: Record<string, Member>, before: Member | undefined, saved: Member) {
  return before && members[saved.id] === before ? { ...members, [saved.id]: saved } : members;
}

/** What a preview was made of: it's asked for again when a message comes, is edited, hidden or shown again, not at every word of a reply. */
export function switchHistoryKey(messages: readonly Message[] | undefined) {
  const last = messages?.at(-1);
  let edit = 0;
  const hidden: [string, number][] = [];
  for (const m of messages ?? []) {
    if (m.authorKind === "human") edit = Math.max(edit, m.updatedAt);
    if (m.hiddenAt) hidden.push([m.id, m.hiddenAt]);
  }
  return JSON.stringify([messages?.length, last?.id, last?.status, edit, hidden]);
}
