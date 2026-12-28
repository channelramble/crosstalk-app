import type { ChatList, Chrome, Item } from "@crosstalk/shared/native";
import type { Actions } from "./list";
import { commandGroups, type ChatCommand } from "./commands";
import { iconPath } from "./paths";
import { useStore } from "../store";

export interface Bar { scope: string; el: HTMLElement; id: string; title?: string; close?: (then: () => void) => void }
const icons: Record<string, string> = {
  "Chat settings": "sliders", Settings: "settings", "Watch the screen": "screen", "Show chats": "list",
  "New terminal": "terminal", "Team and permissions": "group", Cancel: "close", Close: "close", Save: "check",
};
/** What a chat's ⋯ offers, by the start of its command, with its picture. Not what's a tap away already (Stop, Approve). */
const chatMenu: [string, string][] = [["find", "search"], ["rename", "edit"], ["pin.", "pin"], ["duplicate", "copy"], ["switch.", "refresh"]];
const text = (el: Element | null) => el?.textContent?.trim().replace(/\s+/g, " ") || "";
const buttonLabel = (b: HTMLButtonElement) => b.getAttribute("aria-label") || b.title || text(b);

// Only observe the mounted header, never the message stream. A sheet's title and buttons stay in the page.
export function observe(bar: Bar, changed: () => void) {
  const observer = new MutationObserver(changed);
  if (bar.id !== "dialog") observer.observe(bar.el, { subtree: true, childList: true, attributes: true,
    characterData: true, attributeFilter: ["disabled", "title", "aria-label", "aria-pressed", "hidden"] });
  return { stop: () => observer.disconnect() };
}

/** `sheet`: what stands over this screen. The screen stays as it is behind it, with everything off but the way back. */
export function describeChrome(bar: Bar, list: ChatList | undefined, actions: Actions,
  options: { sheet?: Bar; byApp: boolean; menubar?: boolean; chat: ChatCommand[]; open: (act: string) => void; rename?: () => void; share?: () => void; newChat?: () => void }): Chrome {
  const { id, el } = bar;
  const title = bar.title || text(el.querySelector(".chat-title-btn")) || text(el.querySelector(".titles h1")) || "Crosstalk";
  const subtitle = text(el.querySelector(".titles .sub"));
  const row = list?.sections.flatMap(s => s.rows).find(r => r.selected);
  // Unlike a row, the toolbar is sent independently of the outline table.
  const mark = row?.mark ? { ...row.mark, ...list?.outlines?.[row.mark.name] } : undefined;
  const screen: Chrome["screen"] = { id, title, subtitle, modal: false, state: row?.state ?? "idle", mark };
  // Scope action ids to a screen so a delayed tap can't close a different sheet.
  const prefix = bar.scope + ".";
  const register = (key: string, run: () => void) => { const act = prefix + key; actions.set(act, run); return act; };
  if (options.rename && el.querySelector(".chat-title-btn")) screen.titleAct = register("rename", options.rename);
  const all = el.querySelectorAll<HTMLButtonElement>("button:not(.chat-title-btn)");
  const buttons: Item[] = [];
  let back: Item | null = null;
  let index = 0;
  for (const b of all) {
    const label = buttonLabel(b);
    if (!label || b.closest("[hidden]") || (options.byApp && b.classList.contains("sidebar-btn"))) continue;
    const act = register("button." + (++index) + "." + label, () => { if (b.isConnected && !b.disabled) b.click(); });
    const path = iconPath(b.querySelector("svg"));
    const item: Item = { act, label, off: b.disabled, icon: { name: icons[label] || "action", path: path || undefined },
      role: b.classList.contains("danger") ? "danger" : b.classList.contains("primary") ? "main" : undefined };
    if (label.startsWith("Back")) back = { ...item, icon: { name: "back" } };
    else buttons.push(item);
  }
  if (id === "room" && !back) back = { act: register("back", () => useStore.getState().openRoom(null)), label: "Chats", icon: { name: "back" } };
  const tabs = ["home", "rooms", "screen", "terminal", "bookmarks", "settings"].includes(id) ? list?.foot ?? [] : [];
  const more: Item[] = [];
  if (options.share && row) more.push({ act: register("share", options.share), label: "Share chat link", icon: { name: "share" } });
  if (list && el.querySelector(".machine-picker")) more.push(...list.machines);
  const primary = buttons.filter(b => b.role === "main");
  const rest = buttons.filter(b => b.role !== "main");
  const trailing = [...primary, ...rest].slice(0, 2);
  more.push(...buttons.filter(b => !trailing.includes(b)));
  const create: Item[] = options.newChat ? [{ act: register("new", options.newChat), label: "New chat", key: "mod+n", icon: { name: "plus" } }] : [];
  const header = [...buttons, ...more.filter(i => !buttons.includes(i))];
  const commands = commandGroups(list, header, create, prefix, actions, options.chat, options.open, screen.titleAct);
  // Without a menu bar, the ⋯ is where a chat's own commands are.
  if (id === "room" && !options.menubar) more.unshift(...(commands.find(g => g.id === "chat")?.items ?? []).flatMap(i => {
    const kind = chatMenu.find(([start]) => i.act.replace(prefix, "").startsWith(start));
    return kind ? [{ ...i, icon: i.icon ?? { name: kind[1] } }] : [];
  }));
  const chrome: Chrome = { t: "chrome", rev: 0, screen, back, leading: [], trailing, more, tabs, segments: [], commands, search: list?.search ?? null };
  const { sheet } = options;
  if (!sheet) return chrome;
  actions.clear();
  const close = sheet.scope + ".close";
  actions.set(close, () => sheet.el.querySelector<HTMLButtonElement>(":scope > .dialog-head > button:last-child")?.click());
  const off = (items: Item[]): Item[] => items.map(i => ({ ...i, off: true, items: i.items && off(i.items) }));
  return { ...chrome, screen: { ...screen, titleAct: undefined, modal: true }, back: { act: close, label: "Close", icon: { name: "close" } },
    trailing: off(trailing), more: off(more), tabs: off(tabs), commands: commands.map(g => ({ ...g, items: off(g.items) })), search: null };
}
