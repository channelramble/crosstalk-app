// The tools of the agents Crosstalk runs itself, on this machine and in the chat's folder: commands, files, a search, a
// fetch. Crosstalk's own agent (builtin.ts) calls them for a model on an AI service, Claude Duet (duet/driver.ts) from
// Claude's side through its connector. What asks the person first is the same for both (asks).

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { PermissionMode } from "@crosstalk/shared";
import { HOME } from "../config";
import { commandCovered } from "../mcp/always";
import { PRIVATE_WORDS, isPrivateFile, within } from "../privateFiles";
import { endGroup } from "../util/process";
import { editText } from "./editMatch";

/** What a tool's output may put in front of the model at once: the start and the end, the middle cut. */
export const MODEL_OUTPUT_CHARS = 30_000;
/** What a command's output may show on the phone (the activity card), from the end. */
export const CARD_OUTPUT_CHARS = 20_000;
/** How long a command may run unless it asks for longer, and the most it may ask for. */
export const COMMAND_SECONDS = 120;
export const COMMAND_MAX_SECONDS = 1800;
/** How often a running command says it's alive, whatever it prints: the engine ends a turn silent for 15 minutes. */
export const COMMAND_HEARTBEAT_MS = 60_000;
/**
 * How long a command's output is still read after its shell has ended. Something it left running in the background can
 * hold the output open for hours, and the reply doesn't wait for that.
 */
export const OUTPUT_DRAIN_MS = 2000;
/** Lines of a file one read gives, and characters of each line. */
export const READ_LINES = 2000;
export const READ_LINE_CHARS = 2000;
/** Names one list gives, and lines one search gives. */
export const LIST_MAX = 500;
export const SEARCH_MAX = 200;
/** What a fetched page may put in front of the model, and how many redirects it follows to get there. */
export const FETCH_CHARS = 40_000;
export const FETCH_REDIRECTS = 10;
/** The most of the project's AGENTS.md / CLAUDE.md files that goes into the instructions (Codex's own cap is 32 KiB). */
export const PROJECT_NOTES_CHARS = 32_000;
/** BrowserOS neo in what's always allowed: all its tools, as OpenCode's grant names them. */
export const BROWSER_TOOLS = "browseros_*";

/**
 * What "Always allow" allowed in a chat, kept in the member's session (`builtinAllowed`), where the chat's settings list it
 * and take it back: file changes, tools (BROWSER_TOOLS), commands by the rules of mcp/always.ts (`git status:*`, or one
 * exact command), and the web hosts fetch_url may reach.
 */
export interface BuiltinAllowed {
  files?: boolean;
  tools?: string[];
  commands?: string[];
  hosts?: string[];
}

/** What a tool needs before it runs, given the chat's permission setting. */
export type Need = "read" | "fetch" | "file" | "command" | "browser";

/** Text cut to `max` characters: the start and the end, with a note where the middle went. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max / 3);
  const tail = max - head;
  return `${text.slice(0, head)}\n\n[… ${text.length - max} characters cut …]\n\n${text.slice(-tail)}`;
}

/** The host an address fetches from ("" for what isn't an address): the same reading of it fetchUrl uses, so a check can't be fooled. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * Whether an action asks the person first, under the chat's permission setting and what was always allowed. `what` is the
 * command, or the address of a fetch: reading a file asks nothing, so a fetch is how it would leave the machine.
 */
export function asks(mode: PermissionMode, need: Need, allowed: BuiltinAllowed, what = ""): boolean {
  if (mode === "full" || need === "read") return false;
  if (need === "file") return mode === "ask" && !allowed.files;
  if (need === "browser") return !allowed.tools?.includes(BROWSER_TOOLS);
  if (need === "fetch") return !allowed.hosts?.includes(hostOf(what));
  return !commandCovered(what, allowed.commands ?? []);
}

/** One of the project's instruction files, as it goes into the agent's instructions. */
export interface ProjectNote {
  path: string;
  text: string;
}

/**
 * The project's own instructions for agents, read the way Codex reads them: an AGENTS.md (else a CLAUDE.md) in each folder
 * from the project's root (the folder with .git) down to the working folder — only the working folder's own when it
 * isn't in a git project. At most PROJECT_NOTES_CHARS in all, the working folder's file kept whole first.
 */
export function projectNotes(cwd: string, max = PROJECT_NOTES_CHARS): ProjectNote[] {
  const dirs: string[] = [];
  for (let dir = resolve(cwd); ; ) {
    dirs.push(dir);
    if (existsSync(join(dir, ".git"))) break;
    const up = dirname(dir);
    if (up === dir || dirs.length >= 16) {
      dirs.splice(1);
      break;
    }
    dir = up;
  }
  // Nearest first while cutting, so the working folder's own file keeps its room; then the root's first, as they read.
  let left = max;
  const kept: ProjectNote[] = [];
  for (const dir of dirs) {
    for (const name of ["AGENTS.md", "CLAUDE.md"]) {
      const path = join(dir, name);
      let text = "";
      try {
        if (statSync(path).isFile()) text = readFileSync(path, "utf8").trim();
      } catch {
        // Not there, or not readable: the next name.
      }
      if (!text) continue;
      // One that doesn't fit at all is still named, so the agent knows to read it.
      const shown = left < 400 ? `[Not included here, for length: read it with read_file ${path}]` : text.length > left ? `${text.slice(0, left)}\n[… cut here: read the rest with read_file ${path}]` : text;
      kept.push({ path, text: shown });
      left -= Math.min(shown.length, left);
      break;
    }
  }
  return kept.reverse();
}

/** Plain text out of an HTML page: no scripts or styles, tags gone, entities read, blank runs closed up. */
export function pageText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

/** A plan as its card shows it (✓ done, ▸ in progress, · still to do), and what the model is told; null when it has no steps. */
export function planCard(raw: unknown): { detail: string; said: string } | null {
  const steps = (Array.isArray(raw) ? raw : [])
    .map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {}))
    .filter((x) => typeof x.step === "string" && x.step.trim())
    .slice(0, 50);
  if (!steps.length) return null;
  const mark = (x: Record<string, unknown>) => (x.status === "done" || x.status === "completed" ? "✓" : x.status === "in_progress" ? "▸" : "·");
  return {
    detail: steps.map((x) => `${mark(x)} ${String(x.step).trim()}`).join("\n"),
    said: `Plan updated: ${steps.filter((x) => mark(x) === "✓").length} of ${steps.length} done.`,
  };
}

/** What a tool's run gave: its text for the model, and whether it failed. */
export interface ToolOutput {
  text: string;
  failed: boolean;
}

export interface OwnToolsOptions {
  /** The chat's folder. */
  cwd: string;
  env: Record<string, string>;
  /** The agent, for what it runs to know (CROSSTALK_AGENT). */
  agent: string;
  /** Whether an address asks the person first: a redirect to another site isn't followed unasked. */
  asksFetch(url: string): boolean;
  fetch?: typeof fetch;
  /** How often a running command says it's alive (tests shorten it). */
  heartbeatMs?: number;
  /** A file was changed; a command was run. */
  changed?(path: string): void;
  ran?(): void;
  /** The hub is ending, so what stops now wasn't the person's doing. */
  closing?(): boolean;
}

const FILE_TOOLS = ["read_file", "write_file", "edit_file", "list_files", "search_files"];

export class OwnTools {
  /** The command that's running, newest first asked for. */
  private child: ReturnType<typeof Bun.spawn> | null = null;

  constructor(private readonly o: OwnToolsOptions) {}

  /** Only a command it runs is a process of its own. */
  pids(): number[] {
    return this.child?.pid ? [this.child.pid] : [];
  }

  stop() {
    try {
      this.child?.kill("SIGTERM");
    } catch {
      // Already gone.
    }
  }

  /** Where a path given to a tool is: from the chat's folder, with ~ for the home folder. */
  at(p: unknown): string {
    const raw = String(p ?? "").trim() || ".";
    const expanded = raw === "~" ? homedir() : raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
    return isAbsolute(expanded) ? expanded : resolve(this.o.cwd, expanded);
  }

  /** Why a call isn't run whatever anyone allowed: the hub's own private files (privateFiles.ts). Null when it may be. */
  refuses(name: string, a: Record<string, unknown>): string | null {
    return FILE_TOOLS.includes(name) && isPrivateFile(this.at(a.path)) ? PRIVATE_WORDS : null;
  }

  async run(name: string, a: Record<string, unknown>, signal: AbortSignal, progress: (chunk: string) => void, alive: () => void): Promise<ToolOutput> {
    const refused = this.refuses(name, a);
    if (refused) return { text: refused, failed: true };
    switch (name) {
      case "run_command":
        return this.command(String(a.command ?? ""), Math.min(Math.max(Number(a.timeout_seconds) || COMMAND_SECONDS, 1), COMMAND_MAX_SECONDS), signal, progress, alive);
      case "read_file": {
        const path = this.at(a.path);
        if (!existsSync(path)) return { text: `No such file: ${path}`, failed: true };
        if (statSync(path).isDirectory()) return { text: `${path} is a folder: use list_files.`, failed: true };
        const buf = readFileSync(path);
        if (buf.subarray(0, 8000).includes(0)) return { text: `${path} is a binary file (${buf.length} bytes).`, failed: false };
        // With LF line endings, the view edit_file matches against: a file's own endings are its business.
        const lines = buf.toString("utf8").replaceAll("\r\n", "\n").split("\n");
        const from = Math.max(Number(a.offset) || 1, 1);
        const count = Math.min(Math.max(Number(a.limit) || READ_LINES, 1), READ_LINES);
        const shown = lines.slice(from - 1, from - 1 + count).map((l, i) => `${from + i}\t${l.length > READ_LINE_CHARS ? `${l.slice(0, READ_LINE_CHARS)}…` : l}`);
        const more = from - 1 + count < lines.length ? `\n[${lines.length} lines in all: read on with offset ${from + count}]` : "";
        return { text: (shown.join("\n") || "(empty file)") + more, failed: false };
      }
      case "write_file": {
        const path = this.at(a.path);
        mkdirSync(dirname(path), { recursive: true });
        const content = String(a.content ?? "");
        const existed = existsSync(path);
        writeFileSync(path, content);
        this.o.changed?.(path);
        return { text: `${existed ? "Replaced" : "Created"} ${path} (${content.split("\n").length} lines).`, failed: false };
      }
      case "edit_file": {
        const path = this.at(a.path);
        if (!existsSync(path)) return { text: `No such file: ${path}. Use write_file to create it.`, failed: true };
        if (statSync(path).isDirectory()) return { text: `${path} is a folder, not a file.`, failed: true };
        const old = String(a.old_string ?? "");
        const now = String(a.new_string ?? "");
        if (!old) return { text: "old_string is empty: say which text to replace.", failed: true };
        if (old === now) return { text: "old_string and new_string are the same, so there is nothing to change.", failed: true };
        const bytes = readFileSync(path);
        const text = bytes.toString("utf8");
        // Written back, whatever isn't UTF-8 would be damaged all through the file, far from the edit.
        if (!Buffer.from(text).equals(bytes)) return { text: `${path} isn't UTF-8 text, so edit_file would damage it. Change it with run_command instead.`, failed: true };
        const edit = editText(text, old, now, a.replace_all === true);
        if (edit.result === "missing") return { text: `old_string isn't in ${path}. Read the file again and copy the exact text, spaces included.${edit.hint ? `\n\n${edit.hint}` : ""}`, failed: true };
        if (edit.result === "several") return { text: `old_string appears ${edit.places} times in ${path}. Include more of the surrounding text to make it unique, or set replace_all.`, failed: true };
        if (edit.result === "unchanged") return { text: `That edit leaves ${path} as it was. Line endings follow the file: to change them, write \\r in old_string or new_string.`, failed: true };
        writeFileSync(path, edit.text);
        this.o.changed?.(path);
        return { text: `Edited ${path} (${edit.places === 1 ? "1 place" : `${edit.places} places`}).`, failed: false };
      }
      case "list_files":
        return this.listFiles(this.at(a.path), typeof a.pattern === "string" ? a.pattern : "", signal);
      case "search_files":
        return this.search(String(a.pattern ?? ""), this.at(a.path), typeof a.glob === "string" ? a.glob : "", a.ignore_case === true, signal);
      case "fetch_url":
        return this.fetchUrl(String(a.url ?? ""), signal);
    }
    return { text: `There is no tool called ${name}.`, failed: true };
  }

  /**
   * A command, in the chat's folder, with its output shown live on the phone and stopped at its time limit or on Stop. It
   * says it's alive all the while, whatever it prints: a quiet build, or a test run that printed a lot early on, isn't a
   * frozen agent. Only while its shell runs, though, which its time limit bounds: the engine's watchdog still catches
   * anything else that hangs.
   */
  private async command(command: string, seconds: number, signal: AbortSignal, progress: (chunk: string) => void, alive: () => void): Promise<ToolOutput> {
    if (!command.trim()) return { text: "The command is empty.", failed: true };
    const shell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh";
    // In a process group of its own: stopping only the shell would leave the rest of a list or a pipeline running.
    const child = Bun.spawn([shell, "-lc", command], { cwd: this.o.cwd, env: { ...this.o.env, CROSSTALK_AGENT: this.o.agent }, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
    this.child = child;
    this.o.ran?.();
    let out = "";
    let timedOut = false;
    let done = false;
    // Not only while the shell lives: what ignored the first signal may well have outlived it.
    const kill = () => endGroup(child.pid);
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, seconds * 1000);
    signal.addEventListener("abort", kill, { once: true });
    const heartbeat = setInterval(alive, this.o.heartbeatMs ?? COMMAND_HEARTBEAT_MS);
    const pump = async (stream: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) {
        // Read to its end even when nobody wants it: a closed pipe would end a server the command left running.
        if (done) continue;
        const t = decoder.decode(chunk, { stream: true });
        out = (out + t).slice(-2_000_000);
        progress(t);
      }
    };
    const drained = Promise.all([pump(child.stdout as ReadableStream<Uint8Array>), pump(child.stderr as ReadableStream<Uint8Array>)]).then(
      () => true,
      () => true,
    );
    const code = await child.exited;
    clearInterval(heartbeat);
    clearTimeout(timer);
    signal.removeEventListener("abort", kill);
    if (this.child === child) this.child = null;
    let drain: ReturnType<typeof setTimeout> | undefined;
    const whole = await Promise.race([drained, new Promise<boolean>((resolve) => (drain = setTimeout(resolve, signal.aborted ? 0 : OUTPUT_DRAIN_MS, false)))]);
    clearTimeout(drain);
    done = true;
    const held = whole || signal.aborted || timedOut ? "" : "\n[Something it left running in the background still holds its output open, so the rest of that output isn't read. Send the output of what runs in the background to a log file.]";
    const end = timedOut ? `\n[Stopped after ${seconds} seconds.]` : signal.aborted ? (this.o.closing?.() ? "\n[Stopped because Crosstalk restarted.]" : "\n[Stopped by the user.]") : `\n[exit code ${code}]`;
    return { text: `${clip(out, MODEL_OUTPUT_CHARS - 400).trimEnd()}${end}${held}`, failed: timedOut || code !== 0 };
  }

  /** Files under a folder: ripgrep's list where it's installed, else a walk that skips .git and node_modules. */
  private async listFiles(dir: string, pattern: string, signal: AbortSignal): Promise<ToolOutput> {
    if (!existsSync(dir)) return { text: `No such folder: ${dir}`, failed: true };
    const rg = Bun.which("rg", { PATH: this.o.env.PATH ?? process.env.PATH });
    let names: string[];
    if (rg) {
      const r = await run([rg, "--files", ...(pattern ? ["-g", pattern] : []), dir], signal);
      names = r.split("\n").filter(Boolean);
    } else {
      names = [];
      const walk = (d: string) => {
        if (names.length > LIST_MAX * 4) return;
        for (const e of readdirSync(d, { withFileTypes: true })) {
          if (e.name === ".git" || e.name === "node_modules") continue;
          const p = join(d, e.name);
          if (e.isDirectory()) walk(p);
          else names.push(p);
        }
      };
      walk(dir);
      if (pattern) {
        const re = globRegex(pattern);
        names = names.filter((n) => re.test(relative(dir, n)));
      }
    }
    names = this.withoutPrivate(names, dir, (n) => n);
    const shown = names.slice(0, LIST_MAX).map((n) => relative(this.o.cwd, n) || n);
    return { text: (shown.join("\n") || "No files.") + (names.length > LIST_MAX ? `\n[${names.length} in all: narrow it with a pattern]` : ""), failed: false };
  }

  /** Lines matching a regular expression: ripgrep where it's installed, else grep. */
  private async search(pattern: string, path: string, glob: string, ignoreCase: boolean, signal: AbortSignal): Promise<ToolOutput> {
    if (!pattern) return { text: "The pattern is empty.", failed: true };
    const rg = Bun.which("rg", { PATH: this.o.env.PATH ?? process.env.PATH });
    // Each line's file ends at a zero byte, so what it's from is known for sure.
    const argv = rg
      ? [rg, "-n", "-0", "--no-heading", "--max-columns", "300", ...(ignoreCase ? ["-i"] : []), ...(glob ? ["-g", glob] : []), "-e", pattern, path]
      : ["grep", "-rnE", "--null", ...(ignoreCase ? ["-i"] : []), ...(glob ? [`--include=${glob}`] : []), "--exclude-dir=.git", "--exclude-dir=node_modules", "-e", pattern, path];
    const found = this.withoutPrivate((await run(argv, signal)).split("\n").filter(Boolean), path, (l) => l.split("\0", 1)[0]);
    const lines = found.map((l) => l.replace("\0", ":"));
    const shown = lines.slice(0, SEARCH_MAX).map((l) => (l.startsWith(this.o.cwd) ? l.slice(this.o.cwd.length + 1) : l));
    return { text: (shown.join("\n") || "No matches.") + (lines.length > SEARCH_MAX ? `\n[${lines.length} matches in all: narrow the search]` : ""), failed: false };
  }

  /** What a search of `dir` found, without what's in the hub's private files. `file`: which file one of them is from. */
  private withoutPrivate(found: string[], dir: string, file: (found: string) => string): string[] {
    // Only a folder with the hub's own in it, or one in there, has any.
    if (!within(dir, HOME) && !within(HOME, dir)) return found;
    const known = new Map<string, boolean>();
    return found.filter((x) => {
      const f = file(x);
      if (!known.has(f)) known.set(f, isPrivateFile(f));
      return !known.get(f);
    });
  }

  private async fetchUrl(url: string, signal: AbortSignal): Promise<ToolOutput> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return { text: `${url} isn't a web address.`, failed: true };
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") return { text: "Only http and https addresses can be fetched.", failed: true };
    const stop = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    let res: Response;
    for (let hops = 0; ; hops++) {
      res = await (this.o.fetch ?? fetch)(u, { headers: { "user-agent": "Mozilla/5.0 (Crosstalk agent)", accept: "text/html,application/json,text/plain,*/*" }, signal: stop, redirect: "manual" });
      const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!to || hops >= FETCH_REDIRECTS) break;
      // Raw bytes in the header come out one character each: put back as what they were.
      const next = new URL(to.replace(/[\x80-\xff]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`), u);
      if (next.protocol !== "http:" && next.protocol !== "https:") return { text: `${u.href} redirects to ${next.href}, which isn't an http or https address, so it wasn't followed.`, failed: true };
      // What was approved, or always allowed, is one site: a redirect mustn't carry the address on to another unasked.
      if (next.hostname !== u.hostname && this.o.asksFetch(next.href)) return { text: `${u.href} redirects to ${next.href}, another site. Fetch that address to go on.`, failed: false };
      u = next;
    }
    const type = res.headers.get("content-type") ?? "";
    const body = await res.text();
    const text = /html/i.test(type) ? pageText(body) : body;
    return { text: `${res.status} ${res.statusText} · ${type || "unknown type"} · ${res.url}\n\n${clip(text, FETCH_CHARS)}`, failed: !res.ok };
  }
}

/** The card a tool call shows, and the words of its approval: what it does, in a line, and the detail under it. */
export function describe(name: string, a: Record<string, unknown>, cwd: string, browserTool?: string): { title: string; detail: string } {
  const rel = (p: unknown) => {
    const s = String(p ?? "");
    return isAbsolute(s) && s.startsWith(`${cwd}/`) ? s.slice(cwd.length + 1) : s || ".";
  };
  if (browserTool) {
    const where = typeof a.url === "string" ? ` ${a.url}` : "";
    const code = typeof a.code === "string" ? `\n\n${clip(a.code, CARD_OUTPUT_CHARS)}` : "";
    const rest = Object.fromEntries(Object.entries(a).filter(([k]) => k !== "code" && k !== "session" && k !== "agentName"));
    return { title: `BrowserOS neo: ${browserTool}${where}`, detail: `${Object.keys(rest).length ? JSON.stringify(rest, null, 2) : ""}${code}`.trim() };
  }
  switch (name) {
    case "run_command": {
      // Approve runs all of it, so a title with its middle cut has the whole command under it.
      const command = String(a.command ?? "");
      const title = clip(command, 200);
      return { title, detail: title === command ? "" : command };
    }
    case "read_file":
      return { title: `Read ${rel(a.path)}`, detail: "" };
    case "write_file":
      return { title: `Write ${rel(a.path)}`, detail: clip(String(a.content ?? ""), CARD_OUTPUT_CHARS) };
    case "edit_file":
      return { title: `Edit ${rel(a.path)}`, detail: `- ${clip(String(a.old_string ?? ""), CARD_OUTPUT_CHARS / 2).split("\n").join("\n- ")}\n+ ${clip(String(a.new_string ?? ""), CARD_OUTPUT_CHARS / 2).split("\n").join("\n+ ")}` };
    case "list_files":
      return { title: `List ${rel(a.path)}${a.pattern ? ` (${a.pattern})` : ""}`, detail: "" };
    case "search_files":
      return { title: `Search for ${String(a.pattern ?? "")}${a.path ? ` in ${rel(a.path)}` : ""}`, detail: "" };
    case "fetch_url":
      return { title: `Fetch ${String(a.url ?? "")}`, detail: "" };
    case "update_plan":
      return { title: "Plan", detail: "" };
  }
  return { title: name, detail: JSON.stringify(a) };
}

/** A glob (**, *, ?) as a regular expression over a path. */
function globRegex(glob: string): RegExp {
  const re = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "(?:.*/)?")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`(^|/)${re}$`);
}

/** A helper command's output (ripgrep, grep): what it printed, stopped with the reply. */
async function run(argv: string[], signal: AbortSignal): Promise<string> {
  const child = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const kill = () => child.kill();
  signal.addEventListener("abort", kill, { once: true });
  const timer = setTimeout(kill, 30_000);
  const text = await new Response(child.stdout).text();
  await child.exited;
  clearTimeout(timer);
  signal.removeEventListener("abort", kill);
  return text.slice(0, 2_000_000);
}
