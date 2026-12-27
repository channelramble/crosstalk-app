// Bookmarks (sidebar → Bookmarks): the messages kept from every chat, on every machine, newest bookmark first. Each
// opens its chat at the message, can be copied, or taken out. Each machine keeps its own chats' bookmarks, so each is
// asked on its own: one that can't answer says so under the list and never holds back the others.

import { ScreenBar } from "../ScreenBar";
import { useEffect, useMemo, useRef, useState } from "react";
import { Bookmark as BookmarkIcon, BookmarkX, MessageSquareText, Search } from "lucide-react";
import { PROVIDER_INFO } from "@crosstalk/shared";
import { ApiError } from "../api";
import { allBookmarks, bookmarkWho, bookmarksProblem, finishBookmarks, listBookmarks, saveBookmark, showBookmarkFilter, withBookmark, type BookmarkSlot, type FoundBookmark } from "../bookmarks";
import { hitTime } from "../search";
import { hubStore, useMachines, useStore } from "../store";
import { CopyReply } from "./RoomView";
import { SidebarButton } from "./ChatSidebar";
import { MachineTag } from "./MachinePicker";
import { openHit } from "./useFindMessage";

export function BookmarksPage() {
  const machines = useMachines((m) => m.list);
  const [slots, setSlots] = useState<Record<string, BookmarkSlot>>({});
  type Machine = (typeof machines)[number];
  const slot = (m: Machine) => slots[m.key]?.conn === m.conn ? slots[m.key] : undefined;
  const [filter, setFilter] = useState("");
  // What each machine's list was loaded for: a machine is asked again when its bookmarks change (any device's), or once
  // it's back.
  const asked = useRef(new Map<string, Pick<Machine, "conn" | "bookmarked">>());

  const ask = (key: string) => {
    const m = useMachines.getState().list.find((x) => x.key === key);
    if (!m) return;
    const request = { conn: m.conn, bookmarked: m.bookmarked };
    asked.current.set(key, request);
    setSlots((s) => ({ ...s, [key]: { conn: m.conn, request, bookmarks: s[key]?.conn === m.conn ? s[key].bookmarks : null, problem: null, busy: true } }));
    listBookmarks(m.conn).then(
      (bookmarks) => setSlots((s) => finishBookmarks(s, key, request, { bookmarks })),
      (e) => setSlots((s) => finishBookmarks(s, key, request, { problem: bookmarksProblem(e) })),
    );
  };
  useEffect(() => {
    for (const key of asked.current.keys()) {
      if (!machines.some((m) => m.key === key && m.status === "open")) asked.current.delete(key);
    }
    for (const m of machines) {
      if (m.status !== "open") continue;
      const previous = asked.current.get(m.key);
      if (previous?.conn === m.conn && previous.bookmarked === m.bookmarked) continue;
      ask(m.key);
    }
  }, [machines]); // eslint-disable-line react-hooks/exhaustive-deps

  const multi = machines.length > 1;
  // A chat deleted since its machine was asked took its bookmarks with it (no bookmark event says so).
  const kept = (m: Machine) => slot(m)?.bookmarks?.flatMap((b) => {
    const room = m.rooms[b.roomId];
    if (m.loadedAt !== null && !room) return [];
    return room && room.name !== b.roomName ? [{ ...b, roomName: room.name }] : [b];
  }) ?? null;
  const all = useMemo(() => allBookmarks(machines.map((m) => ({ key: m.key, name: m.name, bookmarks: kept(m) }))), [machines, slots]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = filter.trim().toLowerCase();
  const shown = q ? all.filter((b) => `${b.text}\n${b.roomName}\n${b.agent ?? ""}`.toLowerCase().includes(q)) : all;
  const loading = machines.some((m) => m.status === "open" && !slot(m)?.bookmarks && !slot(m)?.problem);
  const problems = machines.flatMap((m) => {
    const p = slot(m)?.problem ?? (m.status !== "open" && m.downSince !== null ? "It isn't answering." : null);
    return p ? [{ key: m.key, name: m.name, problem: p, busy: !!slot(m)?.busy }] : [];
  });

  const remove = async (b: FoundBookmark) => {
    const m = useMachines.getState().list.find((x) => x.key === b.machineKey);
    if (!m) return;
    try {
      // Gone already (unsent, or its chat deleted, where this list didn't hear of it): its bookmark went with it.
      const r = await saveBookmark(b.messageId, false, m.conn).catch((e) => {
        if (e instanceof ApiError && e.code === "no_message") return { at: null };
        throw e;
      });
      // A remove can finish after the same message was bookmarked again on another device.
      const store = hubStore(b.machineKey);
      if (!store || store.getState().conn !== m.conn) return;
      const at = store.getState().bookmarked?.[b.messageId];
      if (at !== undefined && at !== b.bookmarkedAt) return;
      setSlots((s) => {
        const current = s[m.key];
        if (current?.conn !== m.conn) return s;
        return { ...s, [m.key]: { ...current, bookmarks: current.bookmarks?.filter((x) => x.messageId !== b.messageId || x.bookmarkedAt !== b.bookmarkedAt) ?? null } };
      });
      if (at !== undefined) store.setState((s) => ({ bookmarked: withBookmark(s.bookmarked, b.messageId, r.at) }));
    } catch (e) {
      useStore.getState().toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <ScreenBar screen="bookmarks" className="topbar">
        <SidebarButton />
        <div className="titles">
          <h1>Bookmarks</h1>
          <div className="sub">Messages you kept, from every chat</div>
        </div>
      </ScreenBar>
      <div className="page">
        <div className="page-inner bookmarks">
          {showBookmarkFilter(all.length, filter) && (
            <label className="bookmarks-filter">
              <Search size={15} aria-hidden="true" />
              <input className="input" type="search" placeholder="Find a bookmark" aria-label="Find a bookmark" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </label>
          )}
          {loading && !all.length && (
            <p className="muted" role="status">
              Loading bookmarks…
            </p>
          )}
          {!loading && !all.length && (
            <div className="empty bookmarks-empty">
              <div>
                <BookmarkIcon size={28} aria-hidden="true" />
                <div className="big">No bookmarks yet</div>
                <p>Tap a message in any chat, then Bookmark, to keep it here.</p>
              </div>
            </div>
          )}
          {q && all.length > 0 && !shown.length && <p className="muted">No bookmark has those words.</p>}
          <ul className="bookmark-list" aria-label="Bookmarks">
            {shown.map((b) => (
              <BookmarkCard key={`${b.machineKey}/${b.messageId}`} b={b} multi={multi} onRemove={() => remove(b)} />
            ))}
          </ul>
          {problems.map((p) => (
            <p key={p.key} className="help bookmarks-problem">
              {multi ? `${p.name}: ` : ""}
              {p.problem}{" "}
              <button className="link-action" disabled={p.busy} onClick={() => (machines.find((m) => m.key === p.key)?.status === "open" ? ask(p.key) : useStore.getState().reconnectNow(p.key))}>
                {p.busy ? "Trying…" : "Try again"}
              </button>
            </p>
          ))}
        </div>
      </div>
    </>
  );
}

/** Longer than this many characters, a bookmark shows its start, and "Show more". */
const SHORT = 420;

function BookmarkCard({ b, multi, onRemove }: { b: FoundBookmark; multi: boolean; onRemove: () => void }) {
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const room = useMachines((m) => m.list.find((x) => x.key === b.machineKey)?.rooms[b.roomId]);
  const provider = room?.chat?.provider;
  // A group chat's agents go by their @handles; a one-agent chat's by its kind of agent, as the chat shows it.
  const who = bookmarkWho(b, provider && !room?.chat?.group ? PROVIDER_INFO[provider].name : null);
  const long = b.text.length > SHORT;
  const text = long && !open ? `${b.text.slice(0, SHORT).trimEnd()}…` : b.text;
  return (
    <li className="card bookmark-card">
      <div className="bookmark-head">
        <MessageSquareText size={14} aria-hidden="true" />
        <span className="bookmark-chat">{room?.name ?? b.roomName}</span>
        {multi && <MachineTag name={b.machineName} />}
        <span className="csb-time">{hitTime(b.createdAt)}</span>
      </div>
      <div className="bookmark-who">{who}</div>
      <div className="bookmark-text">{text}</div>
      {(long || b.cut) && (
        <div className="bookmark-more">
          {long && (
            <button className="link-action" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? "Show less" : "Show more"}
            </button>
          )}
          {b.cut && open && <span className="muted small">The rest is in the chat.</span>}
        </div>
      )}
      <div className="bookmark-actions">
        <button className="link-action" onClick={() => openHit({ machineKey: b.machineKey, roomId: b.roomId, messageId: b.messageId, query: "" })}>
          <MessageSquareText size={12} /> Open in chat
        </button>
        <CopyReply text={b.text} label="Copy message" />
        <button
          className="link-action"
          disabled={removing}
          onClick={async () => {
            setRemoving(true);
            await onRemove();
            setRemoving(false);
          }}
        >
          <BookmarkX size={12} /> {removing ? "Removing…" : "Remove"}
        </button>
      </div>
    </li>
  );
}
