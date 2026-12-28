// The page a swipe back uncovers. The phone's own screens lie on top of each other, so a finger that moves one aside shows
// the one before. Settings draws one page at a time, so it keeps a still copy of its list as you leave it, for that.

let kept: { copy: HTMLElement; top: number } | null = null;

/** The list as it is now, before a page takes its place. */
export function keepPage(page: HTMLElement | null) {
  if (!page || document.documentElement.dataset.nativePlatform !== "ios") return;
  const copy = page.cloneNode(true) as HTMLElement;
  // Only to be seen: nothing finds it by its name, reads it out or lands on it.
  for (const el of [copy, ...copy.querySelectorAll("[id], [name], [for], [aria-live], [role], [tabindex]")])
    for (const name of ["id", "name", "for", "aria-live", "role", "tabindex", "aria-label"]) el.removeAttribute(name);
  copy.classList.add("page-before");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  kept = { copy, top: page.scrollTop };
}

export interface Before {
  /** The page over it has come this share of the way (0 to 1). */
  at(share: number): void;
  /** Goes the rest of the way with it. */
  slide(from: number, to: number, how: KeyframeAnimationOptions): void;
  away(): void;
}

/** Puts it under this page; null where there's none, or where the theme lets a picture through every page. */
export function under(page: HTMLElement): Before | null {
  const main = page.parentElement;
  const root = document.documentElement;
  if (!kept || !main || root.hasAttribute("data-backdrop")) return null;
  const { copy, top } = kept;
  main.dataset.back = "";
  copy.style.cssText = `top:${page.offsetTop}px;left:${page.offsetLeft}px;width:${page.offsetWidth}px;height:${page.offsetHeight}px`;
  // After it, so whoever asks for the screen's page gets the real one.
  page.after(copy);
  copy.scrollTop = top;
  const look = (share: number) => ({ transform: `translateX(${(share - 1) * 28}%)`, opacity: String(0.55 + 0.45 * share) });
  const at = (share: number) => void Object.assign(copy.style, look(Math.max(0, Math.min(1, share))));
  at(0);
  return {
    at,
    slide: (from, to, how) => void copy.animate([look(from), look(to)], how),
    away() {
      copy.getAnimations().forEach((a) => a.cancel());
      copy.remove();
      delete main.dataset.back;
    },
  };
}
