/**
 * Whether someone can be looking at the app: its page is showing and, in an app of its own (nativeHost.ts), that app's
 * window is in front. A window behind others still counts as showing to the page, so the app says so itself
 * (native/bridge.ts, `state`).
 */
let behind = false;
const watching = new Set<() => void>();

export const beingLookedAt = (): boolean => document.visibilityState === "visible" && !behind;

/** The app around the page came to the front, or went behind others. */
export function appInFront(front: boolean): void {
  behind = !front;
  for (const changed of [...watching]) changed();
}

/** Calls back whenever `beingLookedAt` may have changed; returns how to stop that. */
export function onLookedAt(changed: () => void): () => void {
  document.addEventListener("visibilitychange", changed);
  watching.add(changed);
  return () => {
    document.removeEventListener("visibilitychange", changed);
    watching.delete(changed);
  };
}
