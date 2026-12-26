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

test("a repeated image link with a numbered filename is shared once, including when wrapped in a link", () => {
  const root = mkdtempSync(join(tmpdir(), "ct-image-name-"));
  try {
    const room = project(root, "images");
    const name = "picture (2).png";
    writeFileSync(join(room.cwd, name), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfsoAAAAASUVORK5CYII=", "base64"));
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
