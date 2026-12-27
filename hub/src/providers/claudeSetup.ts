// An extra Claude sign-in has a folder of its own (CLAUDE_CONFIG_DIR), where Claude Code keeps its login, limits and
// conversations. That folder starts empty, so by itself a second account would know none of what the person set up for
// Claude Code on this machine: their standing instructions, skills, MCP servers and hooks, and what Claude noted about
// a project. Each extra sign-in is given Main's, unless it has something of its own in the same place:
//
// - instructions, skills, helpers, commands: links to Main's, checked each time a process is about to start;
// - settings.json: merged setting by setting, because some of Main's are about its sign-in (which a link would share too);
// - plugins: Main's folder (CLAUDE_CODE_PLUGIN_CACHE_DIR);
// - MCP servers: given to each chat's process, because Main's are listed in the file that holds its login;
// - notes about a project (its auto memory): Main's folder for them (the autoMemoryDirectory setting). A link there would
//   make Claude Code ask before it reads or saves one.
//
// Never shared: logins and keys, limits, models, and conversations (a chat that moves to another account takes its own
// along: Switches.bring).

import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { claudeHome, claudeNotesDir, claudeProjectRoot, claudeProjectsDir } from "../local-sessions";
import { attempt, isObject, link, linkEach, readObject, real, shareSettings, type Json } from "./sharedSetup";
import { logger } from "../util/log";

const log = logger("claude-setup");

/** What Claude Code reads from its folder besides skills and settings. */
const LINKED = ["CLAUDE.md", "rules", "agents", "commands", "output-styles", "workflows", "loop.md"];
/** Settings about a sign-in, or about what it may use and pays for. */
const OWN_SETTINGS = ["apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "forceLoginMethod", "forceLoginOrgUUID", "model", "availableModels", "modelOverrides", "fastMode"];
/** The same among the environment variables settings can set. */
const OWN_ENV = /^(ANTHROPIC_|AWS_|VERTEX_|GOOGLE_|CLOUD_ML_|CLAUDE_CONFIG_DIR$|CLAUDE_CODE_(OAUTH|USE_|API_KEY|PLUGIN_CACHE_DIR$|SKIP_\w+_AUTH$))/;

/** The folder of an extra sign-in that a process with this environment runs on; null: it runs on Main's folder. */
export function extraClaudeFolder(env: Record<string, string | undefined>): string | null {
  const dir = env.CLAUDE_CONFIG_DIR;
  return dir && resolve(dir) !== resolve(claudeHome()) ? dir : null;
}

/**
 * Brings what an extra sign-in's folder has of the person's setup up to date with Main's. Never throws: a process that
 * starts without some of it is better than none.
 */
export function shareClaudeSetup(dir: string, main = claudeHome()): void {
  for (const name of LINKED) attempt(name, dir, () => link(join(main, name), join(dir, name)));
  // Skill by skill: the account can have more of its own. Those claude.ai keeps up to date (`synced`) are each account's.
  attempt("skills", dir, () => linkEach(join(main, "skills"), join(dir, "skills"), (name) => name.startsWith(".") || name === "synced"));
  attempt("settings", dir, () => shareSettings("settings.json", main, dir, sharedSettings));
}

function sharedSettings(theirs: Json): Json {
  const shared: Json = Object.fromEntries(Object.entries(theirs).filter(([k]) => !OWN_SETTINGS.includes(k)));
  if (isObject(shared.env)) shared.env = Object.fromEntries(Object.entries(shared.env).filter(([k]) => !OWN_ENV.test(k)));
  return shared;
}

/** What else an extra sign-in's processes are started with: Main's plugins, unless it has plugins of its own. */
export function claudeSetupEnv(dir: string, main = claudeHome()): Record<string, string> {
  const some = (folder: string) => Object.keys((readObject(join(folder, "plugins", "installed_plugins.json"))?.plugins as Json | undefined) ?? {}).length > 0;
  return some(main) && !some(dir) ? { CLAUDE_CODE_PLUGIN_CACHE_DIR: join(main, "plugins") } : {};
}

/** The file Claude Code keeps Main's MCP servers in: beside its folder, or in it when that isn't the usual one. */
function mainConfigFile(): string {
  const other = process.env.CLAUDE_CONFIG_DIR || process.env.CROSSTALK_CLAUDE_HOME;
  return other ? join(other, ".claude.json") : join(homedir(), ".claude.json");
}

/**
 * The MCP servers the person added to Claude Code, for every project and for this one, that an extra sign-in doesn't have
 * by itself: for its processes' MCP settings. Not those switched off for this project, on Main or on this account.
 */
export function sharedMcpServers(dir: string, cwd: string): Json {
  const [theirs, own] = [readObject(mainConfigFile()) ?? {}, readObject(join(dir, ".claude.json")) ?? {}];
  const names = new Set([cwd, claudeProjectRoot(cwd), real(cwd)]);
  const here = (c: Json) => [...names].map((n) => (c.projects as Json | undefined)?.[n]).filter(isObject);
  const servers = (c: Json) => [c, ...here(c)].map((x) => x.mcpServers).filter(isObject);
  const not = new Set([...servers(own).flatMap(Object.keys), ...[theirs, own].flatMap(here).flatMap((x) => (Array.isArray(x.disabledMcpServers) ? x.disabledMcpServers : []))]);
  return Object.fromEntries(servers(theirs).flatMap(Object.entries).filter(([name]) => !not.has(name)));
}

/**
 * The folder for Claude Code's own notes about a chat's project that every Claude sign-in on this machine uses: Main's. Notes
 * this one made before are brought there, with nothing replaced. Null when the person set a folder of their own (settings.json).
 */
export function sharedNotesDir(dir: string, cwd: string): string | null {
  if (typeof readObject(join(dir, "settings.json"))?.autoMemoryDirectory === "string") return null;
  const to = claudeNotesDir(cwd);
  try {
    bringNotes(claudeNotesDir(cwd, claudeProjectsDir(dir)), to);
  } catch (e) {
    log.warn(`couldn't bring the notes about ${cwd} from the account in ${dir}: ${e instanceof Error ? e.message : e}`);
  }
  return to;
}

/** Noted in the folder notes were brought from: only what's written there later is brought again (one deleted since stays deleted). */
const BROUGHT = ".crosstalk-brought";

function bringNotes(from: string, to: string) {
  if (!existsSync(from) || lstatSync(from).isSymbolicLink()) return;
  const done = statSync(join(from, BROUGHT), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const names = readdirSync(from).filter((n) => {
    const st = lstatSync(join(from, n));
    return n !== BROUGHT && st.isFile() && st.mtimeMs > done;
  });
  if (!names.length) return;
  mkdirSync(to, { recursive: true, mode: 0o700 });
  const index = "MEMORY.md";
  const both = names.includes(index) && existsSync(join(to, index));
  for (const name of names) if (!existsSync(join(to, name))) copyFileSync(join(from, name), join(to, name));
  // Each has a list of its notes: the lines only this one has go at the end of Main's.
  if (both) {
    const have = readFileSync(join(to, index), "utf8");
    const lines = new Set(have.split("\n").map((l) => l.trim()));
    const more = readFileSync(join(from, index), "utf8").split("\n").filter((l) => l.trim() && !lines.has(l.trim()));
    if (more.length) appendFileSync(join(to, index), `${have.endsWith("\n") || !have ? "" : "\n"}${more.join("\n")}\n`);
  }
  writeFileSync(join(from, BROUGHT), "");
}
