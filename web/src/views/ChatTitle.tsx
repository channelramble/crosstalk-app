import { native } from "../nativeHost";
// A chat's name in its bar, which is also where it's changed: a tap (or a click) turns it into a box with the name
// selected, Enter or leaving the box saves it, Escape puts it back. The same rename as Chat settings → This chat → Name
// (chatName.ts says what counts as a change), without opening anything.

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Room } from "@crosstalk/shared";
import { api } from "../api";
import { nameEdit } from "../chatName";
import { useStore } from "../store";

export function ChatTitle({ room, badge }: { room: Room; badge?: ReactNode }) {
  const toast = useStore((s) => s.toast);
  // The name the box opened with: null while it isn't open.
  const [atOpen, setAtOpen] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  // The name just sent, shown until the machine says the chat has it (or that it couldn't).
  const [sent, setSent] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const editing = atOpen !== null;
  useEffect(() => {
    if (!editing) return;
    box.current?.focus();
    box.current?.select();
  }, [editing]);
  // The chat has the new name (or another device gave it one): nothing of ours to show any more.
  useEffect(() => setSent(null), [room.name]);
  const close = (save: boolean, refocus = false, start = atOpen, value = typed) => {
    if (start === null) return;
    // Against the name it's about to have: renamed back before the machine has said so, the old name is a change again.
    const said = nameEdit(value, start, sent ?? room.name);
    setAtOpen(null);
    // Back on the name, for a keyboard: the box it was in is gone.
    if (refocus) requestAnimationFrame(() => button.current?.focus());
    if (!save || !said.send) return;
    const name = said.send;
    setSent(name);
    api("PATCH", `/api/rooms/${room.id}`, { name }).catch((e) => {
      setSent(null);
      toast("error", `Couldn't rename this chat: ${e instanceof Error ? e.message : String(e)}`);
    });
  };
  // The name stays in its place while the box is open over it (unseen, and out of reach): it's what gives the bar its
  // height at every text size, so nothing moves when the box opens or closes.
  return (
    <h1 className={`chat-title${editing ? " editing" : ""}`}>
      <button
        ref={button}
        type="button"
        className="chat-title-btn"
        title="Rename this chat"
        disabled={editing}
        aria-hidden={editing || undefined}
        onClick={() => {
          if (native?.draws("alerts")) {
            const start = sent ?? room.name;
            native.rename(start, value => { if (button.current?.isConnected) close(true, false, start, value); });
            return;
          }
          setTyped(sent ?? room.name);
          setAtOpen(sent ?? room.name);
        }}
      >
        <span className="ellipsis">{sent ?? room.name}</span>
      </button>
      {!editing && badge}
      {editing && (
        <input
          ref={box}
          className="chat-title-box"
          value={typed}
          maxLength={80}
          aria-label="Chat name"
          enterKeyHint="done"
          autoCapitalize="sentences"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={() => close(true)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") (e.preventDefault(), close(true, true));
            else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), close(false, true));
          }}
        />
      )}
    </h1>
  );
}
