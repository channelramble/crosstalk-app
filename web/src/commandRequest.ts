// What a request to run a command says, each part once: the command whole, why the agent wants it, and where it runs. An
// agent's own words come as a title (the command, on one line, cut when it's long) and a detail that has the command again
// between other lines: "# why" above it (Claude Code), a reason and "in <folder>" above it (Codex), or nothing else.

export interface CommandRequest {
  command: string;
  why: string;
  /** The folder it runs in, when the agent says. */
  folder: string | null;
}

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const FOLDER = /^in ((?:[/~]|[A-Za-z]:[\\/]).*)$/;

/** The parts of it. Whatever isn't understood stays in `why`: nothing of a request is ever left out. */
export function commandRequest(title: string, detail: string): CommandRequest {
  // What a title says up to where it was cut: "…" at its end, or "[… 300 characters cut …]" in its middle.
  const cut = title.search(/…$|\s*\[… /);
  const start = flat(cut < 0 ? title : title.slice(0, cut));
  const lines = detail.split("\n");
  let from = -1, to = lines.length;
  if (start) {
    // A few lines at most stand above the command.
    for (let i = 0; i < Math.min(lines.length, 12) && from < 0; i++) {
      if (!lines[i].trim()) continue;
      if (cut >= 0) {
        if (flat(lines.slice(i).join("\n")).startsWith(start)) from = i;
        continue;
      }
      let said = "";
      for (let j = i; j < lines.length && said.length <= start.length; j++) {
        said = flat(`${said} ${lines[j]}`);
        if (said === start) { from = i; to = j + 1; break; }
        if (!start.startsWith(said)) break;
      }
    }
  }
  const around = from < 0 ? lines : [...lines.slice(0, from), ...lines.slice(to)];
  let folder: string | null = null;
  const why = around.filter((line) => {
    const at = folder === null ? FOLDER.exec(line) : null;
    if (at) folder = at[1];
    return !at;
  }).map((line) => (from > 0 ? line.replace(/^# /, "") : line));
  return { command: from < 0 ? title : lines.slice(from, to).join("\n").trimEnd(), why: why.join("\n").trim(), folder };
}

/** A path as people know it: "~" for the home folder, and of a deep one only its last part. */
export function shortPath(path: string, parts = 3): string {
  const home = path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
  const names = home.split("/").filter(Boolean);
  return names.length > parts + 1 ? `…/${names.slice(-parts).join("/")}` : home;
}
