import type { ChatList, Group, Item } from "@crosstalk/shared/native";
import { canNavigate } from "../navigation";
import { setZoom, zoomStep, ZOOM_STEPS } from "../zoom";
import type { Actions } from "./list";
import { drawAllMessages } from "../drawInParts";

export interface ChatCommand {
  id: string;
  label: string;
  key?: string;
  run(): void;
}

// Commands refer to the mounted screen and its current callbacks. Never take
// an action, an approval id or a shortcut from rendered Markdown or link text.
export function commandGroups(list: ChatList | undefined, header: Item[], create: Item[], scope: string,
  actions: Actions, chat: ChatCommand[], open: (act: string) => void, titleAct?: string): Group[] {
  function command(id: string, label: string, key: string | undefined, run: () => void, off = false): Item {
    const act = scope + id;
    if (!off) actions.set(act, run);
    return { act, label, key, off };
  }
  const rooms = list?.sections.flatMap(s => s.rows) ?? [];
  const selected = rooms.findIndex(r => r.selected);
  const row = rooms[selected];
  const nav: Item[] = list ? [{ act: "focus.search", label: "Search chats", key: "mod+k" }] : [];
  const next = [...rooms.slice(selected + 1), ...rooms.slice(0, selected + 1)];
  // Each has an id of its own: with two chats all three go to the same one, and an app tells its menu's items apart by it.
  function jump(id: string, target: typeof row | undefined, label: string, key: string) {
    if (target && target !== row) nav.push(command(id, label, key, () => open(target.act)));
  }
  jump("previous", rooms[selected <= 0 ? rooms.length - 1 : selected - 1], "Previous chat", "mod+shift+[");
  jump("next", next[0], "Next chat", "mod+shift+]");
  jump("next.waiting", next.find(r => r !== row && r.state === "waiting"), "Next chat that needs you", "mod+shift+u");
  const items: Item[] = [];
  if (row) {
    if (titleAct) items.push({ act: titleAct, label: "Rename chat", key: "mod+shift+r" });
    const pin = row.menu.find(i => i.act.startsWith("pin."));
    if (pin) items.push({ ...pin, key: "mod+shift+p" });
  }
  for (const c of chat) items.push(command(c.id, c.label, c.key, c.run));
  const view = [...(list?.foot ?? [])];
  for (const d of [1,-1]) {
    const step = ZOOM_STEPS[ZOOM_STEPS.indexOf(zoomStep()) + d];
    view.push(command("zoom." + d, d === 1 ? "Larger text" : "Smaller text", d === 1 ? "mod+=" : "mod+-",
      () => setZoom(step), step === undefined));
  }
  view.push(command("reload", "Reload", "mod+r", () => { if (canNavigate()) location.reload(); }));
  const starts = list?.new.map(i => ({ ...i, label: i.act.startsWith("new.") ? "New chat with " + i.label : i.label })) ?? [];
  return [
    {id: "file", label: "File", items: [...create, ...starts]},
    {id: "navigate", label: "Go", items: nav},
    {id: "chat", label: "Chat", items: [...items, ...header]},
    {id: "view", label: "View", items: view},
  ].filter(g => g.items.length);
}

// Find in the loaded conversation without uploading the query or changing
// the sidebar filter. Repeating Find advances to the next occurrence.
export function findInChat(term: string) {
  const root = document.querySelector(".main .messages");
  const selection = window.getSelection();
  if (!root || !selection || !term.trim()) return false;
  // A chat that has just opened may still have its older messages to draw.
  drawAllMessages();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const ranges: Range[] = [];
  const needle = term.toLowerCase();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement?.getClientRects().length) continue;
    const text = node.textContent?.toLowerCase() ?? "";
    for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) {
      if (i + needle.length > (node.textContent?.length ?? 0)) break;
      const range = document.createRange();
      range.setStart(node,i);
      range.setEnd(node,i+needle.length);
      if (range.getClientRects().length) ranges.push(range);
    }
  }
  if (!ranges.length) return false;
  const old = ranges.findIndex(r => r.startContainer === selection.anchorNode && r.startOffset === selection.anchorOffset);
  const hit = ranges[(old+1) % ranges.length];
  selection.removeAllRanges();
  selection.addRange(hit);
  hit.startContainer.parentElement?.scrollIntoView({block:"center"});
  return true;
}
