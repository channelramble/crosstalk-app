// Where a screen's bar is (the chats button, the title, the screen's own buttons): at the top, or at the bottom of the
// screen, within a thumb's reach on a phone held in one hand, as Safari on an iPhone puts its address bar. A choice of
// this device (Settings → This device → Navigation), kept on it. The page's root says it (`data-nav="bottom"`), and
// styles/layout.css does the rest: nothing is drawn differently, only placed.

export const NAV_BOTTOM_KEY = "crosstalk.nav.bottom.v1";

export function navAtBottom(): boolean {
  try {
    return localStorage.getItem(NAV_BOTTOM_KEY) === "1";
  } catch {
    return false;
  }
}

function apply(on: boolean) {
  if (on) document.documentElement.dataset.nav = "bottom";
  else delete document.documentElement.dataset.nav;
}

/** Moves the bar now, and keeps the choice for this device. */
export function setNavAtBottom(on: boolean) {
  try {
    if (on) localStorage.setItem(NAV_BOTTOM_KEY, "1");
    else localStorage.removeItem(NAV_BOTTOM_KEY);
  } catch {
    // Private browsing: it holds until the page is closed.
  }
  apply(on);
}

/** Runs once, as the app starts (main.tsx), before anything is drawn. */
export function initNavPlace() {
  apply(navAtBottom());
}
