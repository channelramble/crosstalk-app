// What a chat holds is drawn in parts, so that it shows at once however much that is: the newest messages and then the
// older ones (views/useDrawnFrom.ts), the first steps of a list and then the rest (useDrawnCount). Here: how much goes in
// one part, when the next one comes, and how something that reads the page's text (Find in this chat) has all of it
// drawn first.

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

const DRAW_ALL = "crosstalk:draw-all";

/** Has the chat on screen draw everything it holds, before it returns. */
export function drawAllMessages() {
  window.dispatchEvent(new Event(DRAW_ALL));
}

/** Calls `draw` when everything is asked for; returns how to stop. */
export function onDrawAll(draw: () => void): () => void {
  window.addEventListener(DRAW_ALL, draw);
  return () => window.removeEventListener(DRAW_ALL, draw);
}

/** A batch that took less than this can be bigger next time, one that took more than the other smaller. */
const QUICK_MS = 8;
const SLOW_MS = 24;
/** Fewer than this wouldn't be quicker: every batch lays out the whole chat again. */
const FEWEST = 8;
const MOST = 64;

/** How many to draw next, after `count` of them took `ms`: a frame or so of work each time, on any machine. */
export function nextBatch(count: number, ms: number): number {
  if (ms < QUICK_MS) return Math.min(MOST, count * 2);
  if (ms > SLOW_MS) return Math.max(FEWEST, Math.floor(count / 2));
  return count;
}

/** A page that's out of sight gets no frames: it goes on after this long without one. */
const NO_FRAME_MS = 200;

/** Calls `fn` once what's drawn now is on screen (after the next frame, not in it); returns how to call it off. */
export function afterFrame(fn: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const shown = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    timer = setTimeout(fn, 0);
  };
  const frame = requestAnimationFrame(shown);
  timer = setTimeout(shown, NO_FRAME_MS);
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

/**
 * How many of a list's `total` rows are drawn, from its top: `first` of them at once and the rest after that, a batch a
 * frame. All of them from then on (Infinity), those that are added later too.
 */
export function useDrawnCount(total: number, first: number): number {
  const [count, setCount] = useState(() => (total <= first ? Infinity : first));
  const batch = useRef(first);
  useEffect(() => {
    if (count === Infinity) return;
    const draw = (to: number) => flushSync(() => setCount(to >= total ? Infinity : to));
    const cancel = afterFrame(() => {
      const began = performance.now();
      draw(count + batch.current);
      batch.current = nextBatch(batch.current, performance.now() - began);
    });
    const stop = onDrawAll(() => draw(Infinity));
    return () => {
      cancel();
      stop();
    };
  }, [count, total]);
  return count;
}
