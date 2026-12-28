// What in the hub's own folder no agent's file tools open: its keys and tokens, the database, what it hands each agent,
// the keys for other computers and the Apple Watch, the way in for Claude Duet, backups, and the sign-ins of extra accounts. (An agent that
// may run any command can still reach them.) Claude Code and OpenCode get this as rules of their own; the hub's own tools
// ask isPrivateFile.

import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { HOME } from "./config";

export const PRIVATE_FILES = ["secrets.json", "vapid.json", "apple-push.json", "watch-key.json", "config.json", "crosstalk.db*"];
export const PRIVATE_FOLDERS = ["run", "ssh", "door", "computers", "backups"];
/** Anywhere under accounts/. Not all of that folder: an extra account's own Claude Code keeps its notes there. */
export const SIGN_IN_FILES = [".credentials.json", "auth.json", ".claude.json"];

/** Where a path really is: links followed, for one that isn't there yet from the folder that is. */
export function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const up = dirname(path);
    return up === path ? path : join(realPath(up), basename(path));
  }
}

/** Whether `path` is `dir` or in it, links followed. */
export const within = (dir: string, path: string): boolean => {
  const d = realPath(dir);
  const p = realPath(path);
  return p === d || p.startsWith(d.endsWith(sep) ? d : d + sep);
};

/** Whether a real path is one of those files, or in one of those folders. */
export function isPrivateFile(path: string, home = HOME): boolean {
  const at = relative(realPath(home), realPath(path));
  if (!at || isAbsolute(at) || at === ".." || at.startsWith(`..${sep}`)) return false;
  // A Mac opens SECRETS.JSON as secrets.json.
  const parts = at.toLowerCase().split(sep);
  if (PRIVATE_FOLDERS.includes(parts[0])) return true;
  if (parts[0] === "accounts") return SIGN_IN_FILES.includes(parts.at(-1)!);
  return parts.length === 1 && PRIVATE_FILES.some((f) => (f.endsWith("*") ? parts[0].startsWith(f.slice(0, -1)) : parts[0] === f));
}

export const PRIVATE_WORDS = "This is one of Crosstalk's own private files (its keys, sign-ins and chats), which no agent's tools open. Go on without it.";
