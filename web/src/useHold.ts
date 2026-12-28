// A long press on something in the page: a finger that rests on it, or a right click.

import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

/** How long a finger rests before it counts as a long press. */
export const LONG_PRESS_MS = 500;
/** A finger that moves further than this is scrolling, not pressing. */
export const PRESS_SLOP_PX = 8;

/** Where the press was: the element it's on, and for a right click the pointer itself. */
export type Held = (el: HTMLElement, point?: { x: number; y: number }) => void;

/**
 * What an element needs to answer a long press with `onHold`; without one, nothing (the browser's own long press stays).
 * The click a press ends with is swallowed: it isn't a tap.
 */
export function useHold<T extends HTMLElement>(onHold: Held | null) {
  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const held = useRef(false);
  const run = useRef(onHold);
  run.current = onHold;
  const end = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => end, []);
  if (!onHold) return {};
  return {
    onPointerDown: (e: PointerEvent<T>) => {
      held.current = false;
      if (e.pointerType !== "touch" || !e.isPrimary) return;
      end();
      const el = e.currentTarget;
      const timer = setTimeout(() => {
        press.current = null;
        held.current = true;
        run.current?.(el);
      }, LONG_PRESS_MS);
      press.current = { x: e.clientX, y: e.clientY, timer };
    },
    onPointerMove: (e: PointerEvent<T>) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP_PX) end();
    },
    onPointerUp: end,
    onPointerCancel: end,
    onClickCapture: (e: MouseEvent<T>) => {
      // A keyboard's click (no detail) is always meant.
      const swallow = held.current && e.detail > 0;
      held.current = false;
      if (!swallow) return;
      e.preventDefault();
      e.stopPropagation();
    },
    // A right click, and Android's own long press (which may come before the timer above, or after it).
    onContextMenu: (e: MouseEvent<T>) => {
      e.preventDefault();
      end();
      if (held.current) return;
      const mouse = (e.nativeEvent as globalThis.PointerEvent).pointerType === "mouse";
      held.current = !mouse;
      run.current?.(e.currentTarget, mouse ? { x: e.clientX, y: e.clientY } : undefined);
    },
  };
}
