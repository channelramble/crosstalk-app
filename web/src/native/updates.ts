// Updates of the app this page runs in, for an app that installs them by itself ("update.self"). The page looks whether
// the home machine knows a newer one and tells the app which release has it. The app does the rest on its own: it fetches
// the file, checks it against Crosstalk's key, and puts it in when it isn't in use.

import type { Host, ToApp } from "@crosstalk/shared/native";
import { appOffer, publishedApps } from "../publishedApps";
import { useMachines, useStore } from "../store";
import { olderThan } from "../version";

/** Soon after the app opened, but not among the first things it does. */
const FIRST_MS = 20_000;
/** How often to look. It costs nothing: the home machine asks GitHub about every six hours whether anyone looks or not. */
const EVERY_MS = 30 * 60_000;
/** The version this app had when it last opened here. */
const LAST = "crosstalk.native.version.v1";

export function lookForUpdates(host: Host, post: (msg: ToApp) => void): () => void {
  if (!host.can.includes("update.self")) return () => {};
  sayWhatChanged(host);
  let looking = false;
  let told = "";
  const look = async () => {
    if (looking) return;
    looking = true;
    try {
      const release = await publishedApps();
      const hub = useMachines.getState().list.find((m) => !m.key)?.hub?.version;
      if (!release || release.tag === told || appOffer(host, release, hub) !== "newer") return;
      told = release.tag;
      post({ t: "setting", act: "native.update.found", value: release.tag });
    } finally {
      looking = false;
    }
  };
  const first = setTimeout(look, FIRST_MS);
  const every = setInterval(look, EVERY_MS);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}

/** The first time a newer version of the app opens: it changed while nobody looked, so it says so once. */
function sayWhatChanged(host: Host) {
  const now = host.app.version;
  let last: string | null = null;
  try {
    last = localStorage.getItem(LAST);
    localStorage.setItem(LAST, now);
  } catch {
    return;
  }
  if (last && olderThan(last, now)) useStore.getState().toast("info", `The app updated itself to version ${now}.`);
}
