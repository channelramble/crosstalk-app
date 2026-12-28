import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The app's store reads a few browser globals when it loads; give it just enough to import in a test.
const g = globalThis as Record<string, unknown>;
g.location ??= { hash: "", href: "http://test/", origin: "http://test" };
g.window ??= Object.assign(globalThis, { addEventListener() {}, removeEventListener() {} });
g.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
g.navigator ??= { userAgent: "test" };
g.document ??= { addEventListener() {}, removeEventListener() {}, visibilityState: "visible", querySelector: () => null };
g.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

async function render(text: string, roomId: string | null = "r1"): Promise<string> {
  const { Markdown, RoomFilesContext } = await import("./ui");
  return renderToStaticMarkup(createElement(RoomFilesContext.Provider, { value: roomId }, createElement(Markdown, { text, handles: [] })));
}

test("file:// and path links render as project downloads through the real Markdown renderer", async () => {
  const html = await render("[kit](file:///Users/me/p/app.zip) and [notes](dist/notes%23draft.txt) and [q](dist/a%3Fb.txt)");
  expect((html.match(/project-file-link/g) ?? []).length).toBe(3);
  expect(html).toContain('title="Download /Users/me/p/app.zip"');
  expect(html).toContain('title="Download dist/notes#draft.txt"');
  expect(html).toContain('title="Download dist/a?b.txt"');
});

test("unsafe schemes are still stripped, web links stay links, and file:// outside a room isn't a dead link", async () => {
  const html = await render("[bad](javascript:alert(1)) [web](https://example.com/x.zip)");
  expect(html).not.toContain("javascript:");
  expect(html).toContain('href="https://example.com/x.zip"');
  const outside = await render("[kit](file:///Users/me/p/app.zip)", null);
  expect(outside).not.toContain("<a");
  expect(outside).toContain("kit");
});


test("a malformed escape in an attachment link cannot crash the conversation", async () => {
  const html = await render("[broken](/api/rooms/r1/uploads/12345678-1234-1234-1234-123456789abc_bad%ZZ.txt)");
  expect(html).toContain("attachment-download");
  expect(html).toContain("broken");
});

test("a file among the words of a sentence stays a word, and one on a line of its own is a row", async () => {
  const words = await render("Read the [plan](notes/plan.pdf) first.");
  expect(words).toContain("file-word");
  expect(words).not.toContain("<button");
  expect(words).not.toContain("file-row");
  const alone = await render("[plan](notes/plan.pdf)");
  expect(alone).toContain("file-row");
  expect(alone).not.toContain("file-word");
  // In a list: a line that is a file and nothing else has no dot, one with words keeps it.
  const list = await render("- [plan](notes/plan.pdf)\n- see [plan](notes/plan.pdf)");
  expect(list).toContain('<li class="only-file"><span class="chat-attachment"><span class="file-row">');
  expect(list).toContain("<li><span>see </span>");
});

test("a table's cell with more than a few words is marked, so it keeps some width on a phone", async () => {
  const html = await render("| Bed | Plan |\n| :-- | --: |\n| North | Parsley **and** chives in partial shade |");
  expect(html).toContain('<td style="text-align:left">North</td>');
  expect(html).toContain('<td class="long" style="text-align:right">');
});
