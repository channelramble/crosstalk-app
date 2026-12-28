import { fromApp, isHost, isItem, type Alert, type ChatList, type Chrome, type Host, type Menu, type OwnUpdate, type Setting, type ToApp, type ToPage } from "@crosstalk/shared/native";
import { version } from "../../package.json";
import { attachmentBlob } from "../api";
import { busyDesks } from "../jobs";
import { dictating } from "../dictation";
import { draftId, readDraft } from "../drafts";
import { install } from "../nativeHost";
import { fileRequest } from "./files";
import { hubStore, useMachines, useStore } from "../store";
import { canNavigate, guarded } from "../navigation";
import { session } from "./session";
import { describeChrome, observe, type Bar } from "./chrome";
import { describeList, type Actions, type ListInput } from "./list";
import { findInChat, type ChatCommand } from "./commands";
import { onZoom } from "../zoom";
import { appearance } from "./look";
import { appInFront, beingLookedAt } from "../visible";
import { runningBundle } from "../version";
import { runShortcut } from "../shortcuts";
import { draftTaken, dropDraft, keepDraft, savedDrafts, shareKey, takeDraft, wasTaken, type Waiting } from "./waiting";
import { swipeBack } from "./swipeBack";
import { reduced } from "../motion";
import { lookForUpdates } from "./updates";

type Composer = { room: string; machine: string; insert(text: string, files: File[], folders?: File[]): void };

/** How long the phone takes to slide a chat away once it's on its way back to the list. */
const SLIDES_AWAY_MS = 450;
const RELOADED = "crosstalk.native.reloaded.v1";
const OPEN_A_CHAT = "Open a chat to add your shared draft.";

export function start(host: Host) {
  if (!isHost(host) || window !== window.top) return;
  const post = (msg: ToApp) => host.post(JSON.stringify(msg));
  const replies = new Map<string, (result: unknown) => void>();
  let sequence = 0;
  function request(msg: Omit<Alert, "id"> | Omit<Menu, "id">, done: (value: unknown) => void) {
    const id = String(++sequence);
    replies.set(id, value => { replies.delete(id); done(value); });
    post({ ...msg, id });
  }
  window.addEventListener("pagehide", e => {
    if (!e.persisted) for (const cancel of [...replies.values()]) cancel(null);
  });
  function rename(name: string, save: (name: string) => void) {
    request({ t: "alert", title: "Rename chat", body: "", field: { label: "Chat name", value: name },
      buttons: [{ id: "cancel", label: "Cancel", role: "cancel" }, { id: "save", label: "Save", role: "main" }] }, v => {
      const result = v as { button?: string; text?: string } | null;
      if (result?.button === "save" && typeof result.text === "string") save(result.text.slice(0, 80));
    });
  }

  let composer: Composer | undefined;
  const started = Date.now();
  const drafts: Waiting[] = savedDrafts();
  // Those that couldn't be saved: the app keeps its own copy until they're in their chat.
  const unsaved = new Set<string>();
  const composed = ({ value }: Pick<Waiting, "value">, ok: boolean) => { if (value.id !== undefined) post({ t: "composed", id: value.id, ok }); };
  const chatCommands = new Map<ChatCommand[], string>();
  const positions = new Map<string, number>();
  function place(bar: Bar) {
    return bar.el.parentElement?.querySelector<HTMLElement>(":scope > .page, :scope > .scroll");
  }
  let inserting = 0;
  async function insert() {
    const target = composer;
    if (!target || current()?.id !== "room" || target.machine !== useStore.getState().active) return;
    const index = drafts.findIndex(d => target.machine === d.machine && (!d.value.room || target.room === d.value.room));
    if (index < 0) return;
    const [draft] = drafts.splice(index, 1);
    const { value } = draft;
    const waited = unsaved.delete(draft.key);
    // Not there any more: another of the app's windows put it into the chat.
    if (!waited && !takeDraft(draft.key)) { queueMicrotask(insert); return; }
    target.insert(value.text, []);
    let ok = true;
    if (value.attachments.length) {
      inserting++;
      try {
        const files = await Promise.all(value.attachments.map(async a => {
          if (!a.url.startsWith("/api/rooms/" + target.room + "/uploads/")) throw Error();
          const blob = await attachmentBlob(a.url);
          return new File([blob], a.name.replace(/[/\\]/g, "_"), {type: blob.type});
        }));
        if (target === composer && useStore.getState().active === target.machine) target.insert("",
          files.filter((_, i) => !value.attachments[i].folder), files.filter((_, i) => value.attachments[i].folder));
        else ok = wait({ ...draft, value: {...value, text: "", room: target.room, id: undefined} });
      } catch {
        ok = false;
        useStore.getState().toast("warn", "Some files couldn't be added. Open the chat and attach them again.");
      } finally { inserting--; }
    }
    if (waited) {
      if (ok) draftTaken(draft.key);
      composed(draft, ok);
    }
    if (drafts.length) queueMicrotask(insert);
  }
  /** Queued for its chat's box, and saved: whether it's safe with the page now. */
  function wait(draft: Waiting): boolean {
    drafts.push(draft);
    const kept = keepDraft(draft);
    if (!kept) unsaved.add(draft.key);
    return kept;
  }
  /** Goes to the chat of what was just shared. (What's left from before the page was loaded waits for its chat to be opened.) */
  function deliver() {
    if (current()?.id === "dialog" || document.querySelector('[aria-modal="true"]')) return;
    const app = useStore.getState();
    const next = drafts.find(d => d.at >= started);
    if (!next || !hubStore(next.machine)) return;
    if (next.value.room && (app.roomId !== next.value.room || app.active !== next.machine || app.view !== "room")) {
      app.openRoom(next.value.room, next.machine);
    } else void insert();
  }
  const bars = new Map<Bar, ReturnType<typeof observe>>();
  const current = () => [...bars.keys()].findLast(b => b.id === "dialog") ?? [...bars.keys()].at(-1);
  let pending: ListInput | undefined;
  /** What the list was last made of: made again when the look changes, for its pictures' colours. */
  let shown: ListInput | undefined;
  let list: ChatList | undefined;
  let listActions: Actions = new Map();
  let controls: Actions = new Map();
  let cancelFrame: (() => void) | undefined;
  /** The chat's way back, as the app knows it. */
  let backAct: string | undefined;
  /** The app slides this chat away: it stays as it is until it's out of sight, instead of showing the page's own home. */
  let leaving: { room: string | null; timer: number } | undefined;
  let revision = 0;
  let badge = -1;
  const prior = new Map<string, string>();
  function publish(message: Chrome | ChatList) {
    // The list can have hundreds of rows. Reuse the exact bytes we compared
    // and add the numeric revision only when a new snapshot is sent.
    const { rev: _revision, ...body } = message;
    const data = JSON.stringify(body);
    if (prior.get(message.t) === data) return;
    prior.set(message.t, data);
    host.post('{"rev":' + ++revision + ',' + data.slice(1));
  }
  function showNewChat() {
    if (!list) return;
    const source = list;
    request({ t: "menu", at: { x: 0, y: 0, w: 0, h: 0 }, items: source.new }, act => {
      if (typeof act === "string" && source.new.some(item => item.act === act) && current()?.id !== "dialog" &&
        JSON.stringify(source.new) === JSON.stringify(list?.new)) listActions.get(act)?.();
    });
  }
  /** A tap can come before there's anything to choose from, as the app starts. */
  function onceLoaded(run: () => void) {
    if (useStore.getState().loadedAt !== null) return run();
    const stop = useStore.subscribe(s => {
      if (s.loadedAt === null) return;
      stop();
      setTimeout(run);
    });
  }
  /** Pulled down: every machine's chats again, and a try at once for one that doesn't answer. */
  function refreshChats() {
    for (const m of useMachines.getState().list) {
      if (m.status === "open") void hubStore(m.key)?.getState().refresh().catch(() => {});
      else useStore.getState().reconnectNow(m.key);
    }
  }
  const previews = (name: string) => !Array.isArray(host.previews) || host.previews.includes(name.split(".").pop()!.toLowerCase());
  onZoom(schedule);
  function schedule() {
    if (cancelFrame) return;
    // WKWebView can be hidden behind the native list or a covered window. It
    // suspends animation frames there, even though the native list is on screen.
    if (!beingLookedAt()) {
      const timer = window.setTimeout(flush, 50);
      cancelFrame = () => clearTimeout(timer);
    } else {
      const frame = requestAnimationFrame(flush);
      cancelFrame = () => cancelAnimationFrame(frame);
    }
  }
  document.addEventListener("visibilitychange", () => {
    cancelFrame?.();
    cancelFrame = undefined;
    schedule();
  });
  function flush() {
    cancelFrame = undefined;
    if (pending && look.draws("list")) {
      listActions = new Map();
      list = describeList(pending, listActions, host.can.includes("listOutlines"), look.tile);
      const { waiting } = shown = pending;
      pending = undefined;
      publish(list);
      if (host.can.includes("badge") && badge !== waiting) post({ t: "badge", count: badge = waiting });
    }
    const top = current(), sheet = top?.id === "dialog" ? top : undefined;
    const bar = sheet ? [...bars.keys()].findLast(b => b.id !== "dialog") : top;
    // The app has left this chat already: told of it once more, it would open it again.
    if (leaving) return;
    controls = new Map();
    if (!bar || !(look.draws("bar") || look.draws("tabs") || look.draws("menubar"))) return;
    const titleButton = bar.el.querySelector<HTMLElement>(".chat-title-btn");
    const state = useStore.getState();
    const roomId = state.roomId;
    const url = (state.conn?.baseUrl || location.origin) + "/#/room/" + roomId;
    const chat: ChatCommand[] = [];
    if (roomId && bar.id === "room") {
      if (look.draws("alerts")) chat.push({id: "find", label: "Find in this chat", key: "mod+f", run: () => {
        request({ t: "alert", title: "Find in this chat", body: "", field: { label: "Find", value: "" },
          buttons: [{id:"cancel", label:"Cancel", role:"cancel"}, {id:"find", label:"Find", role:"main"}] }, value => {
          const result = value as {button?: string; text?: string} | null;
          if (result?.button === "find" && result.text && current() === bar && !findInChat(result.text))
            state.toast("info", "No matches in the loaded messages.");
        });
      }});
      const items = [...chatCommands].filter(([,room]) => room === roomId).flatMap(([actions]) => actions);
      const decisions = items.filter(c => c.id.startsWith("approve.")).length;
      for (const item of items) {
        if (decisions > 1 && /^(approve|deny)\./.test(item.id)) continue;
        chat.push(item);
      }
    }
    const chrome = describeChrome(bar, list, controls, {
      sheet, chat,
      open: act => listActions.get(act)?.(),
      byApp: look.draws("list"),
      menubar: look.draws("menubar"),
      newChat: list && look.draws("menus") ? showNewChat : undefined,
      rename: look.draws("alerts") && titleButton ? () => titleButton.click() : undefined,
      share: roomId && host.can.includes("share") ? () => post({ t: "share", name: state.rooms[roomId]?.name ?? "Chat", url }) : undefined,
    });
    backAct = bar.id === "room" && !sheet ? chrome.back?.act : undefined;
    publish(chrome);
  }

  /** Out of sight: now the page goes to its home too. */
  function left() {
    if (!leaving) return;
    const { room, timer } = leaving;
    clearTimeout(timer);
    leaving = undefined;
    const app = useStore.getState();
    if (app.view === "room" && app.roomId === room) app.openRoom(null);
    schedule();
  }

  const incoming: ToPage[] = [];
  let booting = true;
  function receive(msg: ToPage) {
    if (booting) { incoming.push(msg); return; }
    if (leaving && (msg.t === "act" || msg.t === "go" || msg.t === "compose")) left();
    const modal = current()?.id === "dialog";
    switch (msg.t) {
      case "reply": replies.get(msg.id)?.("value" in msg ? msg.value : null); break;
      case "look": { const { t: _, ...settings } = msg; look.change(settings); break; }
      case "act": {
        if (msg.act === "connection.retry") { useStore.getState().reconnectNow(); return; }
        if (msg.act === "chats.refresh") { refreshChats(); return; }
        if (msg.act === "chat.new" || msg.act === "focus.search") {
          if (modal || document.querySelector('[aria-modal="true"]')) return;
          if (!look.draws("list")) onceLoaded(() => runShortcut(msg.act === "chat.new" ? "create" : "search"));
          else if (msg.act === "chat.new" && look.draws("menus")) showNewChat();
          return;
        }
        const run = controls.get(msg.act) ?? (!modal && !document.querySelector('[aria-modal="true"]') ? listActions.get(msg.act) : undefined);
        if (run) {
          if (host.can.includes("haptics") && msg.value === undefined) post({ t: "haptic", kind: "selection" });
          // A chat over the phone's list: only the app takes it away like this. (On an iPad the list is beside it.)
          if (msg.act === backAct && host.platform === "ios" && look.draws("list") && innerWidth <= 700 && !reduced()) {
            leaving = { room: useStore.getState().roomId, timer: window.setTimeout(left, SLIDES_AWAY_MS) };
            break;
          }
          run(msg.value);
        }
        break;
      }
      case "go": {
        const bar = current();
        // Let each sheet save or confirm discarding edits before following the link.
        if (bar?.id === "dialog") {
          bar.close?.(() => window.setTimeout(() => receive(msg), 0));
          break;
        }
        const app = useStore.getState();
        if (msg.machine !== undefined && !hubStore(msg.machine)) return;
        // "/home": the chat on the machine that says so, which is this page's own unless the app names another.
        const [, room, home] = /^#\/room\/([\w-]+)(\/home)?$/.exec(msg.url) ?? [];
        if (room) app.openRoom(room, msg.machine ?? (home && ""));
        else {
          if (msg.machine !== undefined && app.active !== msg.machine) {
            if (!canNavigate()) return;
            app.activate(msg.machine);
          }
          location.hash = msg.url;
        }
        break;
      }
      case "compose": {
        const app = useStore.getState();
        const machine = msg.machine ?? app.active;
        if (!hubStore(machine)) { composed({ value: msg }, false); return; }
        const draft = { key: shareKey(machine, msg), at: Date.now(), machine, value: msg };
        // Offered again: it's in its chat, or waits for it. (An unsaved one is still the app's to keep.)
        if (wasTaken(draft.key)) { composed(draft, true); return; }
        if (drafts.some(d => d.key === draft.key)) {
          if (!unsaved.has(draft.key)) composed(draft, true);
          return;
        }
        if (wait(draft)) composed(draft, true);
        if (modal) app.toast("info", "Shared draft saved. Close this sheet to add it.");
        else {
          deliver();
          // (In a chat, it waits at most for the message on its way.)
          if (!msg.room && current()?.id !== "room") app.toast("info", OPEN_A_CHAT);
        }
        break;
      }
      case "settings": setSettings(msg.items); break;
      case "update": update = msg; watching.forEach(cb => cb()); break;
      case "state": {
        appInFront(msg.active);
        for (const side of ["top", "bottom", "left", "right"] as const) document.documentElement.style.setProperty("--native-" + side, msg.insets[side] + "px");
        if (msg.active) schedule();
        break;
      }
    }
  }
  window.crosstalkNativeReceive = raw => {
    if (typeof raw !== "string" || raw.length > 1024 * 1024) return;
    let data: unknown;
    try { data = JSON.parse(raw); } catch { return; }
    if (fromApp(data)) receive(data);
  };
  // What's typed is kept as it's typed; files on their way, a dialog, a terminal or dictation aren't.
  window.crosstalkNativeBusy = () => {
    const { active, roomId, view } = useStore.getState();
    const input = document.querySelector<HTMLTextAreaElement>(".composer textarea");
    return inserting > 0 || unsaved.size > 0 || replies.size > 0 || view === "terminal" || busyDesks() || guarded() || dictating() ||
      !!document.querySelector('[aria-modal="true"]') || (!!input && !!roomId && readDraft(draftId(active, roomId)) !== input.value);
  };
  post({ t: "ready", web: version });
  const saved = session(msg => {
    // Signed out by the home machine, everything waits here for the next pairing.
    if (!msg.ended) for (const draft of [...drafts]) if (!msg.machines.some(m => m.key === draft.machine)) {
      drafts.splice(drafts.indexOf(draft), 1);
      dropDraft(draft.key);
      if (unsaved.delete(draft.key)) composed(draft, false);
    }
    post(msg);
  });
  // The existing web connection owns recovery. Hosts can show offline status
  // without reloading the page or polling with another copy of the token.
  let settings: Setting[] = Array.isArray(host.app.settings) ? host.app.settings.filter(i => isItem(i)) : [];
  const watching = new Set<() => void>();
  /** How the app's own update stands, as it last said. */
  let update: OwnUpdate | null = null;
  function setSettings(next: Setting[]) {
    settings = next;
    watching.forEach(cb => cb());
  }
  const connections = new Map<string, string>();
  function reportConnections() {
    const { active, view, roomId } = useStore.getState();
    const { list } = useMachines.getState();
    for (const key of connections.keys()) if (!list.some(m => m.key === key)) connections.delete(key);
    for (const m of list) {
      // The chat on screen, for an app that gets no list (a theme the page draws all of).
      const room = m.key === active && view === "room" && roomId ? roomId : undefined;
      const event = { t: "connection", machine: m.key, name: m.name, state: m.status, active: m.key === active, room } as const;
      const tag = JSON.stringify(event);
      if (connections.get(m.key) !== tag) {
        connections.set(m.key, tag);
        post(event);
      }
    }
  }
  useMachines.subscribe(reportConnections);
  useStore.subscribe((s, prior) => {
    if (s.active !== prior.active || s.roomId !== prior.roomId || s.view !== prior.view) reportConnections();
    // Only the home hub supplies this document. The usual update banner remains for
    // editors, pending uploads, dialogs, unconsumed shares or unsaved input.
    if (!s.updateReady || prior.updateReady || s.active || !s.roomId || !composer ||
        current()?.id !== "room" || inserting || drafts.length || replies.size || busyDesks() ||
        document.querySelector('[aria-modal="true"]') || !canNavigate()) return;
    const input = document.querySelector<HTMLTextAreaElement>(".composer textarea");
    if (!input || readDraft(draftId("", s.roomId)) !== input.value) return;
    try {
      // Once for each: a page that comes back as it was (kept by a cache) would load itself again and again.
      const mine = runningBundle() ?? "";
      if (sessionStorage.getItem(RELOADED) === mine) return;
      sessionStorage.setItem(RELOADED, mine);
    } catch { return; }
    location.reload();
  });
  reportConnections();
  const look = appearance(host, post, () => {
    if (!document.documentElement.dataset.nativeDraws) {
      prior.clear();
      controls.clear();
      listActions.clear();
      list = undefined;
      pending = undefined;
    } else pending ??= shown;
    schedule();
  });
  install({
    host, ...saved, ...look, post, rename,
    file(t, path, name, baseUrl = useStore.getState().conn?.baseUrl) {
      if (!host.can.includes(t) || (t === "preview" && !previews(name))) return false;
      const file = fileRequest(path, name, baseUrl || location.origin, saved.load().list.map(m => m.baseUrl || location.origin));
      if (!file) return false;
      post({ t, ...file });
      return true;
    },
    menu(items, at, pick) {
      if (host.can.includes("haptics")) post({ t: "haptic", kind: "selection" });
      request({ t: "menu", at, items }, act => { if (typeof act === "string" && items.some(i => i.act === act)) pick(act); });
    },
    get settings() { return settings; },
    get update() { return update; },
    setting(act, value) {
      post({ t: "setting", act, value });
      // The app says so itself if it didn't work out (`settings`).
      if (value !== undefined) setSettings(settings.map(item => item.act === act ? { ...item, on: value } : item));
    },
    subscribe(cb) {
      const stop = look.subscribe(cb);
      watching.add(cb);
      return () => { stop(); watching.delete(cb); };
    },
    previews,
    chatCommands(room, items) {
      chatCommands.set(items, room);
      schedule();
      return () => { chatCommands.delete(items); schedule(); };
    },
    bar(el, id, title, close) {
      const bar = { el, id, title, close, scope: "bar." + (++sequence) };
      const watcher = observe(bar, schedule);
      bars.set(bar, watcher);
      schedule();
      if (positions.has(id)) requestAnimationFrame(() => {
        const scroller = place(bar);
        if (scroller && el.isConnected) scroller.scrollTop = positions.get(id) ?? 0;
      });
      return () => {
        const scroller = place(bar);
        if (scroller && !["room","dialog"].includes(id)) positions.set(id, scroller.scrollTop);
        watcher.stop();
        bars.delete(bar);
        controls.clear();
        schedule();
        if (id === "dialog" && drafts.length) queueMicrotask(deliver);
      };
    },
    list(input) {
      pending = input;
      if (!list || !list.sections.length && input.sections.some(s => s.rows.length)) {
        cancelFrame?.();
        let skip = false;
        cancelFrame = () => { skip = true; };
        queueMicrotask(() => { if (!skip) flush(); });
      } else schedule();
    },
    composer(room, machine, insertDraft) {
      const handle = { room, machine, insert: insertDraft };
      composer = handle;
      void insert();
      return () => { if (composer === handle) composer = undefined; };
    },
  });
  // The phone's own swipe back is there for a chat over the list; the page sees to its own screens. Not on an iPad,
  // where the list stays beside them, nor in a theme the page draws all of.
  if (host.platform === "ios") swipeBack({
    back() {
      const bar = current();
      if (!bar || bar.id === "dialog" || !look.draws("bar") || innerWidth > 700) return null;
      if (bar.id === "room") return look.draws("list") ? { go: () => useStore.getState().openRoom(null), system: true } : null;
      const button = [...bar.el.querySelectorAll<HTMLButtonElement>("button")].find(b => /^Back/.test(b.getAttribute("aria-label") ?? "") && !b.disabled);
      return button ? { go: () => button.click(), system: false } : null;
    },
    close(sheet) {
      if (!look.draws("bar") || innerWidth > 700) return null;
      const close = sheet.querySelector<HTMLButtonElement>(":scope > .dialog-head > button:last-child");
      return close && !close.disabled ? () => close.click() : null;
    },
  });
  booting = false;
  incoming.forEach(receive);
  lookForUpdates(host, post);
  if (drafts.some(d => !d.value.room) && useStore.getState().view !== "room") useStore.getState().toast("info", OPEN_A_CHAT);
  document.addEventListener("click", event => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest("a");
    if (!link?.href || link.hasAttribute("download")) return;
    const url = new URL(link.href, location.href);
    if (url.origin === location.origin || !/^(https?:|mailto:|tel:)$/.test(url.protocol) || url.username || url.password) return;
    event.preventDefault();
    post({ t: "open", url: url.href });
  });
}
