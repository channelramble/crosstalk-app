// "Top", in a message's row of actions (with Copy and the rest): scrolls the chat to where that message starts. A long
// reply's actions are under its last line, screens below its first one; this is the way back up to read it from the
// start. Only a message long enough to need it has it: a short one is all on screen already, and a button that does
// nothing there would only be in the way.

import { createContext, useContext, useRef, useState } from "react";
import { ArrowUpToLine } from "lucide-react";

/**
 * The chat stops following its newest message (ChatScreen and RoomView give this): a reply that's still being written
 * mustn't pull the chat back down while it goes up.
 */
export const LeaveLatestContext = createContext<(() => void) | null>(null);

/** A message taller than this share of the chat's visible height has Top. */
export const LONG_SHARE = 0.6;

export function isLong(messageHeight: number, chatHeight: number): boolean {
  return chatHeight > 0 && messageHeight > chatHeight * LONG_SHARE;
}

/**
 * For a message's wrapper (`.your-msg`): `box` is its ref, `look` measures it, `long` says whether it gets Top, and
 * `jump` goes to its first line. It's measured when its actions are about to show (a pointer over it, a tap, focus
 * coming in), not for every message that's drawn.
 */
export function useTopOfMessage() {
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const leaveLatest = useContext(LeaveLatestContext);
  const look = () => {
    const el = box.current;
    const chat = el?.closest<HTMLElement>(".messages");
    if (el && chat) setLong(isLong(el.offsetHeight, chat.clientHeight));
  };
  const jump = () => {
    leaveLatest?.();
    // Smooth, and a plain jump with Reduce Motion (motion.ts initMotion).
    box.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  return { box, long, look, jump };
}

export function TopButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="link-action" onClick={onClick} aria-label="Jump to the top of this message" title="Jump to the top of this message">
      <ArrowUpToLine size={12} /> Top
    </button>
  );
}
