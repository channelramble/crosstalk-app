// Switch agent: another agent, account or AI service goes on in the same chat (a usage limit ran out in the middle of a job,
// say), knowing what was said and done there. Who goes on, then what goes along; the words and the lists are switchAgent.ts.

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowLeftRight, ChevronRight } from "lucide-react";
import { DEFAULT_ACCOUNT, permissionInfo, settingsPath, type ChatProvider, type Member, type ModelOption, type Room, type RoomDefaults, type ServiceAgent, type SwitchPlan, type SwitchRequest, type SwitchResult } from "@crosstalk/shared";
import { accountKey, memberAccount } from "../accounts";
import { api, ApiError } from "../api";
import { effortInForce, effortWord, isBusy, modelWord } from "../chatSettings";
import { listedModel } from "../models";
import { hubStore, useStore } from "../store";
import { answeringNow, carriesOnFirst, carryOnHelp, goesToLine, modelOut, startsOn, switchHistoryKey, switchProblem, switchRows, toldLines, whoCanGoOn, withSwitchResult, type SwitchTo } from "../switchAgent";
import { Dialog, ProviderAvatar, ServiceAvatar } from "../ui";
import { useCatalog } from "../useCatalog";
import { useReconnected } from "../useReconnected";
import { loadSpend } from "../useSpend";
import { AddAccount } from "./AccountsList";
import { Part, SwitchRow } from "./AgentChoices";
import { AgentOptions } from "./AgentOptions";
import { AgentSignInButton } from "./AgentSignInButton";
import { UsageLine } from "./HomeScreen";

/** What Switch agent opens for. */
export interface SwitchAsk {
  /** Whose place is taken: the chat's agent, or one of a group chat's. */
  memberId: string;
  /** Who goes on, when that was picked already: it opens on what goes along. */
  to?: { provider: ServiceAgent; account: string };
  /** The model (and effort) that was asked for: another one of the same agent, which can't have what's hidden here. */
  model?: string;
  effort?: string;
}

/** Opens Switch agent in a chat; null where it can't be done (a machine on an older Crosstalk, a room that isn't a chat). */
export const SwitchOpener = createContext<((ask: SwitchAsk) => void) | null>(null);

/** "Switch agent", where a chat has stopped: under a reply that failed, or that waits for a limit. */
export function SwitchAgentButton({ memberId, strong = false }: { memberId: string | null | undefined; strong?: boolean }) {
  const open = useContext(SwitchOpener);
  if (!open || !memberId) return null;
  return (
    <button type="button" className={`link-action${strong ? " try-again" : ""}`} aria-haspopup="dialog" onClick={() => open({ memberId })}>
      <ArrowLeftRight size={12} aria-hidden="true" /> Switch agent
    </button>
  );
}

/** Everyone that can answer in a chat on this machine, with what's left of their limits, as it is now. */
function useSwitchRows(group: boolean, machine: string | null): SwitchTo[] {
  const [accounts, providers, usage, spend] = useStore(useShallow((s) => [s.accounts, s.providers, s.usage, s.spend] as const));
  // Only the agents that wait for a limit: any other's status changes every few seconds.
  const waiting = useStore(useShallow((s) => Object.values(s.members).filter((m) => !!m.wait)));
  const refresh = useStore((s) => s.refreshAccounts);
  useEffect(() => {
    void refresh().catch(() => {});
    void loadSpend().catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => switchRows({ accounts: Object.values(accounts), providers, usage, spend, members: waiting, group, machine }), [accounts, providers, usage, spend, waiting, group, machine]);
}

/** While what a switch would bring along can't be loaded, it's asked for again this often. */
const PLAN_AGAIN_MS = 5_000;

/**
 * What the switch would bring along, asked of the machine again when the model changes or the agent stops or starts.
 * `error`: why the last look failed, until one works.
 */
function usePlan(room: Room, member: Member, to: SwitchTo | undefined, model: string, retry: number, problem: (e: unknown) => string): { plan: SwitchPlan | null; error: string | null; asking: boolean } {
  const [got, setGot] = useState<{ of: string; key: string; plan: SwitchPlan | null; error: string | null } | null>(null);
  const stands = isBusy(member) ? "working" : member.status;
  // An earlier preview may have used a different window, or allowed a session containing hidden messages.
  const conn = useStore((s) => s.conn);
  const messages = useStore((s) => s.roomData[room.id]?.messages);
  const history = useMemo(() => switchHistoryKey(messages), [messages]);
  const key = JSON.stringify([conn?.baseUrl, member.id, member.provider, member.model, member.resolvedModel, memberAccount(member), member.config?.longContext, to?.id, model, stands, room.privateFromAgents, history, retry]);
  useEffect(() => {
    if (!to || !conn) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = () =>
      api<SwitchPlan>("GET", `/api/members/${member.id}/switch?${new URLSearchParams({ provider: to.provider, account: to.account, ...(model ? { model } : {}) })}`, undefined, conn).then(
        (plan) => live && setGot({ of: to.id, key, plan, error: null }),
        (e) => {
          if (!live) return;
          setGot({ of: to.id, key, plan: null, error: problem(e) });
          timer = setTimeout(ask, PLAN_AGAIN_MS);
        },
      );
    // While a model's name is typed, not at every letter.
    timer = setTimeout(ask, got?.of === to.id ? 300 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, conn]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = got?.key === key ? got : null;
  return { plan: (to && now?.plan) || null, error: to && got?.of === to.id ? got.error : null, asking: !now };
}

/** What new chats start with on this machine (Settings → New chats); null once it couldn't be read, undefined until then. */
function useDefaults(): RoomDefaults | null | undefined {
  const [defaults, setDefaults] = useState<RoomDefaults | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    api<RoomDefaults>("GET", "/api/settings/defaults").then(
      (d) => live && setDefaults(d),
      () => live && setDefaults(null),
    );
    return () => {
      live = false;
    };
  }, []);
  return defaults;
}

/** The model a chat is saved as running: the concrete one behind the list's own id, where it says one. */
const savedModel = (models: readonly ModelOption[], model: string) => {
  const at = listedModel(models, model);
  return at ? at.resolvedModel ?? at.id : model;
};

/**
 * Switch agent, in two steps: who goes on (everyone that can answer on this machine, with what's left of their limits),
 * then what goes along, on which model, and whether it carries on at once with what was left unfinished. One that's signed
 * out signs in first, right there. `ask.to`: picked already. `onDone`: it's done, and the chat is what to look at.
 */
export function SwitchDialog({ room, member, ask, machine, onClose, onDone }: { room: Room; member: Member; ask: SwitchAsk; machine: string | null; onClose: () => void; onDone: () => void }) {
  const group = !!room.chat?.group;
  const rows = useSwitchRows(group, machine);
  const from = answeringNow(rows, member);
  const [pick, setPick] = useState<string | null>(ask.to ? `${ask.to.provider}:${ask.to.account}` : null);
  const to = pick ? rows.find((r) => r.id === pick) : undefined;
  const toLabel = useStore((s) => (to ? s.accounts[accountKey(to.provider, to.account)]?.label ?? "" : ""));
  /** It can answer. What goes along is asked for from then on, so it's there once one that was signed out has signed in. */
  const ready = to?.why ? undefined : to;
  /** Another model of the one that answers now. */
  const sameOne = !!to && to === from;
  const was = group || !from ? `@${member.handle}` : from.name;
  const usage = useStore((s) => s.usage);

  // ---- who goes on
  const list = whoCanGoOn(rows, member);
  // Only one family of its models is used up ("Weekly (Fable)"): the way on can be another model of the same agent.
  const account = memberAccount(member);
  const nowOn = member.resolvedModel ?? member.model ?? "";
  const { catalog: ownCatalog } = useCatalog(member.provider, account);
  const spent = from && !from.out && !from.why ? modelOut(usage[accountKey(member.provider, account)]?.windows, `${nowOn} ${modelWord(member, ownCatalog?.models ?? [])}`) : null;

  // ---- what goes along
  const { catalog, failed } = useCatalog(ready?.provider ?? null, ready?.account);
  const models = catalog?.models ?? [];
  const defaults = useDefaults();
  const [choice, setChoice] = useState<{ of: string; model: string; effort: string } | null>(null);
  const chosen = to && choice?.of === to.id ? choice : null;
  const [retry, setRetry] = useState(0);
  useReconnected(() => setRetry((n) => n + 1));
  const { plan, error: noPlan, asking } = usePlan(room, member, ready, chosen ? savedModel(models, chosen.model) : "", retry, (e) => switchProblem(e, machine));
  const listed = !!catalog || failed;
  useEffect(() => {
    if (!to || !plan || !listed || defaults === undefined || choice?.of === to.id) return;
    const asked = ask.model !== undefined && ask.to && to.id === `${ask.to.provider}:${ask.to.account}`;
    setChoice({ of: to.id, ...(asked ? { model: ask.model!, effort: ask.effort ?? "" } : startsOn(to, { ran: plan.ran, member, defaults: defaults && to.provider in defaults.agent ? defaults.agent[to.provider] : null, models: catalog?.models ?? null })) });
  }, [to, plan, listed, defaults, choice?.of]); // eslint-disable-line react-hooks/exhaustive-deps
  const [changing, setChanging] = useState(false);
  // "Change" gives way to the models: the keyboard goes on from the one in force.
  const options = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (changing) options.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')?.focus();
  }, [changing]);
  const modelName = chosen ? modelWord({ model: chosen.model || null }, models) : null;
  const effort = chosen ? effortInForce({ config: { effort: chosen.effort } }, chosen.model ? listedModel(models, chosen.model) : models.find((m) => m.isDefault)) : "";
  const unchanged = sameOne && !!chosen && savedModel(models, chosen.model) === (member.model ?? "") && chosen.effort === (typeof member.config?.effort === "string" ? member.config.effort : "");

  // ---- making it
  const busy = isBusy(member) || plan?.unfinished === "working";
  const [carry, setCarry] = useState<boolean | null>(null);
  const unfinished = plan?.unfinished ?? null;
  const carryOn = !!unfinished && (carry ?? carriesOnFirst(unfinished));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);
  const choose = (row: SwitchTo) => {
    setPick(row.id);
    setChanging(row === from);
    setCarry(null);
    setError("");
  };
  const go = async () => {
    if (!to || !chosen || !plan || unchanged || sending) return;
    setSending(true);
    setError("");
    const store = hubStore(useStore.getState().active);
    const before = store?.getState().members[member.id];
    try {
      const body: SwitchRequest = { provider: to.provider, account: to.account, model: savedModel(models, chosen.model).trim() || null, effort: chosen.effort || null, carryOn, ...(busy ? { stop: true } : {}) };
      const done = await api<SwitchResult>("POST", `/api/members/${member.id}/switch`, body);
      store?.setState((s) => {
        const members = withSwitchResult(s.members, before, done.member);
        return members === s.members ? s : { members };
      });
      onDone();
    } catch (e) {
      // "busy" may also mean another device switched agents or hid a message. Check again before offering to stop work.
      if (e instanceof ApiError && e.code === "busy") setRetry((n) => n + 1);
      setError(switchProblem(e, machine));
    } finally {
      setSending(false);
    }
  };

  const lines = plan && to ? [...toldLines(plan, to.name, modelName), goesToLine(to, from, machine)].filter((l) => l !== null) : [];
  const perm = to && !sameOne && to.provider !== member.provider ? permissionInfo(to.provider, member.permissionMode) : null;
  const used = to && chosen ? modelOut(usage[accountKey(to.provider, to.account)]?.windows, `${chosen.model} ${modelName ?? ""}`) : null;
  const title = !pick ? (group ? `Switch @${member.handle}` : "Switch agent") : !to ? "Switch agent" : sameOne ? "Change the model?" : `Switch to ${to.name}?`;
  const back = () => {
    setPick(null);
    setError("");
  };
  return (
    <Dialog
      title={title}
      step={pick ?? "who"}
      icon={to ? <RowAvatar row={to} /> : <ArrowLeftRight size={18} />}
      onClose={() => !sending && onClose()}
      footer={
        pick ? (
          <>
            {/* aria-disabled, so the keyboard keeps its place while it's being made, and after it failed. */}
            <button className="btn" aria-disabled={sending || undefined} onClick={() => !sending && (ask.to ? onClose : back)()}>
              {ask.to ? "Cancel" : "Back"}
            </button>
            {to?.signIn ? (
              <AgentSignInButton provider={to.provider as ChatProvider} account={to.account === DEFAULT_ACCOUNT ? undefined : { id: to.account, label: toLabel }} onLeave={onDone} />
            ) : (
              <button className="btn primary" aria-disabled={!plan || !chosen || unchanged || sending || undefined} onClick={() => void go()}>
                {sending ? "Switching…" : carryOn ? `${sameOne ? "Change" : "Switch"} and carry on` : sameOne ? "Change model" : "Switch"}
              </button>
            )}
          </>
        ) : (
          // A key of its own, or it's the same button as Back to React: the keyboard would stay on it, and a second Enter close the dialog.
          <button key="cancel" className="btn" onClick={onClose}>
            Cancel
          </button>
        )
      }
    >
      {!pick ? (
        <>
          <p className="small sw-lead">
            {from?.out ? `${was} is ${lower(from.out)}.` : `${was} answers here now.`} Whoever you pick goes on in this chat, and is told what was said and done here.
          </p>
          <div className="choice-cards dup-dests" role="group" aria-label="Who goes on">
            {from && spent && <Row row={{ ...from, title: `${from.title}, on another model`, help: spent, limit: null }} onPick={() => choose(from)} />}
            {list.map((r) => (
              <Row key={r.id} row={r} onPick={() => choose(r)} />
            ))}
          </div>
          {!list.length && <p className="small muted">Nobody else is set up on {machine ?? "this machine"} yet. Add an account or an AI service, and it can go on here.</p>}
          <AddAccount className="sw-add" />
        </>
      ) : !to ? (
        <p className="small" role="alert">
          That account isn't on {machine ?? "this machine"} any more.
        </p>
      ) : to.why ? (
        <p className="cs-when" role="note">
          {to.signIn ? `${to.name} isn't signed in${machine ? ` on ${machine}` : ""}. Sign in, and the switch goes on here.` : `${to.name} can't answer here now: ${lower(to.why)}. Look at it in ${settingsPath("ai-services")}, then switch.`}
        </p>
      ) : (
        <div className="sw-plan">
          {busy && (
            <div className="card dup-busy" role="status">
              <p className="small">
                {was} is working. {sameOne ? "Changing it now" : "Switching"} stops that where it is.
              </p>
            </div>
          )}
          {(to.out || used) && (
            <p className="cs-when" role="note">
              {to.out ? `${to.name} is ${lower(to.out)}, so it may not answer yet.` : used}
            </p>
          )}
          {chosen && changing ? (
            <div ref={options} className="sw-options">
              <AgentOptions
                key={to.id}
                provider={to.provider}
                value={{ account: to.account, model: chosen.model, effort: chosen.effort, permissionMode: member.permissionMode }}
                onChange={(v) => setChoice({ of: to.id, model: v.model, effort: v.effort })}
                cards
                heading={false}
                showAccount={false}
                showPermissions={false}
                showHelpers={false}
              />
            </div>
          ) : (
            (chosen || !noPlan) && (
              <Part title="Model">
                <div className="sw-model">
                  <span className="sw-model-name">{chosen ? [modelName, effort ? effortWord(effort) : null].filter(Boolean).join(" · ") : `Asking ${to.name} for its models…`}</span>
                  {chosen && (
                    <button type="button" className="btn small" aria-label="Change the model or effort" onClick={() => setChanging(true)}>
                      Change
                    </button>
                  )}
                </div>
              </Part>
            )
          )}
          {noPlan ? (
            <div className="ask-error">
              <p role="alert">Couldn't look up what goes along. {noPlan}</p>
              <button type="button" className="btn small" aria-disabled={asking || undefined} onClick={() => !asking && setRetry((n) => n + 1)}>
                {asking ? "Trying…" : "Try again"}
              </button>
            </div>
          ) : (
            (!plan || lines.length > 0) && (
              <Part title="What goes along">
                {!plan && <p className="cs-note" role="status">Loading…</p>}
                {sameOne && plan && !plan.same && !plan.back && <p className="cs-note">Something here is hidden from other models, so {to.name} starts a new conversation on {modelName ?? "the new model"}.</p>}
                {lines.map((l) => <p key={l} className="cs-note">{l}</p>)}
              </Part>
            )
          )}
          {perm && (
            <Part title="May do">
              <p className="cs-note">
                <b>{perm.short}.</b> {perm.help}
              </p>
            </Part>
          )}
          {unfinished && <SwitchRow title="Carry on right away" help={carryOnHelp(unfinished, was, to.name, carryOn)} checked={carryOn} onChange={(on) => setCarry(on)} disabled={sending} />}
          {error && (
            <p ref={errorRef} className="small dup-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** "Out of messages until 3:20 PM" in the middle of a sentence. */
const lower = (s: string) => `${s[0].toLowerCase()}${s.slice(1)}`;

const RowAvatar = ({ row }: { row: SwitchTo }) => (row.where ? <ServiceAvatar where={row.where} size="sm" label={row.title} /> : <ProviderAvatar provider={row.provider} size="sm" />);

/** One that can go on: who it is, and how much is left of its fullest limit. One that's signed out can be picked too: it signs in next. */
function Row({ row, onPick }: { row: SwitchTo; onPick: () => void }) {
  const off = !!row.why && !row.signIn;
  return (
    <button type="button" className="choice-card dup-dest sw-row" data-switch-account={accountKey(row.provider, row.account)} disabled={off} onClick={onPick}>
      <RowAvatar row={row} />
      <span className="dup-dest-text">
        <span className="choice-card-title">{row.title}</span>
        <span className="choice-card-help">{row.why ?? row.help}</span>
        {!row.why && row.out && <span className="sw-out">{row.out}</span>}
        {!row.why && row.limit && <UsageLine w={row.limit} />}
      </span>
      {!off && <ChevronRight size={16} className="muted" aria-hidden="true" />}
    </button>
  );
}
