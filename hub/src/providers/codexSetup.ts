// An extra Codex sign-in has a folder of its own (CODEX_HOME), where Codex keeps its login and conversations. That folder
// starts empty, so by itself a second account would know none of what the person set up for Codex on this machine. Each is
// given Main's, unless it has something of its own in the same place (sharedSetup.ts):
//
// - instructions, rules, prompts, helpers, hooks, themes: links to Main's, checked each time a process is about to start;
// - skills and plugins: linked one by one, because an account can have more of its own;
// - config.toml (MCP servers, trusted projects and the rest): merged setting by setting, because some of Main's are about
//   its sign-in (which a link would share too).
//
// Never shared: logins and keys, models, conversations, and what Codex notes about them by itself (its database of each
// account's conversations decides on those).

import { isAbsolute, join, resolve } from "node:path";
import { codexHome } from "../local-sessions";
import { attempt, isObject, link, linkEach, readObject, real, shareSettings, type Format, type Json } from "./sharedSetup";

/** What Codex reads from its folder besides skills, plugins and settings. */
const LINKED = ["AGENTS.md", "AGENTS.override.md", "rules", "prompts", "agents", "hooks.json", "themes"];
/** Settings about a sign-in, or about what it may use and pays for, and where an account's own files are. */
const OWN_SETTINGS = /^(forced_|cli_auth_|chatgpt_base_url$|openai_base_url$|model_(provider|providers|context_window|catalog_json|auto_compact_\w+|post_turn_\w+)$|(review_|oss_)|model$|(plan_mode|model)_reasoning_effort$|service_tier$|profiles?$|sqlite_home$|log_dir$)/;
/** Settings that name a file, which may be given from the folder config.toml is in. */
const FILES = ["model_instructions_file", "experimental_instructions_file", "experimental_compact_prompt_file"];

const TOML_FILE: Format = { parse: (text) => Bun.TOML.parse(text), write: (o) => Bun.TOML.stringify(o) ?? "" };

/** Brings what an extra sign-in's folder has of the person's setup up to date with Main's. Never throws. */
export function shareCodexSetup(dir: string, main = codexHome()): void {
  for (const name of LINKED) attempt(name, dir, () => link(join(main, name), join(dir, name)));
  // Codex's own skills come with it (".system").
  attempt("skills", dir, () => linkEach(join(main, "skills"), join(dir, "skills"), (name) => name.startsWith(".")));
  const cache = join("plugins", "cache");
  const marketplaces = Object.keys(object(readObject(join(main, "config.toml"), TOML_FILE)?.marketplaces));
  attempt("plugins", dir, () => linkEach(join(main, cache), join(dir, cache), (name) => !marketplaces.includes(name)));
  attempt("settings", dir, () => shareSettings("config.toml", main, dir, (theirs) => sharedSettings(theirs, main, dir), TOML_FILE));
}

const object = (v: unknown): Json => (isObject(v) ? v : {});

function sharedSettings(theirs: Json, main: string, dir: string): Json {
  const shared: Json = Object.fromEntries(Object.entries(theirs).filter(([k]) => !OWN_SETTINGS.test(k)));
  const file = (o: Json, k: string) => {
    const path = o[k];
    if (typeof path === "string" && !isAbsolute(path) && !path.startsWith("~")) o[k] = resolve(main, path);
  };
  for (const k of FILES) file(shared, k);
  for (const role of Object.values(object(shared.agents))) if (isObject(role)) file(role, "config_file");
  if (isObject(shared.hooks) && isObject(shared.hooks.state)) shared.hooks = { ...shared.hooks, state: trustedHere(shared.hooks.state, main, dir) };
  return shared;
}

/**
 * Which hooks the person allowed. Codex names each by the file it's in, which for this account is its own link or copy, and
 * runs one only while it's what was allowed (its hash).
 */
function trustedHere(state: Json, main: string, dir: string): Json {
  const from = [...new Set([main, real(main)])];
  return Object.fromEntries(Object.entries(state).map(([name, v]) => {
    const at = from.find((f) => name.startsWith(join(f, "hooks.json:")) || name.startsWith(join(f, "config.toml:")));
    return [at ? join(real(dir), name.slice(at.length)) : name, v];
  }));
}
