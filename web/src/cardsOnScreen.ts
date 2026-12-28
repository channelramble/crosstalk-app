// Which requests in a chat have their buttons on the screen right now. The message box offers "Review approval" for the
// others: right under a card that says Approve, the same thing said again only took room from the chat.

import { useEffect, useSyncExternalStore, type RefObject } from "react";

const onScreen = new Set<string>();
const heard = new Set<() => void>();
const say = () => heard.forEach((cb) => cb());

/** The room at the top of the screen that a bar may cover. */
const UNDER_BAR = "-110px 0px 0px 0px";

/** A waiting request's card in the chat itself (not in the sheet that lists them) says when its buttons can be tapped. */
export function useCardOnScreen(id: string, card: RefObject<HTMLElement | null>, waiting: boolean) {
  useEffect(() => {
    const buttons = card.current?.closest(".messages") && card.current.querySelector(".a-actions");
    if (!waiting || !buttons || typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver((entries) => {
      const now = entries.at(-1)!.intersectionRatio > 0.95;
      if (now === onScreen.has(id)) return;
      if (now) onScreen.add(id);
      else onScreen.delete(id);
      say();
    }, { threshold: [0, 0.96], rootMargin: UNDER_BAR });
    watch.observe(buttons);
    return () => {
      watch.disconnect();
      if (onScreen.delete(id)) say();
    };
  }, [id, card, waiting]);
}

const subscribe = (cb: () => void) => {
  heard.add(cb);
  return () => { heard.delete(cb); };
};

/** Whether every one of these requests can be answered where it is. */
export const useAllOnScreen = (ids: string[]) => useSyncExternalStore(subscribe, () => ids.length > 0 && ids.every((id) => onScreen.has(id)), () => false);
