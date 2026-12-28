// What the chat list works out about a chat from what the hub knows: whether there's a reply you haven't read, what its
// agent is doing, and what waits for you. Pure, and shared: the web app's list and the hub (for an Apple Watch, which
// has no page: hub/src/watch.ts) go by the same rules.

import { helperAtWork, slugHandle, type Approval, type BackgroundTask, type Member, type Room } from "./protocol";

/** The last `parts` parts of a folder ("Crosstalk-main/Crosstalk"): what the folder is known by. */
export function folderTail(cwd: string, parts = 2): string {
  return cwd.replace(/\/+$/, "").split("/").filter(Boolean).slice(-parts).join("/");
}

/** A folder's own name ("Crosstalk" for /Users/me/Crosstalk). */
export function folderName(cwd: string): string {
  return folderTail(cwd, 1) || cwd;
}

/**
 * A chat with a reply you haven't read, on any device: its last reply ended after you last read it. A hub that doesn't
 * say when replies end (no lastReplyAt) never marks one.
 */
export function isUnread(room: Pick<Room, "lastReplyAt" | "readAt">): boolean {
  return typeof room.lastReplyAt === "number" && room.lastReplyAt > (room.readAt ?? 0);
}

/**
 * What a chat's row says about its agent: it needs you, it's working, it's waiting for a usage limit to reset (it
 * carries on by itself), it stopped with an error, or its reply ended and only its helpers still work.
 */
export type RowState = "needs" | "busy" | "waiting" | "error" | "helpers";

const WORKING = ["thinking", "working", "queued"];

/**
 * Each chat's row state on one machine, by room id (chats with nothing to say are left out). `tasks`: each agent's
 * background work, which is all that says a chat still works once its reply has ended.
 */
export function rowStates(members: Record<string, Member>, approvals: Record<string, Approval>, tasks: Record<string, BackgroundTask[]> = {}): Map<string, RowState> {
  const out = new Map<string, RowState>();
  const rank: Record<RowState, number> = { needs: 5, busy: 4, waiting: 3, error: 2, helpers: 1 };
  const put = (roomId: string, state: RowState) => {
    const cur = out.get(roomId);
    if (!cur || rank[state] > rank[cur]) out.set(roomId, state);
  };
  for (const m of Object.values(members)) {
    if (m.status === "approval") put(m.roomId, "needs");
    else if (WORKING.includes(m.status)) put(m.roomId, "busy");
    else if (m.status === "waiting") put(m.roomId, "waiting");
    else if (m.status === "error") put(m.roomId, "error");
    if (tasks[m.id]?.some(helperAtWork)) put(m.roomId, "helpers");
  }
  for (const a of Object.values(approvals)) if (a.status === "pending") put(a.roomId, "needs");
  return out;
}

/** The requests waiting in one chat: how many, how many of them are questions, and when the newest was asked. */
export interface RowRequests {
  count: number;
  questions: number;
  newest: number | null;
}

/**
 * Each chat's waiting requests on one machine, by room id. An agent that says it waits for you without a request this
 * device knows of (it comes a moment later, or the hub is an older one) counts as one: its status says whether it asks.
 */
export function requestsByRoom(members: Record<string, Member>, approvals: Record<string, Approval>): Map<string, RowRequests> {
  const out = new Map<string, RowRequests>();
  for (const a of Object.values(approvals)) {
    if (a.status !== "pending") continue;
    const cur = out.get(a.roomId) ?? { count: 0, questions: 0, newest: null };
    out.set(a.roomId, { count: cur.count + 1, questions: cur.questions + (a.kind === "question" ? 1 : 0), newest: Math.max(cur.newest ?? 0, a.createdAt) });
  }
  for (const m of Object.values(members)) {
    if (m.status !== "approval" || out.has(m.roomId)) continue;
    out.set(m.roomId, { count: 1, questions: m.statusDetail?.trim().startsWith("Asks:") ? 1 : 0, newest: null });
  }
  return out;
}

/** Whether a chat's folder only repeats its name: the folder a new chat gets is its name as a folder name ("fix-login", or "fix-login-2" when that's taken). */
export function folderRepeatsName(name: string, cwd: string): boolean {
  const folder = folderName(cwd).toLowerCase();
  const slug = slugHandle(name);
  return folder === slug || (folder.startsWith(`${slug}-`) && /^\d+$/.test(folder.slice(slug.length + 1)));
}
