import { PROVIDER_INFO, type ChatProvider, type Member, type Provider } from "@crosstalk/shared";
import type { ChatList, Item, Mark, Row, Tile } from "@crosstalk/shared/native";
import { agoWords, rowStateWords, SECTION_TITLE, type ListSection, type RowFacts } from "../chatList";
import type { ChatIdentity } from "../chatIdentity";
import type { RowPins } from "../views/ChatRow";
import type { PinRow } from "../pins";
import type { Starters, NewChatTarget } from "../newChat";
import type { Machine, View } from "../store";
import { markPath } from "./paths";
import { canNavigate } from "../navigation";
import type { useMessageSearch } from "../useMessageSearch";
import { foundHits, hitTime, hitWho, anyTruncated } from "../search";
import { openHit } from "../views/useFindMessage";
import type { AgentFacts } from "./agents";

export interface ListInput {
  query: string;
  /** What waits in every chat, found by the search or not: its requests, or one for a new reply. The number on the app's icon. */
  waiting: number;
  matches?: ReturnType<typeof useMessageSearch>;
  setQuery(value: string): void;
  starters: Starters;
  create(target: NewChatTarget): void;
  machines: Machine[];
  activate(key: string): void;
  active: string;
  view: View;
  roomId: string | null;
  openRoom(id: string, machine: string): void;
  setView(v: View): void;
  screen: boolean;
  /** The agents of the machine on screen, with their limits. */
  agents: AgentFacts[];
  openAgent(p: ChatProvider): void;
  empty: string;
  sections: { section: ListSection; folded: boolean; fold?: () => void; rows: {
    chat: PinRow; facts: RowFacts; identity: ChatIdentity; group: readonly Pick<Member, "provider" | "handle">[] | null; unread: boolean; options: RowPins;
  }[] }[];
}
export type Actions = Map<string, (value?: string | boolean) => void>;

// Never recycle a control's id when a machine is removed or the order changes.
// Addresses and provider IDs stay in memory on the page, outside the action names.
const actionIds = new Map<string, number>();
const actionId = (key: string) => {
  if (!actionIds.has(key)) actionIds.set(key, actionIds.size + 1);
  return actionIds.get(key)!;
};

// The sidebar owns the sorting, matching, folding, status and pin rules. Here we only
// translate its result and keep callbacks in the page, outside the JSON.
export function describeList(input: ListInput, actions: Actions, compact = false, tile?: (color: string) => Tile): ChatList {
  // Each packet carries its own outlines, so rendering needs no prior revision.
  const outlines: ChatList["outlines"] = compact ? Object.create(null) : undefined;
  function item(act: string, label: string, name: string, run: () => void, extra?: Partial<Item>): Item {
    if (!extra?.off) actions.set(act, run);
    return { act, label, icon: { name }, ...extra };
  }
  /** The picture of an agent, a service or a group, in the colours of the look that's on. */
  function mark(name: string, label: string, color: string, provider?: Provider): Mark {
    const outline = provider && markPath(provider);
    if (outlines && outline) outlines[name] = outline;
    return { name, label, color, ...(tile && { tile: tile(color) }), ...(!compact && outline) };
  }
  const { starters, active, machines, view } = input;
  const start = [...starters.agents, ...starters.yours].map(s =>
    item("new." + actionId(JSON.stringify([active, s.id])), s.title, "plus", () => input.create(s.target), { hint: s.help }));
  if (start.length) start.push(item("new.group", "Group chat", "group", () => input.create({ kind: "group" })));
  else start.push(item("setup", "Set up an agent", "settings", () => input.setView("setup")));
  const foot: Item[] = [];
  function tab(id: View, label: string, icon: string, key?: string) {
    foot.push(item("view." + id, label, icon, () => input.setView(id), { on: view === id, key }));
  }
  tab("rooms", "Chats", "list", "mod+1");
  if (input.screen) tab("screen", "Screen", "screen", "mod+2");
  tab("bookmarks", "Bookmarks", "bookmark", "mod+3");
  tab("terminal", "Terminal", "terminal", "mod+4");
  tab("settings", "Settings", "settings", "mod+,");
  actions.set("search", value => { if (typeof value === "string") input.setQuery(value.slice(0, 1000)); });
  const list: ChatList = {
    t: "list", rev: 0, outlines, new: start, foot, empty: input.empty,
    search: { act: "search", label: "Search chats", value: input.query },
    machines: machines.map(m => item("machine." + actionId(m.key), m.name, "computer", () => { if (canNavigate()) input.activate(m.key); }, { on: active === m.key })),
    ...(!input.query.trim() && { agents: input.agents.map(({ provider, ...facts }) => {
      const act = "agent." + provider;
      actions.set(act, () => input.openAgent(provider));
      return { ...facts, act, mark: mark(provider, facts.title, PROVIDER_INFO[provider].color, provider) };
    }) }),
    sections: input.sections.map(({ section, folded, fold, rows }) => {
      const act = fold ? "fold." + section : "";
      if (fold) actions.set(act, fold);
      return {
        id: section, title: SECTION_TITLE[section], count: rows.length, folded, act,
        rows: rows.map(({ chat: { room, machine }, facts, identity, group, unread, options }): Row => {
          const id = actionId(machine.key) + "." + room.id;
          const selected = view === "room" && input.roomId === room.id && machine.key === active;
          const open = "open." + id;
          actions.set(open, () => input.openRoom(room.id, machine.key));
          const pin = item("pin." + id, options.pinned ? "Unpin" : "Pin", "pin",
            options.pinned ? options.onUnpin : options.onPin, { off: options.busy });
          const menu = [pin];
          const place = options.place;
          if (place) for (const diff of [-1, 1]) {
            const next = place.index + diff;
            if (next >= 0 && next < place.count) menu.push(item("move." + diff + "." + id,
              diff < 0 ? "Move up" : "Move down", diff < 0 ? "up" : "down", () => options.onMove(next), { off: options.busy }));
          }
          const picture = facts.who ? mark("group", facts.who, "#888888") : mark(identity.provider, identity.name, identity.color, identity.provider);
          // A group's picture is its first two agents', as the page stacks them.
          const marks = group?.slice(0, 2).map((m) => mark(m.provider, "@" + m.handle, PROVIDER_INFO[m.provider].color, m.provider));
          const words = rowStateWords(facts);
          const state = facts.state;
          return {
            id, room: room.id, machine: machine.key, title: room.name, act: open, selected, unread, pinned: options.pinned,
            mark: picture, ...(marks && marks.length > 1 && { marks }),
            line: machines.length > 1 ? words + " · " + machine.name : words, time: agoWords(room.updatedAt),
            stateWords: words, count: facts.requests?.count ?? 0,
            since: (state === "needs" ? facts.requests?.newest : state === "busy" ? facts.workingSince : null) ?? undefined,
            state: state === "needs" ? "waiting" : state === "waiting" ? "queued" : state === "error" ? "error" : state ? "working" : "idle",
            menu, swipe: { start: [pin], end: menu.slice(1) },
          };
        }),
      };
    }),
  };
  if (input.matches) {
    const { machines: results, retry, searching } = input.matches;
    const rows: Row[] = [];
    function match(act: string, title: string, line: string, time: string, run: () => void) {
      actions.set(act, run);
      // Snippets belong to this search only. Omit the room destination so the
      // results never become shortcuts, offline chat previews or widget entries.
      rows.push({ id: act, act, title, line, time, state: "idle", stateWords: "Search result",
        selected: false, unread: false, count: 0, pinned: false, menu: [], swipe: {start: [], end: []} });
    }
    for (const hit of foundHits(results)) {
      const id = "hit." + actionId(hit.machineKey) + "." + hit.messageId;
      const name = machines.length > 1 ? hit.roomName + " · " + hit.machineName : hit.roomName;
      match(id, name, hitWho(hit) + ": " + hit.snippet, hitTime(hit.createdAt), () => openHit(hit));
    }
    for (const m of results) if (m.problem) {
      match("retry." + actionId(m.key), m.name, m.problem, m.busy ? "Trying…" : "Try again", () => { if (!m.busy) retry(m.key); });
    }
    const title = searching ? "Searching messages…" : anyTruncated(results) ? "In messages · Type more to narrow the search" : "In messages";
    if (rows.length) list.sections.push({id:"messages", title, act:"", folded:false, rows});
    else list.empty = searching ? title : "No chats or messages match.";
  }
  return list;
}
