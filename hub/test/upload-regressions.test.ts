import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Room } from "@crosstalk/shared";
import { attachmentText, getUpload, moveUploadLinks, saveUpload, shareImages } from "../src/uploads";

function project(root: string, id: string): Room {
  const cwd = join(root, id);
  mkdirSync(cwd);
  return { id, cwd } as Room;
}

const request = () => new Request("http://localhost/", { method: "POST", body: "contents" });
/** One pixel. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfsoAAAAASUVORK5CYII=", "base64");

test("duplicating a chat keeps the attachment and its local path when the name contains quotes", async () => {
  const root = mkdtempSync(join(tmpdir(), "ct-copy-name-"));
  try {
    const from = project(root, "first");
    const to = project(root, "copy");
    for (const name of ['a "short" note.txt', "today's notes.pdf"]) {
      const original = await saveUpload(from, request(), name);
      const text = attachmentText(from, [original.filename]);
      const moved = moveUploadLinks(from, to, text);
      expect(moved).toContain(`/api/rooms/${to.id}/uploads/`);
      expect(moved).toBe(attachmentText(to, [original.filename]));
      expect(readFileSync(getUpload(to, original.filename).path, "utf8")).toBe("contents");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("shortening a long upload name never cuts an emoji in half or loses the extension", async () => {
  const root = mkdtempSync(join(tmpdir(), "ct-name-limit-"));
  try {
    const room = project(root, "files");
    const stem = "a".repeat(193);
    const saved = await saveUpload(room, request(), stem + "📄.txt");
    expect(saved.name).toBe(stem + ".txt");
    expect(getUpload(room, decodeURIComponent(saved.url.split("/").pop()!))).toEqual(saved);
    expect(readFileSync(saved.path, "utf8")).toBe("contents");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a picture whose name has a parenthesis that stays open is shown, and never takes another link in", () => {
  const root = mkdtempSync(join(tmpdir(), "ct-image-open-"));
  try {
    const room = project(root, "images");
    const names = ["half (done.png", "plain.png"];
    for (const name of names) writeFileSync(join(room.cwd, name), PNG);
    const text = (half: string, plain: string) => [
      `![a](${half}) and [b](${half} "Title")`,
      `See [1](the list (short) and ![a](${plain}) (new)`,
      `See [1](the list (short and ![a](${plain})`,
    ].join("\n\n");
    const out = shareImages(room, text(...(names as [string, string])));
    const copies = readdirSync(join(room.cwd, ".crosstalk", "uploads"));
    const urls = names.map((name) => getUpload(room, copies.find((c) => c.endsWith(name))!).url);
    expect(out).toBe(text(...(urls as [string, string])));
    // Wrapped in a link, once.
    expect(shareImages(room, `[![a](${names[0]})](${names[0]})`)).toMatch(/^!\[a\]\(\/api\/rooms\/images\/uploads\/[^()]+\)$/);
    // An escaped bracket starts no link.
    expect(shareImages(room, "\\[a](plain.png)")).toBe("\\[a](plain.png)");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a reply made of brackets, parentheses, quotes or spaces is read at once, however long it is", () => {
  const room = { id: "odd", cwd: "/nowhere" } as Room;
  const pieces = ["[", "![", "[![", "[a](", "![a](", "[a](<", "[a](b \"", "[a](b (", "(", "(a) ", "(a", " ", "\n", "b ", "\\", "\\[", "\"", "](", "[![a](b)](", "`", "~~~"];
  for (const start of ["", "[a](", "[![a](b ("]) {
    for (const piece of pieces) {
      // What would take minutes on the long text takes too long on the short one already.
      for (const size of [2_000, 100_000]) {
        const text = `${start}${piece.repeat(size / piece.length)}](`;
        const from = performance.now();
        shareImages(room, text);
        const took = performance.now() - from;
        if (took > 500) throw new Error(`${size} characters of ${JSON.stringify([start, piece])} took ${Math.round(took)} ms`);
      }
    }
  }
}, 30_000);

test("a repeated image link with a numbered filename is shared once, including when wrapped in a link", () => {
  const root = mkdtempSync(join(tmpdir(), "ct-image-name-"));
  try {
    const room = project(root, "images");
    const name = "picture (2).png";
    writeFileSync(join(room.cwd, name), PNG);
    const result = shareImages(room, `![a](${name} "Title") [![b](${name})](${name})`);
    expect(result).toContain("/api/rooms/images/uploads/");
    const copies = readdirSync(join(room.cwd, ".crosstalk", "uploads"));
    expect(copies).toHaveLength(1);
    const { url } = getUpload(room, copies[0]);
    expect(result).toBe(`![a](${url} "Title") ![b](${url})`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
