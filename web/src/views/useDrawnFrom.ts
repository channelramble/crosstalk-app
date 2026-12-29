// A chat opens at its newest messages at once: only as many as fill the screen are drawn with it, and the ones above
// them right after, a few at a time and each time in one go with putting the scroll position right, so nothing on screen
// moves. (All of them drew at once before: a long chat took half a second to show, and a click on it seemed to do
// nothing.) The same goes for an older page "Load earlier messages" brings.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Message } from "@crosstalk/shared";
import { afterFrame, nextBatch, onDrawAll } from "../drawInParts";
import { zoomFactor } from "../zoom";

/** Drawn with the chat. When that isn't a screenful, more are, still before anything shows. */
const FIRST = 8;
/** While you scroll by hand, what's above waits for the scrolling to rest this long… */
const REST_MS = 120;
/** …unless what's drawn ends within this many screens above you. */
const NEAR_SCREENS = 2;

/**
 * Which of `messages` are drawn: those from the returned `start` on (0: all of them). `following`: whether the chat keeps
 * to its newest message; its own effect scrolls down then (it depends on `start` too), and otherwise what you're
 * reading stays where it is. `drawAll` draws the rest at once, for what looks for a message that may not be drawn yet.
 */
export function useDrawnFrom(messages: Message[], scroller: RefObject<HTMLDivElement | null>, inner: RefObject<HTMLDivElement | null>, following: RefObject<boolean>) {
  // When the oldest one drawn was written: new ones come after it and older pages before it, and it may be taken back.
  const [oldest, setOldest] = useState<number | null>(null);
  let start = oldest === null ? -1 : messages.findIndex((m) => m.createdAt >= oldest);
  if (start < 0) {
    // The chat's first messages, or all that was drawn is gone.
    start = Math.max(0, messages.length - FIRST);
    if (messages.length) setOldest(messages[start].createdAt);
  }

  const now = useRef({ messages, start });
  now.current = { messages, start };
  const scrolledAt = useRef(0);
  const batch = useRef(FIRST);
  // Where the last batch put the chat, and what that was off by (part of a pixel), so that it never adds up.
  const off = useRef({ scrollTop: -1, by: 0 });

  /** Draws back to message `to`, with what's on screen kept where it is. */
  const drawFrom = useCallback((to: number) => {
    const { messages, start } = now.current;
    if (to >= start || !messages[to]) return;
    const sc = scroller.current;
    // The first message drawn: what comes in goes above it, so it's what has to stay put.
    const first = [...(inner.current?.children ?? [])].find((el) => el.matches("[data-mid]") || el.querySelector("[data-mid]"));
    const at = () => (sc && first ? first.getBoundingClientRect().top - sc.getBoundingClientRect().top : 0);
    const top = at() - (sc?.scrollTop === off.current.scrollTop ? off.current.by : 0);
    flushSync(() => setOldest(messages[to].createdAt));
    if (!sc || !first || following.current) return;
    // In the list's own pixels (the page's zoom draws them bigger), to the nearest whole one: Safari cuts off the rest.
    const scrollTop = Math.round(sc.scrollTop + (at() - top) / zoomFactor());
    if (scrollTop !== sc.scrollTop) sc.scrollTop = scrollTop;
    off.current = { scrollTop: sc.scrollTop, by: at() - top };
  }, [scroller, inner, following]);
  const drawAll = useCallback(() => drawFrom(0), [drawFrom]);

  // Not a screenful yet (short messages, a tall window): more of them before the browser shows anything.
  useLayoutEffect(() => {
    const sc = scroller.current;
    if (sc && start > 0 && sc.clientHeight > 0 && sc.scrollHeight <= sc.clientHeight) setOldest(messages[Math.max(0, start - FIRST)].createdAt);
  }, [start, messages, scroller]);

  // The rest, one batch after each frame.
  useEffect(() => {
    if (start === 0) return;
    const next = () => {
      const sc = scroller.current;
      const byHand = !following.current && performance.now() - scrolledAt.current < REST_MS;
      if (sc && byHand && sc.scrollTop > sc.clientHeight * NEAR_SCREENS) {
        const timer = setTimeout(next, REST_MS);
        cancel = () => clearTimeout(timer);
        return;
      }
      const began = performance.now();
      drawFrom(Math.max(0, now.current.start - batch.current));
      batch.current = nextBatch(batch.current, performance.now() - began);
    };
    let cancel = afterFrame(next);
    return () => cancel();
  }, [start, oldest, drawFrom, scroller, following]);

  useEffect(() => {
    if (start === 0) return;
    const sc = scroller.current;
    const scrolled = () => {
      // Not by hand when it's where a batch put it.
      if (sc?.scrollTop !== off.current.scrollTop) scrolledAt.current = performance.now();
    };
    sc?.addEventListener("scroll", scrolled, { passive: true });
    const stop = onDrawAll(drawAll);
    return () => {
      sc?.removeEventListener("scroll", scrolled);
      stop();
    };
  }, [start === 0, drawAll, scroller]); // eslint-disable-line react-hooks/exhaustive-deps

  return { start, drawAll };
}
