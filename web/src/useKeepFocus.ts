import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * The keyboard stays in `box` when what it was on there goes away: "Check again" whose list comes back all done (the
 * list, and the button just pressed, give way to one line), "Show the list", "Try again". Left alone it falls to the
 * page, and a keyboard or screen-reader user is back at the top with no word of how it went; it goes to the line that
 * says how it went instead (`data-focus-here`). Only when the element it was on is gone and nothing has focus: a person
 * who went elsewhere since (another control, or a tap outside) is left where they went.
 */
export function useKeepFocus(box: { current: HTMLElement | null }) {
  const last = useRef<Element | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const focusIn = (e: FocusEvent) => {
      last.current = e.target instanceof Element ? e.target : null;
    };
    const focusOut = (e: FocusEvent) => {
      if (e.relatedTarget instanceof Node && !el.contains(e.relatedTarget)) last.current = null;
    };
    const pointer = (e: PointerEvent) => {
      if (!(e.target instanceof Node && el.contains(e.target))) last.current = null;
    };
    el.addEventListener("focusin", focusIn);
    el.addEventListener("focusout", focusOut);
    document.addEventListener("pointerdown", pointer, true);
    return () => {
      el.removeEventListener("focusin", focusIn);
      el.removeEventListener("focusout", focusOut);
      document.removeEventListener("pointerdown", pointer, true);
    };
  }, [box]);
  // Before the screen is drawn, so nothing (a reader, a test) ever finds the keyboard on the page in between.
  useLayoutEffect(() => {
    const gone = last.current;
    if (!gone || gone.isConnected) return;
    const now = document.activeElement;
    if (now && now !== document.body && now !== document.documentElement) return;
    last.current = null;
    box.current?.querySelector<HTMLElement>("[data-focus-here]")?.focus();
  });
}
