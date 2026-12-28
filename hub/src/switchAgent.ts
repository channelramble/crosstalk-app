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
// - Another of the same agent's own sign-ins (a plan, an API key) goes on in the same conversation too: it's copied to that
//   one's folder as the next reply starts (bring). Claude Code's as it is, so nothing is lost. Codex's without what OpenAI
//   encrypts for the account it was made on (codexConversation.ts), so the original stays put away with the chat, to go back
//   to when nothing was done in between.

import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  CHAT_PROVIDERS,
  DEFAULT_ACCOUNT,
  PERMISSION_MODES,
  PROVIDER_INFO,
  accountBeside,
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
import { ClaudeDriver } from "./agents/claude";
import { isModelAlias } from "./agents/model-lock";
import type { App } from "./app";
import { bringCodexConversation, codexRollout, isFreshCopy, portable, type End } from "./codexConversation";
import { HOME } from "./config";
import type { ParkedSession } from "./db";
import { dropForkCopies, forkPending } from "./duplicate";
import { HttpError, type LeftBehind, type Replaced, type Standing } from "./engine/engine";
import { hiddenSince } from "./engine/hidden";
import { freshSession, hadOf, knows, movedFrom, pendingTakeover, retold, takeoversOf, withTakeovers, type Moved, type News, type Takeover } from "./engine/takeovers";
import { bringClaudeConversation, claudeNotesDir, claudeProjectDirName, claudeProjectsDir, claudeTranscriptPath, codexHome } from "./local-sessions";
import { buildTakeoverNote, gather, gotSomewhere, indented, shortNote, type Note } from "./takeoverNote";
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
  /** The same conversation goes on: on another model or effort, or another of the same agent's sign-ins. */
  same: boolean;
  /** A conversation from when it answered here before, when it can go on in that: its own, or another sign-in's of the same agent. */
  park: ParkedSession | null;
}

type Json = Record<string, unknown>;

/** What people know an agent on an account as: "Claude Code", "Claude Code (Work)" beside another plan, an AI service by its own name. */
export function agentName(app: App, provider: Provider, account: string): string {
  const kind = PROVIDER_INFO[provider]?.name ?? provider;
  const all = app.providers.accounts();
  const own = all.find((a) => a.provider === provider && a.id === account);
  // The same service can be there for two agents: then its name alone doesn't say which.
  if (own?.kind === "endpoint") return all.some((a) => a !== own && a.label === own.label) ? `${own.label} (${kind})` : own.label;
  const beside = accountBeside(all, provider, account);
  return beside ? `${kind} (${beside})` : kind;
}

/** The id of the conversation a session goes on in, by the kind of agent it's for; null: it has none. */
function conversationOf(provider: Provider, session: Json): string | null {
  const id = provider === "claude" ? session.sessionId : provider === "codex" ? session.threadId : provider === "builtin" ? session.builtinConversation : provider === "opencode" ? session.acpSessionId : null;
  return typeof id === "string" && id ? id : null;
}

/** The model a conversation was kept on: another account's "Default" (or another model) starts without it. */
const PINS = ["model", "modelRequested", "effort"];

/** What "Always allow" allowed, in any agent's session. */
const ALLOWED = ["allowRules", "allowCommands", "allowFiles", "opencodeAllowed", "builtinAllowed"];

const without = (o: Json, keys: readonly string[]): Json => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const count = (n: number, one: string, more: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;

export class Switches {
  readonly records: Records;
  /**
   * OpenAI refused a copy of a Codex conversation, although it has nothing in it that's encrypted for another account
   * (copyConversation): until the hub starts again none is made, and a chat that moves to another account is told instead.
   */
  private refusesCopies = false;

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
    // One that couldn't be written, or whose writing the hub's end cut off, is written now.
    void (async () => {
      for (const m of this.app.store.listMembers()) await this.records.due(m.id);
    })();
  }

  /** The chat's record, which what this member reads next names, isn't there: its turn waits for it a while (EngineDeps.recordDue). */
  recordDue(memberId: string): Promise<unknown> | null {
    const due = this.records.due(memberId);
    return due && Promise.race([due, Bun.sleep(RECORD_WAIT_MS)]);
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

  private build(room: Room, member: Member, t: Takeover, prompted: ReadonlySet<string>, over: { kept?: (m: Message & { seq: number }) => boolean; record?: string | null; until?: { seq: number; at: number } } = {}): Note | null {
    const account = memberAccount(member);
    const since = Math.max(t.since, t.after ?? 0);
    const g = this.gathering(room, member, since);
    const factor = this.app.providers.endpointOf(member.provider, account) ? OTHER_FACTOR : member.provider === "claude" ? CLAUDE_FACTOR : member.provider === "codex" ? 1 : OTHER_FACTOR;
    return buildTakeoverNote({
      ...g,
      ...(over.kept ? { kept: over.kept } : {}),
      ...(over.until ? { until: over.until, summary: true } : {}),
      takeover: t,
      prompted,
      me: this.nameOf(member),
      // In a summary's place it shares the room with the rest of that conversation, as one does that goes behind one.
      budget: this.budget({ provider: member.provider as ServiceAgent, account, model: member.model }, member.config ?? {}, over.until ? { since: 1, held: this.app.store.contextHeld(member.id) ?? undefined } : t),
      factor,
      record: over.record !== undefined ? over.record : this.records.path(member.id),
      extra: over.until ? [] : this.around(room, member, t),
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
      return shortNote({ from: t.from, me: this.nameOf(member), back: t.since > 0, cwd: room.cwd, record: this.records.path(member.id) });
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
      const path = was.provider === "claude" ? join(dirname(claudeProjectsDir(env)), "CLAUDE.md") : join(env ?? codexHome(), "AGENTS.md");
      if (hasText(path)) out.push({ path, whole: true, what: `The user's own standing instructions for ${kind}, which were followed here until now` });
    }
    // Every Claude sign-in on this machine keeps these in one place (claudeSetup.ts).
    if (was.provider === "claude" && member.provider !== "claude" && !store.hiddenMessages(room.id).length) {
      const path = join(claudeNotesDir(room.cwd), "MEMORY.md");
      if (hasText(path)) out.push({ path, what: `What ${kind} noted for itself about this project (an index; the notes are beside it)` });
    }
    return out;
  }

  /** The folder an account's sign-in lives in, when it isn't the agent's usual one. */
  private envOf(provider: Provider, account: string): string | undefined {
    const env = this.app.providers.agentEnv(provider, account);
    return (provider === "claude" ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME) || undefined;
  }

  /** Where a sign-in's conversations are: Claude Code's projects, or Codex's own folder. */
  private folderOf(provider: Provider, account: string): string {
    const env = this.envOf(provider, account);
    return provider === "codex" ? env ?? codexHome() : claudeProjectsDir(env);
  }

  /** What a member may read without asking, outside its chat's folder: the chat's record, what it was told to read, and its own saved outputs. */
  readable(room: Room, member: Member): string[] {
    const record = this.records.path(member.id);
    const was = takeoversOf(this.app.store.getMemberSession(member.id)).at(-1)?.was;
    return [...(record ? [dirname(record)] : []), ...this.alsoReads(room, member, was).map((p) => (basename(p.path) === "MEMORY.md" ? dirname(p.path) : p.path)), ...this.savedOutputs(member)];
  }

  /** Where a conversation that moved between Claude sign-ins saved long outputs before: it knows them by where they were then. */
  private savedOutputs(member: Member): string[] {
    const { providers, store } = this.app;
    const id = member.provider === "claude" ? conversationOf("claude", store.getMemberSession(member.id)) : null;
    if (!id) return [];
    const others = new Set(providers.accounts().filter((a) => a.provider === "claude" && !providers.endpointOf("claude", a.id)).map((a) => this.folderOf("claude", a.id)));
    others.delete(this.folderOf("claude", memberAccount(member)));
    return [...others].flatMap((projects) => {
      const dir = claudeTranscriptPath(id, projects)?.slice(0, -".jsonl".length);
      return dir && existsSync(dir) ? [dir] : [];
    });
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
    if (provider === "duet" && !this.app.duet.on) throw new HttpError(400, `Claude Duet's connector is off. Turn it on in ${settingsPath("agent-duet")} first.`);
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
  private prepare(room: Room, member: Member, to: Target, stands: Pick<Standing, "newest">): Prepared {
    const { store } = this.app;
    const account = memberAccount(member);
    const hidden = store.hiddenMessages(room.id);
    const next = this.runsOn(to);
    const session = store.getMemberSession(member.id);
    const moves = to.account !== account;
    const now = { provider: member.provider, account, memberId: member.id, session };
    if (to.provider === member.provider && (!moves || (this.takesUp(now, to, store.contextHeld(member.id)) && this.stillThere(room, now) && !forkPending(member, session) && !this.leftAsItWas(room, member, to)))) {
      // "Default" and an alias can be another model on another account.
      const sameModel = (!moves && to.model === member.model) || this.sameModel(next, this.runsOn({ provider: to.provider, account, model: member.model }, member.resolvedModel ?? null));
      if (sameModel || !this.protects(room, member, hidden, stands.newest)) return { same: true, park: null };
    }
    const parks = store.parkedSessions(member.id).filter((p) => {
      const own = p.provider === to.provider && p.account === to.account;
      if (!this.stillThere(room, p) || !(own || this.takesUp(p, to, p.settings.context))) return false;
      const sameModel = (own && to.model !== null && to.model === (p.settings.model ?? null)) || this.sameModel(next, p.settings.ran ?? null);
      return sameModel || !hidden.some((m) => knows(takeoversOf(p.session), Math.max(p.seenSeq, hadOf(p.session)), m));
    });
    // The one that holds the most of the chat; its own, when another sign-in's holds no more.
    const own = (p: ParkedSession) => Number(p.account === to.account);
    const park = parks.sort((a, b) => b.seenSeq - a.seenSeq || own(b) - own(a))[0];
    return { same: false, park: park ?? null };
  }

  /**
   * Whether a conversation can go on with another sign-in (`to`): both are the same agent's own (a model server's models are
   * others', and mostly smaller), and what it holds (`held` tokens) fits the model there. Codex's goes on in a copy
   * (copyCodex), so it must be there to copy.
   */
  private takesUp(p: Pick<ParkedSession, "provider" | "account" | "session">, to: Target, held: number | null | undefined): boolean {
    const { provider } = p;
    if (provider !== to.provider || (provider !== "claude" && provider !== "codex") || [p.account, to.account].some((a) => this.app.providers.endpointOf(provider, a))) return false;
    if (provider === "codex" && (this.refusesCopies || !this.codexFile(p))) return false;
    const { window } = this.size(to, {});
    return !(held && window && held >= window);
  }

  /** The file of a Codex conversation, or null. */
  private codexFile(p: Pick<ParkedSession, "account" | "session">): string | null {
    const id = conversationOf("codex", p.session);
    return id && codexRollout(id, movedFrom(p.session)?.folder ?? this.folderOf("codex", p.account));
  }

  /**
   * Whether the chat goes back to another of Codex's accounts with nothing done since it left that: then it takes up its
   * own conversation from there, which has more in it than the copy that went on (codexConversation.ts). Not when the copy
   * was never made: that's the same one.
   */
  private leftAsItWas(room: Room, member: Member, to: Target): boolean {
    const { store } = this.app;
    if (to.provider !== "codex" || movedFrom(store.getMemberSession(member.id))?.folder === this.folderOf("codex", to.account)) return false;
    const own = store.parkedSessions(member.id).find((p) => p.provider === "codex" && p.account === to.account);
    return !!own && !!this.codexFile(own) && !gather(this.gathering(room, member, own.seenSeq)).entries.some((e) => e.m.memberId === member.id && gotSomewhere(e));
  }

  /** Whether a copy of a chat for `to` can go on with all its agent remembers: on its own account, or another of the same agent's own sign-ins (duplicate.ts). */
  copyRemembers(member: Member, to: Target): boolean {
    const now = { provider: member.provider, account: memberAccount(member), session: this.app.store.getMemberSession(member.id) };
    return to.provider === now.provider && (to.account === now.account || this.takesUp(now, to, this.app.store.contextHeld(member.id)));
  }

  /** Whether a conversation put away can be taken up again, as far as that can be told from here. */
  private stillThere(room: Room, p: Pick<ParkedSession, "provider" | "account" | "memberId" | "session">): boolean {
    const id = conversationOf(p.provider, p.session);
    if (!id) return false;
    if (p.provider === "builtin") return hasConversation(p.memberId, id);
    if (p.provider === "codex" && movedFrom(p.session)) return !!this.codexFile(p);
    if (p.provider !== "claude") return true; // Codex and OpenCode say so when it's gone, and start a new one (TurnInput.forNew)
    // Claude Code finds a session only from the folder it was written in, and the chat's may have changed.
    const path = claudeTranscriptPath(id, movedFrom(p.session)?.folder ?? this.folderOf("claude", p.account));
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
    const waiting = [...(pending?.left ?? []), ...left.left];
    const lost = [...(pending?.lost ?? []), ...left.lost];
    // Even when nothing happened in between, remember a return to a parked thread. If the driver discovers
    // that thread is gone, TurnInput.forNew needs the full chat to rebuild it.
    if (!park && !store.saidAfter(room.id, since) && !waiting.length && !lost.length) return null;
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
      ...(waiting.length ? { left: waiting } : {}),
      ...(lost.length ? { lost } : {}),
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
    const going = this.app.engine.wouldEnd(memberId);
    const ends = going ? { ends: going } : {};
    if (p.same) {
      const moves = to.account !== memberAccount(member);
      return { back: false, same: true, ...none, tokens: this.app.store.contextHeld(member.id) ?? 0, record: false, window, unfinished: stands.unfinished, ran, ...ends, ...(moves ? { rereads: this.app.providers.isApiKeyAccount(to.provider, to.account) ? "key" : "plan" } : {}) };
    }
    const t = this.takeover(room, member, to, p.park, { unfinished: stands.unfinished, goOn: false, left: [], lost: [], turn: stands.turn });
    // As the one that would answer: everything hidden so far is kept from it.
    const as: Member = { ...member, provider: to.provider, model: to.model, config: { ...without(config, ["account"]), ...(to.account === DEFAULT_ACCOUNT ? {} : { account: to.account }) } };
    const n = t && this.build(room, as, t, new Set(), { kept: (m) => !!m.hiddenAt, record: room.privateFromAgents ? null : recordPath(member.id) });
    return { back: !!p.park, same: false, ...(n ? { messages: n.messages, whole: n.whole, hidden: n.hidden, steps: n.steps, tokens: n.tokens } : { ...none, hidden: t ? this.leftOut(room, t) : 0 }), record: !room.privateFromAgents, window, unfinished: stands.unfinished, ran, ...ends };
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
    await app.chats.sync(member.roomId, true).catch((e) => log.debug(`sync before a switch: ${e}`));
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
    const settings = same && to.account === memberAccount(now);
    if (settings && to.model === now.model && to.effort === effort) throw new HttpError(409, `This chat answers with that already.`, "same");
    const name = agentName(app, to.provider, to.account);
    const turn = await engine.replaceAgent(memberId, {
      stop: b.stop === true,
      carryOn,
      keep: same,
      waitOver: settings ? (carryOn ? "Was waiting for the limit until you changed the model and asked it to carry on." : "Was waiting for the limit until you changed the model.") : carryOn ? `Was waiting for the limit: ${name} carried on instead.` : `Was waiting for the limit until this chat was switched to ${name}.`,
      change: (left) => (same ? this.stay(room, memberId, to, left, by) : this.change(room, memberId, to, left, by)),
    });
    return { member: store.getMember(memberId)!, turn };
  }

  /** The same conversation goes on: on another model or effort, or with another of the same agent's sign-ins. */
  private stay(room: Room, memberId: string, to: Target, left: LeftBehind, by?: string | null): Replaced {
    const { store, chats } = this.app;
    const member = store.getMember(memberId)!;
    // Something in its conversation was hidden while it was being stopped.
    if (!this.prepare(room, member, to, left).same) throw new HttpError(409, "Something in this chat was just hidden. Try again.", "busy");
    const moves = to.account !== memberAccount(member);
    const other = to.model !== member.model;
    const was = this.nameOf(member);
    const session = store.getMemberSession(memberId);
    const chat = store.getChat(room.id);
    let next = other || moves ? without(session, PINS) : session;
    if (moves) {
      // Its replies until now are named after the account they came from (nameReplies), and are in it all the same.
      next = { ...next, had: Math.max(hadOf(next), left.newest) };
      next = this.moving(room, next, { provider: member.provider, account: memberAccount(member) }, to.account);
      // Codex goes on in a copy, so what it had here stays to come back to (leftAsItWas), unless it never got going here.
      if (member.provider === "codex" && !movedFrom(session)) this.park(room, member, left, null, chat?.origin ?? "web");
      // Back where it still is, with no copy made: what was put away there is this one.
      if (member.provider === "codex" && !movedFrom(next)) for (const p of store.parkedSessions(memberId)) if (p.provider === "codex" && p.account === to.account) this.dropPark(p);
    }
    const pending = pendingTakeover(session);
    if (pending && left.goOn) next = withTakeovers(next, [...takeoversOf(session).slice(0, -1), { ...pending, goOn: true }]);
    if (next !== session) store.setMemberSession(memberId, next);
    if (moves) store.updateMember(memberId, { ...this.settings(member, to, null), handle: this.handle(room, member, to, store.listMembers(room.id).filter((m) => m.id !== memberId)) });
    else store.updateMember(memberId, { model: to.model, config: { ...without(member.config ?? {}, ["effort"]), ...(to.effort ? { effort: to.effort } : {}) } });

    // ---- in words, for the chat and for the agent
    const now = store.getMember(memberId)!;
    const one = !room.chat?.group;
    const where = by?.trim() ? ` on ${by.trim().slice(0, 60)}` : "";
    const [before, after] = [this.app.modelWords(member, member.model), this.app.modelWords(now, to.model)];
    let line: string | null = null;
    let copy: Replaced["copy"] = null;
    if (moves) {
      // The Mac's own apps know the conversation where it is now, if they share that folder. (Codex's copy isn't made yet: broughtBack.)
      if (chat) store.setChatAgent(room.id, to.provider, chats.sharesMacSessions(now) && !(to.provider === "codex" && movedFrom(next)) ? conversationOf(to.provider, next) : null, chat.origin);
      copy = { kind: "reply", agent: was, provider: member.provider };
      store.nameReplies(room.id, memberId, store.maxSeq(room.id), copy);
      line = `${one ? "Switched" : `@${member.handle} was switched`} from ${was} to ${this.nameOf(now)}${where}${now.handle !== member.handle ? `, and is @${now.handle} now` : ""}. It goes on in the same conversation${before !== after ? `, on ${after}` : ""}.`;
      log.info(`${room.name}: ${was} → ${this.nameOf(now)} (the same conversation)${left.unfinished ? `, left ${left.unfinished}` : ""}`);
    } else if (other) line = `${one ? "Model" : `@${member.handle}'s model`} changed from ${before} to ${after}${where}. ${one ? "The" : "Its"} next reply uses it.`;
    const did = moves ? `switched this chat to another of their ${to.provider === "codex" ? "Codex" : "Claude"} accounts` : `changed your ${other ? "model" : "effort"}`;
    const how: Record<Unfinished, string> = {
      working: `The user ${did} while you were working on your last reply, so it was stopped there.`,
      limit: `Your usage limit ran out in the middle of your last reply, and the user ${did} and asked you to carry on now.`,
      failed: `Your last reply failed, and the user ${moves ? did : "changed your settings"} and asked you to carry on now.`,
      stopped: `The user stopped your last reply, ${moves ? did : "changed your settings"}, and asked you to carry on now.`,
      unanswered: "",
    };
    const why = left.unfinished ? how[left.unfinished] : "";
    return { line, had: left.upTo, note: why && !pending ? `${why} The messages you were answering are above again: finish what was asked, continuing from wherever you'd got to. What you already did is above too: don't do any of it again.` : null, copy };
  }

  /** A conversation that goes on with another sign-in, noted as where it is until it's brought there (bring); one that shares its folder has it already. */
  private moving(room: Room, session: Json, was: Moved["was"], to: string): Json {
    const { moved: _before, ...rest } = session;
    const folder = movedFrom(session)?.folder ?? this.folderOf(was.provider, was.account);
    if (folder === this.folderOf(was.provider, to)) return rest;
    return { ...rest, moved: { folder, from: agentName(this.app, was.provider, was.account), was, at: this.app.store.maxSeq(room.id) } satisfies Moved };
  }

  /**
   * A conversation that moved from another sign-in of the same agent (Moved) is copied to this one's folder, once nothing of
   * the old process runs any more: as its next reply starts, or before it goes back to an earlier message (EngineDeps.
   * bringConversation). When there's nothing to go on in (its file is gone, or someone went on in it in the Claude app
   * meanwhile), a new one starts, told the whole chat. Returns why it can't be done right now, in plain words; else null.
   */
  bring(room: Room, member: Member): string | null {
    const { store, chats, engine } = this.app;
    const session = store.getMemberSession(member.id);
    const moved = movedFrom(session);
    if (!moved) return null;
    const { moved: _done, ...rest } = session;
    const id = member.provider === "claude" ? conversationOf("claude", session) : null;
    const to = this.folderOf(member.provider, memberAccount(member));
    let how: ReturnType<typeof bringClaudeConversation> = null;
    try {
      if (member.provider === "codex" && this.copyCodex(room, member, rest, moved.folder)) return null;
      // Never under a Claude app that has the copy there open: both would write to it.
      if (id && to === claudeProjectsDir() && ClaudeDriver.sessionsInUse().has(id)) return "This chat is open in the Claude app right now. Close it there, then tap Try again. Or duplicate this chat to go on in a copy.";
      if (id) how = bringClaudeConversation(id, moved.folder, to);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      log.error(`couldn't copy the conversation of ${room.name} to ${to}: ${why}`);
      return `Couldn't copy this chat's conversation to ${this.nameOf(member)}'s folder (${why}). Make some room on ${this.app.machineName()} if its disk is full, then tap Try again. Or switch back.`;
    }
    if (id && how) {
      store.setMemberSession(member.id, rest);
      if (how === "copied") chats.broughtBack(room, member, id);
      return null;
    }
    const list = takeoversOf(rest);
    store.setMemberSession(member.id, freshSession(rest, list.length ? retold(list) : [{ from: moved.from, was: moved.was, since: 0, at: moved.at }]));
    const seen = store.getLastSeen(member.id);
    store.setLastSeen(member.id, seen.seq, 0, seen.pending); // a group chat's briefing comes again too
    engine.newsAgain(member.id);
    log.warn(`${room.name}: its conversation couldn't be brought to ${to}; a new one starts, told the chat`);
    engine.systemMessage(room.id, `${this.nameOf(member)} couldn't go on in the same conversation: it isn't on ${this.app.machineName()} any more${member.provider === "claude" ? ", or it went on in the Claude app too" : ""}. It starts a new one, and knows this chat so far.`);
    return null;
  }

  /**
   * Gives a member's Codex conversation (in the folder `from`, up to `end`) a copy in its own account's folder, without what
   * only another account can read (codexConversation.ts), and goes on in that. False: there's nothing to copy.
   */
  private copyCodex(room: Room, member: Member, session: Json, from: string, end: End | null = null): boolean {
    const { store, chats } = this.app;
    const id = conversationOf("codex", session);
    const copy = id && portable(id, from, end);
    if (!copy) return false;
    const part = copy.summedAt === null ? null : this.toldAgain(room, member, copy.summedAt);
    const note = part && this.build(room, member, part, new Set(), { until: { seq: part.upTo!, at: copy.summedAt! }, record: room.privateFromAgents ? null : recordPath(member.id) });
    const threadId = bringCodexConversation(copy, this.folderOf("codex", memberAccount(member)), note?.text ?? null);
    const { ownServerThread: _server, ...rest } = session;
    let next: Json = { ...rest, threadId, copied: rest.lastTurn ?? "", copyOf: [...(Array.isArray(rest.copyOf) ? rest.copyOf : []), id] };
    if (part) next = hiddenSince(withTakeovers(next, [part, ...takeoversOf(rest).filter((t) => !t.with || (t.upTo ?? 0) > part.upTo!)]), part.upTo!);
    store.setMemberSession(member.id, next);
    chats.broughtBack(room, member, threadId, copy.turns);
    if (part) void this.records.write(member.id);
    log.info(`${room.name}: its Codex conversation goes on in a copy for ${this.nameOf(member)}${note ? `, with about ${note.tokens.toLocaleString("en-US")} tokens of the chat in its summary's place` : ""}`);
    return true;
  }

  /**
   * A conversation was summed up at `at`, and the summary can't be read any more: that part of the chat, as told of again in
   * its place. What the conversation knew that's hidden by now isn't said again, and still counts as known: the person's own
   * messages stay beside a summary, with notes that came with them.
   */
  private toldAgain(room: Room, member: Member, at: number): Takeover {
    const { store, engine } = this.app;
    const list = takeoversOf(store.getMemberSession(member.id));
    const upTo = store.newestBy(room.id, at);
    const last = list.findLast((t) => t.with && (t.upTo ?? 0) <= upTo);
    const after = store.freshFrom(member.id);
    const kept = engine.keptFrom(room, member);
    const read = store.getLastSeen(member.id).seq;
    return {
      from: last?.from ?? this.nameOf(member),
      was: last?.was ?? { provider: member.provider, account: memberAccount(member) },
      since: 0,
      ...(after ? { after } : {}),
      at: last?.at ?? 0,
      upTo,
      with: [],
      omitted: store.hiddenMessages(room.id).filter((m) => m.seq <= upTo && kept(m) && !knows(list, read, m)).map((m) => m.seq),
    };
  }

  /**
   * OpenAI refused a member's Codex conversation at this turn for what it holds, encrypted for another account (somebody
   * signed in to this one with another ChatGPT account, say): it goes on in a copy without that (EngineDeps.copyConversation).
   * False when there's none to make, or it was a fresh copy already: OpenAI takes none, then.
   */
  copyConversation(room: Room, member: Member, turn: string): boolean {
    if (member.provider !== "codex") return false;
    const session = this.app.store.getMemberSession(member.id);
    if (isFreshCopy(session)) {
      this.refusesCopies = true;
      log.warn(`${room.name}: OpenAI refused the copy of its Codex conversation. Chats that move to another Codex account are told what was said instead, until the hub starts again`);
      return false;
    }
    try {
      return this.copyCodex(room, member, session, this.folderOf("codex", memberAccount(member)), { before: turn });
    } catch (e) {
      log.error(`couldn't copy the Codex conversation of ${room.name}: ${e instanceof Error ? e.message : e}`);
      return false;
    }
  }

  /**
   * A duplicate of this chat goes on with another of Codex's accounts, remembering what its agent does up to the turn `after`:
   * the conversation made for that in that account's folder, and the turns it has. Null: there's nothing to copy.
   */
  codexCopyFor(room: Room, member: Member, to: Pick<Target, "account" | "model">, after: string | null): { threadId: string; turns: string[] } | null {
    const session = this.app.store.getMemberSession(member.id);
    const id = conversationOf("codex", session);
    const copy = id && portable(id, movedFrom(session)?.folder ?? this.folderOf("codex", memberAccount(member)), after ? { after } : null);
    if (!copy) return null;
    const part = copy.summedAt === null ? null : this.toldAgain(room, member, copy.summedAt);
    const as: Member = { ...member, model: to.model, config: { ...without((member.config ?? {}) as Json, ["account"]), ...(to.account === DEFAULT_ACCOUNT ? {} : { account: to.account }) } };
    const note = part && this.build(room, as, part, new Set(), { until: { seq: part.upTo!, at: copy.summedAt! }, record: null });
    return { threadId: bringCodexConversation(copy, this.folderOf("codex", to.account), note?.text ?? null), turns: copy.turns };
  }

  /** A member's conversation is gone: all of the chat is what a new one is told, with the record of it in a file (EngineDeps.tellAgain). */
  async tellAgain(room: Room, member: Member): Promise<Takeover[]> {
    if (!room.chat) return [];
    const { store } = this.app;
    const session = store.getMemberSession(member.id);
    const list = takeoversOf(session);
    const after = store.freshFrom(member.id);
    // When nobody else answered here, what's hidden from other models was said to this one (`at`).
    const all = list.length ? retold(list) : [{ from: this.nameOf(member), was: { provider: member.provider, account: memberAccount(member) }, since: 0, at: 0, ...(after ? { after } : {}) }];
    store.setMemberSession(member.id, withTakeovers(session, all));
    await Promise.race([this.records.write(member.id), Bun.sleep(RECORD_WAIT_MS)]);
    return all;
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
    if (park && (to.model !== (park.settings.model ?? null) || park.account !== to.account)) session = without(session, PINS);
    if (park && park.account !== to.account) session = this.moving(room, session, { provider: park.provider, account: park.account }, to.account);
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
      session: withTakeovers(left.newest > left.upTo ? { ...session, had: left.newest } : session, pending ? list.slice(0, -1) : list),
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
    const { store, engine } = this.app;
    for (const p of store.parkedSessions(member.id)) if (Math.max(p.seenSeq, hadOf(p.session)) >= fromSeq) this.dropPark(p);
    // A report nobody has read can quote the reply it came from, so it goes when that does. Where one kept by an older
    // version came from isn't known (undefined): one that went along with a switch goes when the chat goes back past that.
    const session = store.getMemberSession(member.id);
    const gone = (n: News) => n.of?.some((turn) => !store.getMessage(store.getTurn(turn)?.replyMessageId ?? ""));
    let unread = engine.uncarry(member.id, (n) => !!gone(n));
    const list = takeoversOf(session).map((t) => {
      if (t.at < fromSeq) return t;
      const left = t.left?.filter((n) => gone(n) === false);
      unread += (t.left?.length ?? 0) - (left?.length ?? 0);
      return { ...t, left, lost: t.lost?.filter((n) => gone(n) === false) };
    });
    if (list.length) store.setMemberSession(member.id, withTakeovers(session, list));
    if (unread) engine.systemMessage(member.roomId, `${unread === 1 ? "A report nobody had read yet was" : `${unread} reports nobody had read yet were`} left out: ${unread === 1 ? "it was" : "they were"} about messages that are gone now.`);
    void this.records.refresh(member.id);
  }

  /** The member starts afresh, moves to another account with nothing of this, or is gone. */
  forget(memberId: string) {
    this.app.store.dropParkedSessions(memberId);
    this.records.drop(memberId);
  }

  /** An account is removed from this machine: conversations put away on it can't be taken up again. */
  accountGone(provider: Provider, account: string) {
    const { store, providers } = this.app;
    for (const p of store.parkedSessions()) if (p.provider === provider && p.account === account) this.dropPark(p);
    if (provider !== "claude" && provider !== "codex") return;
    // Its folder goes with it: conversations still in there that moved to another account are brought there now.
    const dir = providers.accountDir(provider, account);
    const gone = provider === "codex" ? dir : claudeProjectsDir(dir);
    for (const m of store.listMembers()) {
      const room = movedFrom(store.getMemberSession(m.id))?.folder === gone ? store.getRoom(m.roomId) : null;
      if (room) this.bring(room, m);
    }
  }

  /** Stricter permissions take back what was always allowed: in the conversations put away too. */
  clearAllowed(memberId: string) {
    for (const p of this.app.store.parkedSessions(memberId)) if (ALLOWED.some((k) => k in p.session)) this.app.store.setParkedSession(p.id, without(p.session, ALLOWED));
  }

  /** Whether a member's conversation holds something the person hid, which another model may not get. */
  holdsHidden(room: Room, member: Member): boolean {
    const hidden = this.app.store.hiddenMessages(room.id);
    if (!hidden.length) return false;
    return this.protects(room, member, hidden, this.app.engine.standing(member.id).newest);
  }

  /** Include unread requests too: a model change in place would deliver them with the very next prompt. */
  private protects(room: Room, member: Member, hidden: (Message & { seq: number })[], upTo: number): boolean {
    if (!hidden.length) return false;
    const list = takeoversOf(this.app.store.getMemberSession(member.id));
    const kept = this.app.engine.keptFrom(room, member);
    return hidden.some((m) => !kept(m) || knows(list, upTo, m) || this.app.engine.inFlightNote(member.id, m.seq));
  }

  /** Whether another model of the same agent, or the same on another account, is really another one (to `model`, from what it answers on now). */
  otherModel(member: Member, model: string | null, account = memberAccount(member)): boolean {
    const now = { provider: member.provider as ServiceAgent, account: memberAccount(member), model: member.model };
    if (model === now.model && account === now.account) return false;
    return !this.sameModel(this.runsOn({ ...now, account, model }), this.runsOn(now, member.resolvedModel ?? null));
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
