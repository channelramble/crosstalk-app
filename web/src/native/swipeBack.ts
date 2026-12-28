// The swipe back where the iPhone has none of its own. It has one wherever the app put a screen over another (a chat over
// the list). A page of Settings is the page's own, so there the page follows the finger itself. In a chat, a code block or
// a table that scrolls sideways takes the finger's movement even when it's at its start and has nothing more to show on
// that side: a swipe back begun there goes back too, once the finger lets go. Over a sheet it closes the sheet.

import { reduced } from "../motion";
import { under, type Before } from "./pageBefore";

/** A swipe has to be this much more across than up or down. */
const ACROSS = 1.4;
const SLOP = 10;
/** The system's own swipe from the screen's edge. */
const EDGE = 24;
/** Where a finger moving across means something else (a switch is pushed over by some). */
const KEEPS = 'input[type="range"], .switch, textarea, canvas, video, audio, .xterm, [contenteditable], [data-no-swipe]';

export interface SwipeBack {
  /** What leads back from the screen that's on, if anything does; `system`: it has the phone's own swipe. */
  back(): { go: () => void; system: boolean } | null;
  /** What closes this sheet, if a finger may. */
  close(sheet: HTMLElement): (() => void) | null;
}

/** Whether letting go here goes back: far enough across, or a flick. */
export const swipeGoesBack = (by: number, speed: number, width: number) => by > width * 0.38 || (by > 40 && speed > 0.4);

/** The part of the page under `el` that scrolls sideways, if one does. */
function sideways(el: Element | null, within: Element): HTMLElement | null {
  for (let e = el; e && e !== within; e = e.parentElement) {
    if (e instanceof HTMLElement && e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)) return e;
  }
  return null;
}

export function swipeBack(screen: SwipeBack): () => void {
  type Swipe = { x: number; y: number; on: boolean; by: number; at: number; speed: number; go: () => void; page: HTMLElement | null; before?: Before | null };
  let swipe: Swipe | null = null;

  const start = (e: TouchEvent) => {
    swipe = null;
    const target = e.target instanceof Element ? e.target : null;
    if (e.touches.length !== 1 || !target || target.closest(KEEPS)) return;
    const sheet = target.closest<HTMLElement>('[aria-modal="true"]');
    if (sheet) {
      const side = sideways(target, sheet), close = screen.close(sheet);
      if (!close || (side && side.scrollLeft > 0)) return;
      const { clientX: x, clientY: y } = e.touches[0];
      swipe = { x, y, on: false, by: 0, at: e.timeStamp, speed: 0, go: close, page: null };
      return;
    }
    const main = target.closest<HTMLElement>(".main");
    if (!main || document.querySelector('[aria-modal="true"]')) return;
    const way = screen.back();
    if (!way) return;
    const side = sideways(target, main);
    // It has more to show on that side: the swipe is its own.
    if (side && side.scrollLeft > 0) return;
    const { clientX: x, clientY: y } = e.touches[0];
    if (way.system && (!side || x < EDGE)) return;
    // Beside a page that's still on its way back into place, it's that page's as well.
    const page = way.system ? null : target.closest<HTMLElement>(".main > .page, .main > .scroll") ?? (target === main ? main.querySelector<HTMLElement>(":scope > .page, :scope > .scroll") : null);
    if (!way.system && !page) return;
    swipe = { x, y, on: false, by: 0, at: e.timeStamp, speed: 0, go: way.go, page };
  };
  const move = (e: TouchEvent) => {
    if (!swipe) return;
    if (e.touches.length !== 1) return end(e, true);
    const x = e.touches[0].clientX - swipe.x, y = e.touches[0].clientY - swipe.y;
    if (!swipe.on) {
      if (Math.abs(x) < SLOP && Math.abs(y) < SLOP) return;
      if (x < Math.abs(y) * ACROSS) { swipe = null; return; }
      swipe.on = true;
      // It no longer scrolls up and down under the finger.
      if (swipe.page) {
        swipe.page.dataset.swiped = "";
        swipe.before = under(swipe.page);
      }
    }
    const by = Math.max(0, x);
    const time = e.timeStamp - swipe.at;
    if (time > 0) swipe.speed = swipe.speed * 0.4 + ((by - swipe.by) / time) * 0.6;
    swipe.by = by;
    swipe.at = e.timeStamp;
    if (swipe.page) swipe.page.style.transform = `translateX(${by}px)`;
    swipe.before?.at(by / innerWidth);
  };
  const end = (e: TouchEvent, off = e.type === "touchcancel") => {
    const s = swipe;
    swipe = null;
    if (!s?.on) return;
    const speed = e.timeStamp - s.at > 80 ? 0 : s.speed;
    const goes = !off && swipeGoesBack(s.by, speed, innerWidth);
    const { page, before } = s;
    if (!page) { if (goes) s.go(); return; }
    const rest = () => {
      page.style.removeProperty("transform");
      delete page.dataset.swiped;
      before?.away();
      // It's there already: it doesn't come in once more.
      if (before) page.querySelector<HTMLElement>(":scope > .m-tab-back")?.style.setProperty("animation", "none");
    };
    const slide = (from: number, to: number, duration: number) => {
      const how = { duration, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "forwards" } as const;
      before?.slide(from / innerWidth, to / innerWidth, how);
      return page.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }], how);
    };
    if (reduced()) { rest(); if (goes) s.go(); return; }
    const last = slide(s.by, goes ? innerWidth : 0, goes ? 200 : 260);
    const done = () => {
      if (goes) s.go();
      // The same element may hold the next page: it stands where it belongs in the frame that one is drawn.
      requestAnimationFrame(() => { rest(); last.cancel(); });
    };
    last.finished.then(done, done);
  };
  document.addEventListener("touchstart", start, { passive: true, capture: true });
  document.addEventListener("touchmove", move, { passive: true, capture: true });
  document.addEventListener("touchend", end as (e: TouchEvent) => void, { passive: true, capture: true });
  document.addEventListener("touchcancel", end as (e: TouchEvent) => void, { passive: true, capture: true });
  return () => {
    document.removeEventListener("touchstart", start, true);
    document.removeEventListener("touchmove", move, true);
    document.removeEventListener("touchend", end as (e: TouchEvent) => void, true);
    document.removeEventListener("touchcancel", end as (e: TouchEvent) => void, true);
  };
}
