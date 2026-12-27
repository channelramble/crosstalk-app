import { describe, expect, test } from "bun:test";
import { describeToolCall } from "../src/mcp/describe";
import { requestNote, said } from "../src/requestNote";

const LEAD = "Codex needs your OK";
const HERE = "/home/someone/garden";
const command = (title: string, detail = title) => requestNote(LEAD, { kind: "command", title, detail }, HERE);

describe("a request in a notification", () => {
  test("a short command can be answered there, and reads as it was written", () => {
    expect(command("npm test")).toEqual({ body: `${LEAD}: npm test`, whole: true });
    expect(command("npm test", `in ${HERE}\nnpm test`)).toEqual({ body: `${LEAD}: npm test`, whole: true });
    // On one line the second command would read as part of the comment.
    const two = describeToolCall("Bash", { command: "ls # look around\nrm -rf old", description: "Tidy up" });
    expect(requestNote(LEAD, two, HERE)).toEqual({ body: `${LEAD}: ls # look around\nrm -rf old`, whole: true });
  });

  test("what its card says besides goes along, or it's answered in the chat", () => {
    expect(command("npm install", `Network access to registry.example\nin ${HERE}\nnpm install`)).toEqual({ body: `${LEAD}: npm install\nNetwork access to registry.example`, whole: true });
    expect(command("npm install", "in /etc\nnpm install").body).toBe(`${LEAD}: npm install\nin /etc`);
    const why = "Installs what the tests need. ".repeat(6).trim();
    expect(command("npm install", `${why}\nnpm install`)).toEqual({ body: `${LEAD}: npm install`, whole: false });
  });

  test("a long, cut or many-lined command is read in its chat", () => {
    const long = `echo ${"a".repeat(200)} && rm -rf /`;
    const cut = describeToolCall("Bash", { command: long });
    expect(cut.title.endsWith("…")).toBe(true);
    expect(requestNote(LEAD, cut, HERE)).toEqual({ body: said(LEAD, cut.title), whole: false });
    expect(command("a\nb\nc\nd").whole).toBe(false);
    expect(command("a\nb\nc").whole).toBe(true);
    const all = command(`echo ${"a".repeat(900)}`);
    expect(all.whole).toBe(false);
    expect(all.body.length).toBe(400);
    expect(all.body.endsWith("a…")).toBe(true);
    // Exactly as much as fits.
    const room = 150 - `${LEAD}: `.length;
    expect(command("x".repeat(room)).whole).toBe(true);
    expect(command("x".repeat(room + 1)).whole).toBe(false);
  });

  test("a change to a file, and what a tool is given, are seen in the chat", () => {
    const edit = describeToolCall("Edit", { file_path: `${HERE}/beds.ts`, old_string: "const rows = 4;\nconst water = true;", new_string: "const rows = 5;\nconst water = false;" });
    expect(requestNote(LEAD, edit, HERE)).toEqual({ body: `${LEAD}: Edit ${HERE}/beds.ts`, whole: false });
    expect(requestNote(LEAD, describeToolCall("mcp__shed__remove", { tool: "rake", all: true, force: true }), HERE)).toEqual({ body: `${LEAD}: Use mcp__shed__remove`, whole: false });
    expect(requestNote(LEAD, { kind: "permission", title: "Grant extra permissions", detail: JSON.stringify({ network: { enabled: true }, fileSystem: { write: ["/"] } }, null, 2) }).whole).toBe(false);
    expect(requestNote(LEAD, { kind: "tool", title: "Fetch https://example.com", detail: "" })).toEqual({ body: `${LEAD}: Fetch https://example.com`, whole: true });
  });

  test("characters that hide or turn words around can't be answered at a glance", () => {
    for (const c of ["\u202e", "\u200b", "\u0007", "\u2028"]) expect(command(`rm ${c}notes.txt`).whole).toBe(false);
    expect(command("printf 'a\tb'").whole).toBe(true);
    expect(command("").whole).toBe(false);
    expect(command("").body).toBe(`${LEAD}.`);
  });
});
