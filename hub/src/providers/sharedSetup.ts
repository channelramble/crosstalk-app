// An agent's extra sign-in has a folder of its own, which starts empty. What the person set up for that agent on this
// machine is brought there from Main's folder: links to files and folders, and settings merged one by one. What's shared
// of each agent is claudeSetup.ts's and codexSetup.ts's.

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { logger } from "../util/log";

const log = logger("account-setup");

export type Json = Record<string, unknown>;

export const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** How a settings file is written. */
export interface Format {
  parse(text: string): unknown;
  write(o: Json): string;
}
export const JSON_FILE: Format = { parse: (text) => JSON.parse(text), write: (o) => `${JSON.stringify(o, null, 2)}\n` };

/** A settings file's object: {} when there's no such file, null when it can't be read (being written, or not in this format). */
export function readObject(path: string, format = JSON_FILE): Json | null {
  try {
    if (!existsSync(path)) return {};
    const v = format.parse(readFileSync(path, "utf8"));
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

function writeObject(path: string, o: Json, format = JSON_FILE) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, format.write(o), { mode: 0o600 });
  renameSync(temp, path);
}

/** Does one part of the sharing. Never throws: a process that starts without some of the setup is better than none. */
export function attempt(what: string, dir: string, fn: () => void) {
  try {
    fn();
  } catch (e) {
    log.warn(`couldn't share ${what} with the account in ${dir}: ${e instanceof Error ? e.message : e}`);
  }
}

/** Makes `to` a link to Main's `from`, unless the account has something of its own there. */
export function link(from: string, to: string) {
  const own = lstatSync(to, { throwIfNoEntry: false });
  if (own?.isSymbolicLink()) {
    if (existsSync(to) || readlinkSync(to) !== from) return;
    rmSync(to); // Main's is gone
  } else if (own) {
    if (!own.isDirectory() || readdirSync(to).length) return;
    if (existsSync(from)) rmdirSync(to); // an empty folder the agent made
  }
  if (existsSync(from)) symlinkSync(from, to);
}

/** Links what's in a folder one by one, because the account can have more there of its own. `ours`: what each account keeps for itself. */
export function linkEach(from: string, to: string, ours: (name: string) => boolean) {
  if (lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  const names = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => !ours(n)) : []);
  const all = new Set([...names(from), ...names(to)]);
  if (!all.size) return;
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of all) link(join(from, name), join(to, name));
}

/** Main's settings as this account last got them, in the account's folder: what differs from them is the account's own. */
const SHARED_FILE = ".crosstalk-shared.json";

/** Brings the settings file `name` of the account in `dir` up to date with Main's. `shared`: what of Main's settings isn't about its sign-in. */
export function shareSettings(name: string, main: string, dir: string, shared: (settings: Json) => Json, format = JSON_FILE) {
  const file = join(dir, name);
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  const [theirs, own, last] = [readObject(join(main, name), format), readObject(file, format), readObject(join(dir, SHARED_FILE))];
  if (!theirs || !own) return;
  // As JSON, which is what `last` is kept in: a TOML date is text there.
  const now = JSON.parse(JSON.stringify(shared(theirs))) as Json;
  const next = mergeSettings(now, own, last ?? {});
  if (!Bun.deepEquals(next, own)) writeObject(file, next, format);
  if (!Bun.deepEquals(now, last)) writeObject(join(dir, SHARED_FILE), now);
}

/** Main's settings as they are now, except those this account changed since it last got Main's (`last`). */
export function mergeSettings(main: Json, own: Json, last: Json): Json {
  const out: Json = {};
  for (const k of new Set([...Object.keys(own), ...Object.keys(main)])) {
    const [m, o, l] = [main[k], own[k], last[k]];
    const v = isObject(m) && isObject(o) ? mergeSettings(m, o, isObject(l) ? l : {}) : Bun.deepEquals(o, l) ? m : o;
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** A path without the links in it; as it is when it isn't there. */
export function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}
