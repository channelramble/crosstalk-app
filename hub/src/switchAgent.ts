// Switching a chat to another agent, account or AI service, in the same chat (POST /api/members/:id/switch): Claude
// Code's usage limit runs out in the middle of a job, say, and Codex carries on. The chat stays where it is, with its
// messages, folder and name; what changes is who answers in it. The engine makes the change (Engine.replaceAgent), and
// this decides what goes with it:
//
// - The agent that leaves keeps its conversation, put away with the chat (Store.parkSession). Switched back, it takes it up
//   again and is told only what happened since.
// - The agent that comes is told the rest (Takeover): a note in front of its next prompt, cut to a share of what its model
//   holds (takeoverNote.ts), and a file with the whole record (takeoverRecord.ts).
// - What the person hid from other models (Message.hiddenAt) is in neither. Another model of the same agent goes on in the
//   same conversation, unless that conversation holds something hidden: then it starts a new one, with a note.

import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  CHAT_PROVIDERS,
  DEFAULT_ACCOUNT,
  PERMISSION_MODES,
  PROVIDER_INFO,
  baseModelId,
  chatContextSize,
  isServiceAgent,
  isServiceOnlyAgent,
  memberAccount,
  settingsPath,
  wantsLongContext,
  type ChatOrigin,
  type Member,
  type Message,
  type Provider,
  type Room,
  type ServiceAgent,
  type SwitchPlan,
  type SwitchResult,
  type Unfinished,
} from "@crosstalk/shared";
import { autoCompactLimit, serviceCompactLimit } from "./agents/driver";
import { forgetOneConversation, hasConversation, nameConversation } from "./agents/builtin";
import { isModelAlias } from "./agents/model-lock";
import type { App } from "./app";
import { HOME } from "./config";
import type { ParkedSession } from "./db";
import { dropForkCopies, forkPending } from "./duplicate";
import { HttpError, type LeftBehind, type Replaced, type Standing } from "./engine/engine";
import { knows, pendingTakeover, takeoversOf, withTakeovers, type Takeover } from "./engine/takeovers";
import { claudeProjectDirName, claudeProjectsDir, claudeTranscriptPath } from "./local-sessions";
import { buildTakeoverNote, indented, shortNote, type Note } from "./takeoverNote";
import { Records, recordDir, recordPath } from "./takeoverRecord";
import { logger } from "./util/log";

const log = logger("switch");

/** How much of its model's memory (tokens, up to where the agent sums the conversation up by itself) the note may take, and at most. */
const NOTE_SHARE = 0.4;
const NOTE_MOST = 150_000;
/** The same where every request is paid for by its size: an API key, an AI service. */
const PAID_SHARE = 0.25;
const PAID_MOST = 60_000;
/** A model nobody says the size of, and the least a note is given. */
const NOTE_UNKNOWN = 25_000;
const NOTE_LEAST = 4_000;
/** What an agent that takes up its own conversation again gets of the room left in it, and at least. */
const BACK_SHARE = 0.6;
const BACK_LEAST = 8_000;
/** A plan's model of which the size isn't known (yet). */
const PLAN_WINDOW = 200_000;
/** Claude's models make more tokens of the same text than the others do. */
const CLAUDE_FACTOR = 1.4;
const OTHER_FACTOR = 1.1;
/** The person's own standing instructions for the last agent go in the note itself up to this many characters. */
const OWN_WORDS = 4_000;
/** How long the next agent waits for the record file: a chat of thousands of steps takes a few seconds. */
const RECORD_WAIT_MS = 15_000;

/** Settings that are about a conversation, or sized for the account a chat was on: another account starts without them. */
const OWN_TO_ACCOUNT = ["fast", "ultracode", "autoCompact", "longContext", "helperModel"];

/** Who goes on, and on what. */
interface Target {
  provider: ServiceAgent;
  account: string;
  model: string | null;
  effort: string | null;
}

/** How a switch would go, as things are now. */
interface Prepared {
  /** The same conversation goes on: only its model or effort is another. */
  same: boolean;
  /** Its own conversation from when it answered here before, when it can go on in that. */
  park: ParkedSession | null;
}

type Json = Record<string, unknown>;

/** What people know an agent on an account as: "Claude Code", "Claude Code (Work)", an AI service by its own name. */
export function agentName(app: App, provider: Provider, account: string): string {
  const kind = PROVIDER_INFO[provider]?.name ?? provider;
  if (account === DEFAULT_ACCOUNT) return kind;
  const all = app.providers.accounts();
  const own = all.find((a) => a.provider === provider && a.id === account);
  if (!own) return kind;
  if (own.kind !== "endpoint") return `${kind} (${own.label})`;
  // The same service can be there for two agents: then its name alone doesn't say which.
  return all.some((a) => a !== own && a.label === own.label) ? `${own.label} (${kind})` : own.label;
}

/** The id of the conversation a session goes on in, by the kind of agent it's for; null: it has none. */
function conversationOf(provider: Provider, session: Json): string | null {
  const id = provider === "claude" ? session.sessionId : provider === "codex" ? session.threadId : provider === "builtin" ? session.builtinConversation : provider === "opencode" ? session.acpSessionId : null;
  return typeof id === "string" && id ? id : null;
}

/** What "Always allow" allowed, in any agent's session. */
const ALLOWED = ["allowRules", "allowCommands", "allowFiles", "opencodeAllowed", "builtinAllowed"];

const without = (o: Json, keys: readonly string[]): Json => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const count = (n: number, one: string, more: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;

export class Switches {
  readonly records: Records;

  constructor(private readonly app: App) {
    this.records = new Records(app.store, (room, member) =>
      // A chat kept private from other chats' agents has no file any agent on this machine could open.
      room.privateFromAgents || !takeoversOf(app.store.getMemberSession(member.id)).length ? null : this.gathering(room, member, 0),
    );
    for (const id of recorded()) if (app.store.getMember(id)) this.records.known(id, true);
  }

  /** As the hub starts (never in a test's): records of agents that are gone go too. */
  start() {
    for (const id of recorded()) {
      const member = this.app.store.getMember(id);
      if (!member || !takeoversOf(this.app.store.getMemberSession(id)).length) rmSync(recordDir(id), { recursive: true, force: true });
    }
  }

  // ------------------------------------------------------------------------------------------- names and sizes

  /** What a member is known as: its agent and account. */
  nameOf(member: Pick<Member, "provider" | "config">): string {
    return agentName(this.app, member.provider, memberAccount(member));
  }

  /** The model a chat really runs on, by the name the API takes; null when that can't be told. */
  private runsOn(to: Pick<Target, "provider" | "account" | "model">, came: string | null = null): string | null {
    if (came) return came;
    const ep = this.app.providers.endpointOf(to.provider, to.account);
    if (ep) return to.model || ep.models[0] || null;
    const known = this.app.providers.knownModel(to.provider, to.account, to.model);
    if (known) return known.resolvedModel ?? (isModelAlias(known.id) ? null : known.id);
    return to.model && !isModelAlias(to.model) ? to.model : null;
  }

  private sameModel(a: string | null, b: string | null): boolean {
    return !!a && !!b && baseModelId(a) === baseModelId(b);
  }

  /** What an agent's model holds (null: nobody says), and how full its conversation gets before the agent sums it up by itself. */
  private size(to: Pick<Target, "provider" | "account" | "model">, config: Json): { window: number | null; fills: number | null; paid: boolean } {
    const { providers } = this.app;
    const ep = providers.endpointOf(to.provider, to.account);
    if (ep) {
      const model = to.model || ep.models[0] || "";
      const contextWindow = ep.contexts?.[model] ?? providers.knownModel(to.provider, to.account, model)?.contextWindow ?? ep.contextWindow ?? null;
      const limit = (isServiceOnlyAgent(to.provider) ? serviceCompactLimit : autoCompactLimit)(config, { contextWindow });
      return { window: contextWindow, fills: limit && contextWindow ? Math.min(limit, contextWindow) : limit, paid: true };
    }
    const m = chatContextSize(providers.knownModel(to.provider, to.account, to.model), to.provider === "codex" && wantsLongContext(config));
    const own = autoCompactLimit(config);
    const fills = Math.min(m?.compactAt ?? m?.usable ?? m?.window ?? PLAN_WINDOW, own ?? Number.POSITIVE_INFINITY);
    return { window: m?.window ?? null, fills, paid: providers.isApiKeyAccount(to.provider, to.account) };
  }

  /** How many tokens a takeover's note may take. */
  private budget(to: Pick<Target, "provider" | "account" | "model">, config: Json, t: Pick<Takeover, "since" | "held" | "halved">): number {
    const { fills, paid } = this.size(to, config);
    let n = fills ? Math.min(fills * (paid ? PAID_SHARE : NOTE_SHARE), paid ? PAID_MOST : NOTE_MOST) : NOTE_UNKNOWN;
    // One that goes on in its own conversation has only what that leaves.
    if (t.since > 0 && fills) n = Math.min(n, Math.max(BACK_LEAST, (fills - (t.held ?? fills / 2)) * BACK_SHARE));
    n /= 2 ** (t.halved ?? 0);
    return Math.floor(Math.max(n, Math.min(NOTE_LEAST, fills ? fills * NOTE_SHARE : NOTE_LEAST)));
  }

  // ------------------------------------------------------------------------------------------- what the next one is told

  /** The part of the chat after `since` as this member is told of it. */
  private gathering(room: Room, member: Member, since: number) {
    const { store, engine } = this.app;
    const members = store.listMembers(room.id);
    return {
      store,
      room,
      member,
      since,
      kept: engine.keptFrom(room, member, members),
      nameOf: (m: Message) => {
        const by = members.find((x) => x.id === m.memberId);
        if (!by) return room.chat?.group ? `@${m.authorName}` : this.nameOf(member);
        return room.chat?.group && by.id !== member.id ? `@${by.handle} (${this.nameOf(by)})` : this.nameOf(by);
      },
    };
  }

  private build(room: Room, member: Member, t: Takeover, prompted: ReadonlySet<string>, over: { kept?: (m: Message & { seq: number }) => boolean; record?: string | null } = {}): Note | null {
    const account = memberAccount(member);
    const since = Math.max(t.since, t.after ?? 0);
    const g = this.gathering(room, member, since);
    const path = this.records.path(member.id);
    const factor = member.provider === "claude" && !this.app.providers.endpointOf("claude", account) ? CLAUDE_FACTOR : member.provider === "codex" && account === DEFAULT_ACCOUNT ? 1 : OTHER_FACTOR;
    return buildTakeoverNote({
      ...g,
      ...(over.kept ? { kept: over.kept } : {}),
      takeover: t,
      prompted,
      me: this.nameOf(member),
      budget: this.budget({ provider: member.provider as ServiceAgent, account, model: member.model }, member.config ?? {}, t),
      factor,
      record: over.record !== undefined ? over.record : path && existsSync(path) ? path : null,
      extra: this.around(room, member, t),
      ...(t.since === 0 && t.after ? { earlier: this.app.store.saidUpTo(room.id, t.after) } : {}),
    });
  }

  /** The note an agent gets with its next turn (EngineDeps.takeoverNote); null: there's nothing to tell. */
  note(room: Room, member: Member, t: Takeover, prompted: ReadonlySet<string>): string | null {
    try {
      const n = this.build(room, member, t, prompted);
      if (n) log.info(`telling ${this.nameOf(member)} of ${room.name}: ${n.whole} of ${n.messages} messages whole, ${n.steps} steps, about ${n.tokens.toLocaleString("en-US")} tokens${n.hidden ? `, ${n.hidden} hidden left out` : ""}${t.since ? ` (since #${t.since})` : ""}`);
      return n?.text ?? null;
    } catch (e) {
      log.error(`couldn't write the note for ${room.name}: ${e instanceof Error ? e.stack ?? e.message : e}`);
      const path = this.records.path(member.id);
      return shortNote({ from: t.from, me: this.nameOf(member), back: t.since > 0, cwd: room.cwd, record: path && existsSync(path) ? path : null });
    }
  }

  /** What else the next agent should know: what the last one went by that this one doesn't read by itself, and what still works for it. */
  private around(room: Room, member: Member, t: Takeover): string[] {
    const out: string[] = [];
    const cwd = room.cwd;
    const text = (path: string): string => {
      try {
        return statSync(path).isFile() ? readFileSync(path, "utf8").trim() : "";
      } catch {
        return "";
      }
    };
    // The project's instructions: Claude Code reads CLAUDE.md (AGENTS.md only without one), Codex only AGENTS.md, the others AGENTS.md first.
    const claude = text(join(cwd, "CLAUDE.md"));
    const agents = text(join(cwd, "AGENTS.md"));
    const reads = member.provider === "claude" ? (claude ? "CLAUDE.md" : "AGENTS.md") : member.provider === "codex" || agents ? "AGENTS.md" : "CLAUDE.md";
    const other = reads === "CLAUDE.md" ? agents : claude;
    if (other && other !== (reads === "CLAUDE.md" ? claude : agents) && !/^@AGENTS\.md$/i.test(other)) out.push(`This project's instructions in ${reads === "CLAUDE.md" ? "AGENTS.md" : "CLAUDE.md"} (in that folder) don't come to you by themselves: read them before you change anything.`);
    for (const p of this.alsoReads(room, member, t.was)) {
      const words = p.whole ? text(p.path) : "";
      if (words && words.length <= OWN_WORDS) out.push(`${p.what}:\n${indented(words)}`);
      // OpenCode would ask the person before it opens a single file outside the chat's folder.
      else if (!p.whole || member.provider !== "opencode") out.push(`${p.what}: ${p.path}`);
    }
    const working = this.app.helpers.working(member.id);
    if (working.length) out.push(`${working.length === 1 ? "A helper" : "Helpers"} ${t.from} started ${working.length === 1 ? "is" : "are"} still working (${working.join(", ")}): ${working.length === 1 ? "its report comes" : "their reports come"} to you when ${working.length === 1 ? "it's" : "they're"} done. Don't start the same work again.`);
    return out;
  }

  /**
   * Files outside the chat's folder that the last agent went by and this one doesn't read by itself, which it may read
   * without asking (readable): the person's own standing instructions for that agent (`whole`: the note can hold them), and
   * what Claude Code noted for itself about this project — only while nothing here is hidden from other models, because it
   * may have noted that too.
   */
  private alsoReads(room: Room, member: Member, was: Takeover["was"]): { path: string; what: string; whole?: boolean }[] {
    const { providers, store } = this.app;
    if (!was || (was.provider !== "claude" && was.provider !== "codex") || !providers.hasAccount(was.provider, was.account)) return [];
    const out: { path: string; what: string; whole?: boolean }[] = [];
    const env = this.envOf(was.provider, was.account);
    const kind = PROVIDER_INFO[was.provider].name;
    if (was.provider !== member.provider) {
      const path = was.provider === "claude" ? join(dirname(claudeProjectsDir(env)), "CLAUDE.md") : join(env ?? join(homedir(), ".codex"), "AGENTS.md");
      if (hasText(path)) out.push({ path, whole: true, what: `The user's own standing instructions for ${kind}, which were followed here until now` });
    }
    if (was.provider === "claude" && !store.hiddenMessages(room.id).length) {
      const dir = claudeProjectsDir(env);
      const own = member.provider === "claude" ? claudeProjectsDir(this.envOf("claude", memberAccount(member))) : null;
      const path = join(dir, claudeProjectDirName(room.cwd), "memory", "MEMORY.md");
      if (dir !== own && hasText(path)) out.push({ path, what: `What ${kind} noted for itself about this project (an index; the notes are beside it)` });
    }
    return out;
  }

  /** The folder an account's sign-in lives in, when it isn't the agent's usual one. */
  private envOf(provider: Provider, account: string): string | undefined {
    const env = this.app.providers.agentEnv(provider, account);
    return (provider === "claude" ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME) || undefined;
  }

  /** What a member may read without asking, outside its chat's folder: the chat's record, and what it was told to read. */
  readable(room: Room, member: Member): string[] {
    const record = this.records.path(member.id);
    const was = takeoversOf(this.app.store.getMemberSession(member.id)).at(-1)?.was;
    return [...(record ? [dirname(record)] : []), ...this.alsoReads(room, member, was).map((p) => (basename(p.path) === "MEMORY.md" ? dirname(p.path) : p.path))];
  }

  // ------------------------------------------------------------------------------------------- the switch

  /** Which chat, and who's to go on in it: checked. */
  private asked(memberId: string, body: unknown): { room: Room; member: Member; to: Target } {
    const { store, providers } = this.app;
    const member = store.getMember(memberId);
    const room = member ? store.getRoom(member.roomId) : null;
    if (!member || !room) throw new HttpError(404, "That agent isn't in this chat any more.");
    if (!room.chat) throw new HttpError(400, "Only a chat's agent can be switched");
    const b = (body ?? {}) as Json;
    if (!isServiceAgent(b.provider)) throw new HttpError(400, "Say which agent goes on in this chat");
    const { provider } = b;
    if (room.chat.group && isServiceOnlyAgent(provider)) throw new HttpError(400, `${PROVIDER_INFO[provider].name} can't be in a group chat. Pick Claude Code or Codex for it, on any of their accounts.`);
    const text = (v: unknown, what: string, ok: RegExp): string | null => {
      if (v === undefined || v === null) return null;
      if (typeof v !== "string") throw new HttpError(400, `bad ${what}`);
      const s = v.trim();
      if (s && !ok.test(s)) throw new HttpError(400, `bad ${what}`);
      return s || null;
    };
    const account = text(b.account, "account", /^\S{1,100}$/) ?? DEFAULT_ACCOUNT;
    const to: Target = { provider, account, model: text(b.model, "model", /^\S{1,200}$/), effort: text(b.effort, "effort", /^[a-z]{2,12}$/) };
    if (isServiceOnlyAgent(provider) ? !providers.endpointOf(provider, account) : !providers.hasAccount(provider, account)) throw new HttpError(400, isServiceOnlyAgent(provider) ? `${PROVIDER_INFO[provider].name} needs an account to run on: add one for it in ${settingsPath("ai-services")}.` : "That account doesn't exist for this agent");
    return { room, member, to };
  }

  /** The agent must be there to go on: installed, and signed in. */
  private checkReady(to: Target) {
    const { providers } = this.app;
    const kind = PROVIDER_INFO[to.provider].name;
    const st = providers.list().find((s) => s.provider === to.provider);
    if (st?.checkedAt && !st.installed) throw new HttpError(409, `${kind} isn't installed on ${this.app.machineName()}.`, "not_ready");
    if (providers.accounts().find((a) => a.provider === to.provider && a.id === to.account)?.signedIn === false) throw new HttpError(409, `${agentName(this.app, to.provider, to.account)} isn't signed in on ${this.app.machineName()}.`, "not_ready");
  }

  /** How it would go: in the same conversation, in one of its own from before, or in a new one. */
  private prepare(room: Room, member: Member, to: Target, stands: Pick<Standing, "upTo">): Prepared {
    const { store } = this.app;
    const account = memberAccount(member);
    const hidden = store.hiddenMessages(room.id);
    const next = this.runsOn(to);
    if (to.provider === member.provider && to.account === account) {
      const sameModel = to.model === member.model || this.sameModel(next, this.runsOn({ provider: to.provider, account, model: member.model }, member.resolvedModel ?? null));
      if (sameModel || !this.protects(room, member, hidden, stands.upTo)) return { same: true, park: null };
    }
    const park = store.parkedSessions(member.id).find((p) => {
      if (p.provider !== to.provider || p.account !== to.account || !this.stillThere(room, p)) return false;
      const sameModel = (to.model !== null && to.model === (p.settings.model ?? null)) || this.sameModel(next, p.settings.ran ?? null);
      return sameModel || !hidden.some((m) => knows(takeoversOf(p.session), p.seenSeq, m));
    });
    return { same: false, park: park ?? null };
  }

  /** Whether a conversation put away can be taken up again, as far as that can be told from here. */
  private stillThere(room: Room, p: ParkedSession): boolean {
    const id = conversationOf(p.provider, p.session);
    if (!id) return false;
    if (p.provider === "builtin") return hasConversation(p.memberId, id);
    if (p.provider !== "claude") return true; // Codex and OpenCode say so when it's gone, and start a new one (TurnInput.forNew)
    // Claude Code finds a session only from the folder it was written in, and the chat's may have changed.
    const path = claudeTranscriptPath(id, claudeProjectsDir(this.envOf("claude", p.account)));
    if (!path) return false;
    let real = room.cwd;
    try {
      real = realpathSync(room.cwd);
    } catch {
      // made again as the reply starts
    }
    return [room.cwd, real].some((cwd) => basename(dirname(path)) === claudeProjectDirName(cwd));
  }

  /** The takeover the next agent's session starts with; null when nothing was said that it doesn't have. */
  private takeover(room: Room, member: Member, to: Target, park: ParkedSession | null, left: Pick<LeftBehind, "unfinished" | "goOn" | "left" | "lost" | "turn">): Takeover | null {
    const { store } = this.app;
    const pending = pendingTakeover(store.getMemberSession(member.id));
    const since = park?.seenSeq ?? 0;
    // The one that leaves never got going, and the one before it comes back: what was left is its own.
    const again = !!park && pending?.was?.provider === to.provider && pending.was.account === to.account;
    const join = (a?: string | null, b?: string | null) => [a, b].filter(Boolean).join("\n\n") || undefined;
    const waiting = join(pending?.left, left.left);
    const lost = join(pending?.lost, left.lost);
    // Even when nothing happened in between, remember a return to a parked thread. If the driver discovers
    // that thread is gone, TurnInput.forNew needs the full chat to rebuild it.
    if (!park && !store.saidAfter(room.id, since) && !waiting && !lost) return null;
    const after = store.freshFrom(member.id);
    const cut: Unfinished | null = again ? null : left.unfinished;
    return {
      from: again ? agentName(this.app, to.provider, to.account) : pending?.from ?? this.nameOf(member),
      was: pending?.was ?? { provider: member.provider, account: memberAccount(member) },
      since,
      at: store.maxSeq(room.id),
      ...(after ? { after } : {}),
      ...(park?.settings.context ? { held: park.settings.context } : {}),
      ...(cut ? { cut } : {}),
      ...(cut && cut !== "unanswered" && left.turn ? { turn: pending?.turn ?? left.turn.id } : {}),
      ...(left.goOn ? { goOn: true } : {}),
      ...(waiting ? { left: waiting } : {}),
      ...(lost ? { lost } : {}),
    };
  }

  /** What a switch would bring along, to say before it's made (GET /api/members/:id/switch). Nothing changes. */
  plan(memberId: string, query: unknown): SwitchPlan {
    const { room, member, to } = this.asked(memberId, query);
    const stands = this.app.engine.standing(memberId);
    const p = this.prepare(room, member, to, stands);
    const config = p.park?.settings.config ?? (to.provider === member.provider ? member.config ?? {} : {});
    const { window } = this.size(to, config);
    const before = this.app.store.parkedSessions(member.id).find((x) => x.provider === to.provider && x.account === to.account)?.settings;
    const ran = before ? { model: before.model ?? null, effort: typeof before.config?.effort === "string" ? before.config.effort : null } : null;
    const none = { messages: 0, whole: 0, hidden: 0, steps: 0, tokens: 0 };
    if (p.same) return { back: false, same: true, ...none, record: false, window, unfinished: stands.unfinished, ran };
    const t = this.takeover(room, member, to, p.park, { unfinished: stands.unfinished, goOn: false, left: null, lost: null, turn: stands.turn });
    // As the one that would answer: everything hidden so far is kept from it.
    const as: Member = { ...member, provider: to.provider, model: to.model, config: { ...without(config, ["account"]), ...(to.account === DEFAULT_ACCOUNT ? {} : { account: to.account }) } };
    const n = t && this.build(room, as, t, new Set(), { kept: (m) => !!m.hiddenAt, record: room.privateFromAgents ? null : recordPath(member.id) });
    return { back: !!p.park, same: false, ...(n ? { messages: n.messages, whole: n.whole, hidden: n.hidden, steps: n.steps, tokens: n.tokens } : { ...none, hidden: t ? this.leftOut(room, t) : 0 }), record: !room.privateFromAgents, window, unfinished: stands.unfinished, ran };
  }

  /** Makes the switch (POST /api/members/:id/switch). `by`: the device it was asked on. */
  async switch(memberId: string, body: unknown, by?: string | null): Promise<SwitchResult> {
    const { app } = this;
    const { store, engine } = app;
    const { member, to } = this.asked(memberId, body);
    const b = (body ?? {}) as Json;
    const carryOn = b.carryOn === true;
    this.checkReady(to);
    // What was said in the agent's own app since the chat last looked goes along too.
    await app.chats.sync(member.roomId).catch((e) => log.debug(`sync before a switch: ${e}`));
    // Sizes the hub doesn't know yet (just after a restart): the note is cut to them.
    if (!app.providers.endpointOf(to.provider, to.account)) await Promise.race([app.providers.modelInfo(to.provider, to.account, to.model), Bun.sleep(5_000)]).catch(() => null);
    // Sync and model lookup can take seconds. Another device may already have switched this chat or removed
    // the target account. Revalidate both before disturbing a running reply or its wait.
    const { room, member: now } = this.asked(memberId, body);
    if (now.provider !== member.provider || memberAccount(now) !== memberAccount(member) || now.model !== member.model || now.config?.effort !== member.config?.effort) {
      throw new HttpError(409, "This chat's agent or model just changed. Check who's answering now and try again.", "busy");
    }
    this.checkReady(to);
    const effort = typeof now.config?.effort === "string" && now.config.effort ? now.config.effort : null;
    const { same } = this.prepare(room, now, to, engine.standing(memberId));
    if (same && to.model === now.model && to.effort === effort) throw new HttpError(409, `This chat answers with that already.`, "same");
    const name = same ? this.nameOf(now) : agentName(app, to.provider, to.account);
    const turn = await engine.replaceAgent(memberId, {
      stop: b.stop === true,
      carryOn,
      keep: same,
      waitOver: same ? (carryOn ? "Was waiting for the limit until you changed the model and asked it to carry on." : "Was waiting for the limit until you changed the model.") : carryOn ? `Was waiting for the limit: ${name} carried on instead.` : `Was waiting for the limit until this chat was switched to ${name}.`,
      change: (left) => (same ? this.stay(room, memberId, to, left, by) : this.change(room, memberId, to, left, by)),
    });
    return { member: store.getMember(memberId)!, turn };
  }

  /** Another model or effort in the same conversation. */
  private stay(room: Room, memberId: string, to: Target, left: LeftBehind, by?: string | null): Replaced {
    const { store } = this.app;
    const member = store.getMember(memberId)!;
    // Something in its conversation was hidden while it was being stopped.
    if (!this.prepare(room, member, to, left).same) throw new HttpError(409, "Something in this chat was just hidden. Try again.", "busy");
    const other = to.model !== member.model;
    const session = store.getMemberSession(memberId);
    let next = other ? without(session, ["model", "modelRequested", "effort"]) : session;
    const pending = pendingTakeover(session);
    if (pending && left.goOn) next = withTakeovers(next, [...takeoversOf(session).slice(0, -1), { ...pending, goOn: true }]);
    if (next !== session) store.setMemberSession(memberId, next);
    store.updateMember(memberId, { model: to.model, config: { ...without(member.config ?? {}, ["effort"]), ...(to.effort ? { effort: to.effort } : {}) } });
    const one = !room.chat?.group;
    const where = by?.trim() ? ` on ${by.trim().slice(0, 60)}` : "";
    const words = (m: string | null) => this.app.modelWords(member, m);
    const line = other ? `${one ? "Model" : `@${member.handle}'s model`} changed from ${words(member.model)} to ${words(to.model)}${where}. ${one ? "The" : "Its"} next reply uses it.` : null;
    const how: Record<Unfinished, string> = {
      working: `The user changed your ${other ? "model" : "effort"} while you were working on your last reply, so it was stopped there.`,
      limit: `Your usage limit ran out in the middle of your last reply, and the user changed your ${other ? "model" : "effort"} and asked you to carry on now.`,
      failed: "Your last reply failed, and the user changed your settings and asked you to carry on now.",
      stopped: "The user stopped your last reply, changed your settings, and asked you to carry on now.",
      unanswered: "",
    };
    const why = left.unfinished ? how[left.unfinished] : "";
    return { line, had: left.upTo, note: why && !pending ? `${why} The messages you were answering are above again: finish what was asked, continuing from wherever you'd got to. What you already did is above too: don't do any of it again.` : null, copy: null };
  }

  /** Another agent, account or service, or another model that mustn't have the conversation as it is. Runs inside the engine's change. */
  private change(room: Room, memberId: string, to: Target, left: LeftBehind, by?: string | null): Replaced {
    const { app } = this;
    const { store, chats } = app;
    const member = store.getMember(memberId)!;
    const was = this.nameOf(member);
    const same = to.provider === member.provider && to.account === memberAccount(member);
    const { park } = this.prepare(room, member, to, left);
    const t = this.takeover(room, member, to, park, left);
    const chat = store.getChat(room.id);

    // ---- put away what the last one has, and take up what the next one had
    // (A copy that never forked its original has nothing of its own: the transcript copied for that goes.)
    if (forkPending(member, store.getMemberSession(memberId))) dropForkCopies(app, memberId);
    this.park(room, member, left, park, chat?.origin ?? "web");
    if (park) store.unparkSession(park.id);
    const settings = this.settings(member, to, park);
    let session: Json = park?.session ?? {};
    if (park && to.model !== (park.settings.model ?? null)) session = without(session, ["model", "modelRequested", "effort"]);
    if (t) session = withTakeovers(session, [...takeoversOf(session), t]);
    const others = store.listMembers(room.id).filter((m) => m.id !== memberId);
    const handle = this.handle(room, member, to, others);
    store.setMemberProvider(memberId, to.provider);
    store.updateMember(memberId, { ...settings, handle });
    store.setMemberSession(memberId, session);
    const next = store.getMember(memberId)!;
    // An agent's own apps on this machine know its conversations on the accounts that share theirs.
    if (chat) store.setChatAgent(room.id, to.provider, park && chats.sharesMacSessions(next) ? conversationOf(to.provider, session) : null, park?.settings.origin ?? "web");
    const copy = { kind: "reply" as const, agent: was, provider: member.provider };
    if (!same) store.nameReplies(room.id, memberId, store.maxSeq(room.id), copy);

    // ---- what the chat says about it
    const name = this.nameOf(next);
    const one = !room.chat?.group;
    const where = by?.trim() ? ` on ${by.trim().slice(0, 60)}` : "";
    const hidden = t ? this.leftOut(room, t) : 0;
    const said = one ? `Switched${park ? " back" : ""} from ${was} to ${name}${where}.` : `@${member.handle} was switched${park ? " back" : ""} from ${was} to ${name}${where}${handle !== member.handle ? `, and is @${handle} now` : ""}.`;
    const knowsIt = !t ? "" : park ? " It goes on where it left off, and knows what happened since." : ` It knows this chat ${t.after ? "since it started afresh" : "so far"}.`;
    const line = same
      ? `${one ? "Model" : `@${member.handle}'s model`} changed from ${app.modelWords(member, member.model)} to ${app.modelWords(next, to.model)}${where}. It knows this chat so far, without ${count(hidden, "message", "messages")} you hid from other models.`
      : `${said}${knowsIt}${hidden ? ` ${count(hidden, "hidden message wasn't", "hidden messages weren't")} passed on.` : ""}`;
    log.info(`${room.name}: ${was} → ${name}${park ? " (back in its own conversation)" : ""}${left.unfinished ? `, left ${left.unfinished}` : ""}`);
    return {
      line,
      had: park?.seenSeq ?? 0,
      note: null,
      copy: same ? null : copy,
      ready: () => Promise.race([this.records.write(memberId), Bun.sleep(RECORD_WAIT_MS)]),
    };
  }

  /** How many messages the next one isn't told of, in the part it's told. */
  private leftOut(room: Room, t: Takeover): number {
    return this.app.store.hiddenMessages(room.id).filter((m) => m.seq > Math.max(t.since, t.after ?? 0) && m.authorKind !== "system").length;
  }

  /** Puts away the conversation of the one that leaves, when it has one to go back to. */
  private park(room: Room, member: Member, left: LeftBehind, taken: ParkedSession | null, origin: ChatOrigin) {
    const { store } = this.app;
    const account = memberAccount(member);
    let session = store.getMemberSession(member.id);
    if (member.provider === "builtin" && !conversationOf("builtin", session)) {
      const id = nameConversation(member.id);
      if (id) session = { ...session, builtinConversation: id };
    }
    // A copy that hasn't forked its original's conversation yet has none of its own.
    const own = conversationOf(member.provider, session) && !forkPending(member, session);
    for (const p of store.parkedSessions(member.id)) if (p.id !== taken?.id && p.provider === member.provider && p.account === account) this.dropPark(p);
    if (!own) return;
    const list = takeoversOf(session);
    const pending = pendingTakeover(session);
    store.parkSession({
      memberId: member.id,
      provider: member.provider,
      account,
      // What it was still to be told of, it's told as it comes back, with the rest.
      session: withTakeovers(session, pending ? list.slice(0, -1) : list),
      seenSeq: pending ? pending.since : left.upTo,
      settings: {
        model: member.model,
        ran: this.runsOn({ provider: member.provider as ServiceAgent, account, model: member.model }, member.resolvedModel ?? null),
        config: member.config,
        context: store.contextHeld(member.id),
        origin,
      },
      parkedAt: Date.now(),
    });
  }

  /** How the next one runs: as it did here before, else as a new chat with it would, with this chat's permissions and helpers. */
  private settings(member: Member, to: Target, park: ParkedSession | null): Pick<Member, "model" | "permissionMode" | "config"> {
    const { app } = this;
    const cur = (member.config ?? {}) as Json;
    const place: Json = to.account === DEFAULT_ACCOUNT ? {} : { account: to.account };
    const effort: Json = to.effort ? { effort: to.effort } : {};
    const permissionMode = PERMISSION_MODES.some((m) => m.id === member.permissionMode) ? member.permissionMode : "ask";
    // Helper work stays with whom the person gave it to, unless that's the one that answers now.
    const on = cur.helpersOn as { provider?: unknown; account?: unknown } | undefined;
    const there = !!on && app.providers.accounts().some((a) => a.provider === on.provider && a.id === on.account);
    const helpersOn: Json = there && (CHAT_PROVIDERS as readonly string[]).includes(to.provider) && !(on!.provider === to.provider && on!.account === to.account) ? { helpersOn: on } : {};
    const clean = (c: Json) => without(c, ["account", "effort", "forkNext", "helpersOn"]);
    if (park) return { model: to.model, permissionMode, config: { ...clean((park.settings.config ?? {}) as Json), ...place, ...effort, ...helpersOn } };
    if (to.provider === member.provider) {
      const sized = [memberAccount(member), to.account].some((a) => app.providers.endpointOf(to.provider, a));
      return { model: to.model, permissionMode, config: { ...without(clean(cur), sized ? OWN_TO_ACCOUNT : []), ...place, ...effort, ...helpersOn } };
    }
    return app.chats.settings(to.provider, {
      account: to.account,
      model: to.model,
      effort: to.effort,
      permissionMode,
      // An agent that hands no work out had no say in it: then the machine's default for new chats goes.
      ...(isServiceOnlyAgent(member.provider) ? {} : { helpers: helpersOn.helpersOn ?? null }),
    });
  }

  /** Its @name: a chat's agent has its kind's own; in a group chat one the person gave stays, and one it got by itself follows the agent. */
  private handle(room: Room, member: Member, to: Target, others: Member[]): string {
    if (!room.chat?.group) return PROVIDER_INFO[to.provider].defaultHandle;
    const taken = new Set(others.map((m) => m.handle));
    const { chats } = this.app;
    const auto = chats.groupHandle(member.provider, memberAccount(member), null, taken);
    return member.handle === auto ? chats.groupHandle(to.provider, to.account, null, taken) : member.handle;
  }

  // ------------------------------------------------------------------------------------------- what goes with other changes

  /** Conversations put away go for good, with what's kept of them on disk. */
  private dropPark(p: ParkedSession) {
    this.app.store.unparkSession(p.id);
    const id = p.provider === "builtin" ? conversationOf("builtin", p.session) : null;
    if (id && conversationOf("builtin", this.app.store.getMemberSession(p.memberId)) !== id) forgetOneConversation(p.memberId, id);
  }

  /** The chat went back to before `fromSeq` (EngineDeps.wentBack): conversations that hold it aren't taken up again, and the record is written anew. */
  wentBack(member: Member, fromSeq: number) {
    const { store } = this.app;
    for (const p of store.parkedSessions(member.id)) if (p.seenSeq >= fromSeq) this.dropPark(p);
    // Reports and commands carried across a switch are plain text. They may quote an edited or unsent
    // message even after the transcript is rebuilt. Never replay them when rewinding past that switch.
    const session = store.getMemberSession(member.id);
    const list = takeoversOf(session);
    if (list.some((t) => t.at >= fromSeq && (t.left || t.lost))) {
      const updated = list.map((t) => {
        if (t.at < fromSeq) return t;
        const { left: _left, lost: _lost, ...keep } = t;
        return keep;
      });
      store.setMemberSession(member.id, withTakeovers(session, updated));
    }
    void this.records.refresh(member.id);
  }

  /** The member starts afresh, moves to another account with nothing of this, or is gone. */
  forget(memberId: string) {
    this.app.store.dropParkedSessions(memberId);
    this.records.drop(memberId);
  }

  /** An account is removed from this machine: conversations put away on it can't be taken up again. */
  accountGone(provider: Provider, account: string) {
    for (const p of this.app.store.parkedSessions()) if (p.provider === provider && p.account === account) this.dropPark(p);
  }

  /** Stricter permissions take back what was always allowed: in the conversations put away too. */
  clearAllowed(memberId: string) {
    for (const p of this.app.store.parkedSessions(memberId)) if (ALLOWED.some((k) => k in p.session)) this.app.store.setParkedSession(p.id, without(p.session, ALLOWED));
  }

  /** Whether a member's conversation holds something the person hid, which another model may not get. */
  holdsHidden(room: Room, member: Member): boolean {
    const hidden = this.app.store.hiddenMessages(room.id);
    if (!hidden.length) return false;
    const { upTo } = this.app.engine.standing(member.id);
    return this.protects(room, member, hidden, upTo);
  }

  /** Include unread requests too: a model change in place would deliver them with the very next prompt. */
  private protects(room: Room, member: Member, hidden: (Message & { seq: number })[], upTo: number): boolean {
    if (!hidden.length) return false;
    const list = takeoversOf(this.app.store.getMemberSession(member.id));
    const kept = this.app.engine.keptFrom(room, member);
    return hidden.some((m) => !kept(m) || knows(list, upTo, m) || this.app.engine.inFlightNote(member.id, m.seq));
  }

  /** Whether another model of the same agent and account is really another one (to `model`, from what it answers on now). */
  otherModel(member: Member, model: string | null): boolean {
    if (model === member.model) return false;
    const account = memberAccount(member);
    const to = { provider: member.provider as ServiceAgent, account };
    return !this.sameModel(this.runsOn({ ...to, model }), this.runsOn({ ...to, model: member.model }, member.resolvedModel ?? null));
  }
}

/** The members with a record on disk. */
function recorded(): string[] {
  try {
    return readdirSync(join(HOME, "handoffs")).filter((n) => /^[\w-]+$/.test(n));
  } catch {
    return [];
  }
}

function hasText(path: string): boolean {
  try {
    return statSync(path).isFile() && statSync(path).size > 0;
  } catch {
    return false;
  }
}
