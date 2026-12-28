// Pulling a sheet down closes it, as on the phone's own sheets: its head is the handle (its words scroll by themselves).
// Only a sheet that sits at the bottom edge of the screen, and only a finger. Letting go early, or flicking it back up,
// leaves it open. What closing does is the sheet's own business: one with unsaved changes asks first, and comes back up.

import { reduced } from "./motion";

/** A finger that moved less than this may still be tapping something in the head. */
const SLOP = 6;
/** How far ahead a flick is looked at (ms): where the sheet would be if it went on at that speed. */
const AHEAD = 180;

/** Whether a pull of `by` px at `speed` (px/ms, down is more) closes a sheet of this height. */
export const pullCloses = (by: number, speed: number, height: number) => by > 0 && by + speed * AHEAD > Math.min(height * 0.4, 260);

export function pullable(sheet: HTMLElement, close: () => void): () => void {
  const head = sheet.querySelector<HTMLElement>(":scope > .dialog-head");
  const dim = sheet.parentElement;
  if (!head || !dim) return () => {};
  let pull: { id: number; x: number; y: number; on: boolean; by: number; at: number; speed: number } | null = null;

  const rest = () => {
    sheet.style.removeProperty("transform");
    dim.style.removeProperty("--dim");
    delete sheet.dataset.pulled;
  };
  const back = (from: number) => {
    rest();
    if (from && !reduced()) sheet.animate([{ transform: `translateY(${from}px)` }, { transform: "translateY(0px)" }], { duration: 220, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
  };
  const down = (e: PointerEvent) => {
    if (pull || e.pointerType !== "touch" || !e.isPrimary) return;
    if (Math.abs(dim.getBoundingClientRect().bottom - sheet.getBoundingClientRect().bottom) > 2) return;
    pull = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false, by: 0, at: e.timeStamp, speed: 0 };
  };
  const move = (e: PointerEvent) => {
    if (!pull || e.pointerId !== pull.id) return;
    const y = e.clientY - pull.y;
    if (!pull.on) {
      if (Math.abs(y) < SLOP && Math.abs(e.clientX - pull.x) < SLOP) return;
      if (Math.abs(y) <= Math.abs(e.clientX - pull.x)) { pull = null; return; }
      pull.on = true;
      head.setPointerCapture(e.pointerId);
    }
    // Up, it only gives a little.
    const by = y > 0 ? y : Math.max(-10, y / 8);
    const time = e.timeStamp - pull.at;
    if (time > 0) pull.speed = pull.speed * 0.4 + ((by - pull.by) / time) * 0.6;
    pull.by = by;
    pull.at = e.timeStamp;
    const height = sheet.offsetHeight || 1;
    sheet.style.transform = `translateY(${by}px)`;
    dim.style.setProperty("--dim", String(Math.max(0, Math.min(1, 1 - by / height))));
  };
  const up = (e: PointerEvent) => {
    const p = pull;
    if (!p || e.pointerId !== p.id) return;
    pull = null;
    if (!p.on) return;
    const height = sheet.offsetHeight || 1;
    // A finger that stopped before it let go has no speed left.
    const speed = e.timeStamp - p.at > 80 ? 0 : p.speed;
    if (e.type === "pointercancel" || !pullCloses(p.by, speed, height)) return back(p.by);
    // Its way out starts where the finger left it (motion.ts).
    sheet.dataset.pulled = String((p.by / height) * 100);
    close();
    // Still there: it asks about unsaved changes, say.
    requestAnimationFrame(() => { if (sheet.isConnected) back(p.by); });
  };
  // The tap a pull ends with isn't one on the head's buttons.
  const click = (e: MouseEvent) => { if (sheet.style.transform) { e.preventDefault(); e.stopPropagation(); } };
  head.addEventListener("pointerdown", down);
  head.addEventListener("pointermove", move);
  head.addEventListener("pointerup", up);
  head.addEventListener("pointercancel", up);
  head.addEventListener("click", click, true);
  return () => {
    head.removeEventListener("pointerdown", down);
    head.removeEventListener("pointermove", move);
    head.removeEventListener("pointerup", up);
    head.removeEventListener("pointercancel", up);
    head.removeEventListener("click", click, true);
  };
}
