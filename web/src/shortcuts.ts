// Keyboard shortcuts, for a computer (or a tablet with a keyboard): jump to a chat, start one. The chat list answers
// them (ChatSidebar.tsx), wherever it is: docked, hidden, or in its drawer.
//
//   ⌘K / Ctrl+K   Search chats: type, ↓ and ↑ move through the chats, Enter opens one, Esc gives up
//   ⌥N / Alt+N    New chat
//
// Each is said where it acts: in the search field and in the New chat button's tooltip.

import { useEffect } from "react";
import { useSidebar } from "./sidebar";

const apple = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);

export type Shortcut = "search" | "create";

/** How each shortcut is written on this device. */
export const SHORTCUT = { search: apple ? "⌘K" : "Ctrl K", create: apple ? "⌥N" : "Alt N" };
/** The same, as a screen reader's `aria-keyshortcuts` wants it. */
export const SHORTCUT_KEYS = { search: apple ? "Meta+K" : "Control+K", create: "Alt+N" };

/** Which shortcut a key press is, if any. Ctrl+K and ⌘K both search on every device (a Mac keyboard on a PC, say). */
export function shortcutOf(e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): Shortcut | null {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") return "search";
  // By the key's place: with Option held, a Mac types "˜" for N.
  if (e.altKey && !mod && !e.shiftKey && (e.code === "KeyN" || e.key.toLowerCase() === "n")) return "create";
  return null;
}

/**
 * Listens for the shortcuts while the app is up. `docked`: the chats are beside the screen; otherwise they're brought
 * out first: their drawer on a phone-wide screen (`mobile`), the hidden list shown again on a wide one. Not while a
 * sheet or dialog is open (it has the keyboard).
 */
export function useShortcuts({ docked, mobile }: { docked: boolean; mobile: boolean }) {
  useEffect(() => {
    const go = (what: Shortcut) => {
      if (document.querySelector('[role="dialog"]')) return false;
      const side = useSidebar.getState();
      if (!docked) {
        if (mobile) side.setDrawer(true);
        else side.setCollapsed(false);
      }
      side.ask(what);
      return true;
    };
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const what = shortcutOf(e);
      if (what && go(what)) e.preventDefault();
    };
    window.addEventListener("keydown", key);
    run = go;
    return () => {
      window.removeEventListener("keydown", key);
      if (run === go) run = undefined;
    };
  }, [docked, mobile]);
}

let run: ((what: Shortcut) => boolean) | undefined;
/** The same without its keys: an app around the page has them in a menu of its own. Whether it could. */
export const runShortcut = (what: Shortcut): boolean => run?.(what) ?? false;
