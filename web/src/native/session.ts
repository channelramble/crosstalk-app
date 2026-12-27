import { isSession, type Session } from "@crosstalk/shared/native";
import { plainHttpElsewhere, setConnection } from "../api";
import { machineKey, type SavedMachines } from "../machines";

// This is the same authority the paired page has in a browser, but only for this document's lifetime.
// The secure store belongs to the shell. Never copy its contents to browser storage.
export function session(post: (msg: Session) => void) {
  let saved: SavedMachines = { list: [], active: "" };
  let previous = "";
  let ended = "";
  const initial = window.crosstalkNativeSession;
  delete window.crosstalkNativeSession;
  if (isSession(initial)) {
    const list = initial.machines.flatMap(m => {
      try {
        const u = new URL(m.url);
        if (!/^https?:$/.test(u.protocol) || u.origin !== m.url || plainHttpElsewhere(m.url) ||
          (m.home ? u.origin !== location.origin : u.origin === location.origin)) return [];
        return [{ baseUrl: m.home ? "" : u.origin, deviceName: m.name, token: m.token }];
      } catch { return []; }
    });
    if (list.some(c => !c.baseUrl)) saved = { list, active: "" };
    setConnection(saved.list.find(c => !c.baseUrl) ?? null);
  }
  function save(m: SavedMachines) {
    // The home origin is the document trusted to run the bridge. Do not silently
    // give its other sign-ins to a different host, or send an unrestorable session
    // that would leave the previous home token in the OS credential store.
    const home = m.list.some(c => machineKey(c) === "");
    saved = home ? m : { list: [], active: "" };
    const machines = saved.list.map(c => {
      const key = machineKey(c);
      return { key, name: c.deviceName, url: key || location.origin, token: c.token, home: !key };
    });
    const next = JSON.stringify(machines);
    if (next !== previous) post({ t: "session", machines, ...(ended && !home ? { ended } : {}) });
    previous = next;
  }
  if (saved.list.length) save(saved);
  /** The home machine signed this device out: the list that comes next without it isn't the person's doing. */
  return { load: () => saved, save, ended(why: string) { ended = why; } };
}
