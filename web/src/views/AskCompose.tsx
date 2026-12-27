// Ask others in the message box: the @ popup, the chips and notices above the box, and "Send to the chat" putting a quote in it.
// What Send does with a draft that names someone is decided by `sendPlan` (asks.ts) and done by `deliver` (send.ts).

import { useEffect, useMemo, useRef } from "react";
import { X } from "lucide-react";
import type { AgentAccount, AskChoice, Member } from "@crosstalk/shared";
import { fetchAskList, loadAskList, useAskList } from "../askApi";
import { askBadges, askChipNote, askOnlyLine, askTargetKey, chipText, isOwnAgent, mayName, mentionCandidates, mentionedChoices, ownAgent } from "../asks";
import { ProviderAvatar } from "../ui";

/** What the message box says while the draft names someone (or an @ is being typed) and who can be asked couldn't be looked up. */
export interface AskListHint {
  /** Why, in plain words. */
  why: string;
  /** Another look is under way. */
  busy: boolean;
}

/**
 * The message box's side of Ask others, for a chat (`id`: its draftId): who can be asked (loaded when an @ is typed, not before), the
 * popup's rows for what's typed after the @ (`query`, null when no @ is being typed), and the chips: who the draft
 * names. The chat's own agent is never offered or taken for a mention. `state` is where the list is: here, on its way,
 * or couldn't be had (then `hint` says why, and `retry` looks again).
 */
export function useAskCompose(id: string, enabled: boolean, member: Member | undefined, accounts: Record<string, AgentAccount>, text: string, query: string | null) {
  const { choices, failure, busy, at } = useAskList(id);
  // A draft that already names someone (kept from before) needs the list too, before an @ is typed again.
  const hasAt = enabled && text.includes("@");
  const stale = at === 0;
  useEffect(() => {
    if (hasAt) loadAskList(id);
  }, [hasAt, stale, id]);
  const own = useMemo(() => (member ? ownAgent(member) : null), [member]);
  const usable = useMemo(() => (choices ?? []).filter((c) => !isOwnAgent(c.target, own)), [choices, own]);
  const rows = useMemo(() => (query === null ? [] : mentionCandidates(usable, query, own)), [usable, query, own]);
  const chips = useMemo(() => (usable.length ? mentionedChoices(text, usable) : []), [text, usable]);
  const typed = useMemo(() => hasAt && mayName(text, accounts), [hasAt, text, accounts]);
  const state: "ready" | "loading" | "failed" = choices !== null ? "ready" : failure !== null ? "failed" : "loading";
  const hint: AskListHint | null = enabled && choices === null && failure !== null && (typed || query !== null) ? { why: failure, busy } : null;
  return { load: () => loadAskList(id), retry: () => void fetchAskList(id), rows, chips, usable, typed, state, hint };
}

/**
 * The @ popup in a chat: who can be asked (greyed, with why, when someone can't). `index` counts the rows that can (they
 * come first). `id`: the listbox's, which the message box points into; the row that can be picked at `index` is `${id}-${index}`.
 */
export function AskMentionPop({ id, rows, index, onPick }: { id?: string; rows: AskChoice[]; index: number; onPick: (handle: string) => void }) {
  return (
    <div className="mention-pop ask-pop" role="listbox" id={id} aria-label="Ask someone else">
      {rows.map((c, i) =>
        c.available ? (
          <button key={askTargetKey(c.target)} id={id ? `${id}-${i}` : undefined} type="button" className={i === index ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(c.handle)} role="option" aria-selected={i === index}>
            <ProviderAvatar provider={c.target.provider} size="sm" />
            <span className="ask-pop-name">
              <strong>@{c.handle}</strong> <span className="muted small">{c.label}</span>
            </span>
            <span className={`ask-badge ${askBadges(c).kind}`}>{askBadges(c).cost}</span>
          </button>
        ) : (
          <div key={askTargetKey(c.target)} className="ask-pop-off" role="option" aria-disabled="true" aria-selected="false">
            <ProviderAvatar provider={c.target.provider} size="sm" />
            <span className="ask-pop-name">
              <strong>@{c.handle}</strong> <span className="muted small">{c.label}</span>
              <span className="ask-why">{c.why ?? "Not available right now"}</span>
            </span>
          </div>
        ),
      )}
    </div>
  );
}

/** A notice above the box: what's wrong in plain words, and the buttons that get out of it. */
export interface AskNotice {
  text: string;
  actions: { label: string; run: () => void; busy?: boolean }[];
}

/**
 * Above the box: "Codex will chime in ×" for each one the draft names (× takes its @name out of the draft), and in the
 * same row, under them, that only they answer and the chat's own agent won't see the draft, then where the chat goes
 * (the sheet's footer says it too, every time); and a notice when Send won't do it (or who can be asked couldn't be
 * looked up), with its way out. A new `noticeKey` shows the notice again (a tap on Send that it blocked).
 */
export function AskChips({ chips, ownName, notice, noticeKey, onRemove }: { chips: AskChoice[]; ownName: string | null; notice: AskNotice | null; noticeKey: number; onRemove: (c: AskChoice) => void }) {
  const only = askOnlyLine(chips, ownName);
  const note = askChipNote(chips);
  return (
    <>
      {chips.length > 0 && (
        <div className="ask-chips" role="group" aria-label="Others who will chime in">
          {chips.map((c) => (
            <span key={askTargetKey(c.target)} className={`ask-chip${c.available ? "" : " off"}`}>
              <span className="ask-chip-text">{chipText(c)}</span>
              {c.available && c.paid !== "no" && !c.local && <span className={`ask-badge ${askBadges(c).kind}`}>{askBadges(c).cost}</span>}
              <button type="button" className="ask-chip-x" aria-label={`Don't ask ${c.label}`} onClick={() => onRemove(c)}>
                <X size={16} aria-hidden="true" />
              </button>
            </span>
          ))}
          {only && <p className="ask-chips-only">{only}</p>}
          {note && <p className="ask-chips-note">{note}</p>}
        </div>
      )}
      {notice && (
        <div className="ask-check" role="alert" key={noticeKey}>
          <span>{notice.text}</span>
          <div className="ask-check-actions">
            {notice.actions.map((a) => (
              <button key={a.label} type="button" className="btn small" disabled={a.busy} onClick={a.run}>
                {a.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

// ---- "Send to the chat" ------------------------------------------------------------------------------------------

const COMPOSE = "crosstalk:compose";

/** An answer's card puts a quote in this chat's message box (the box adds it to what's written; see useQuoteInsert). */
export function composeQuote(roomId: string, quote: string) {
  window.dispatchEvent(new CustomEvent(COMPOSE, { detail: { roomId, quote } }));
}

/** The message box listens for quotes from the cards of its own chat. */
export function useQuoteInsert(roomId: string, insert: (quote: string) => void) {
  const latest = useRef(insert);
  latest.current = insert;
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ roomId: string; quote: string }>).detail;
      if (d.roomId === roomId) latest.current(d.quote);
    };
    window.addEventListener(COMPOSE, on);
    return () => window.removeEventListener(COMPOSE, on);
  }, [roomId]);
}
