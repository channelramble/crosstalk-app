import { useEffect, useState } from "react";
import { CheckCircle2, ChevronRight, CircleAlert, FilePen, Lightbulb, ListChecks, Loader2, Terminal, Wrench, Info } from "lucide-react";
import type { Activity, ActivityKind } from "@crosstalk/shared";
import { useStore } from "../store";
import { EntranceScope, useEntrance, useQuietSince } from "../motion";
import { useDrawnCount } from "../drawInParts";

const ICON: Record<ActivityKind, React.ComponentType<{ size?: number }>> = {
  command: Terminal,
  file_change: FilePen,
  tool: Wrench,
  thinking: Lightbulb,
  plan: ListChecks,
  notice: Info,
};

function summary(acts: Activity[]): string {
  const n = (k: ActivityKind) => acts.filter((a) => a.kind === k).length;
  const parts: string[] = [];
  const cmd = n("command");
  const files = n("file_change");
  const tools = n("tool");
  if (cmd) parts.push(`${cmd} command${cmd > 1 ? "s" : ""}`);
  if (files) parts.push(`${files} file change${files > 1 ? "s" : ""}`);
  if (tools) parts.push(`${tools} tool call${tools > 1 ? "s" : ""}`);
  if (!parts.length) parts.push(`${acts.length} step${acts.length > 1 ? "s" : ""}`);
  return parts.join(" · ");
}

/**
 * A reply's steps: one line that says what was done (or, while it works, what it's doing now), which opens into the
 * list. `startOpen`: for the place someone opened to see the steps (the Working panel's "View steps").
 */
export function ActivityBlock({ activities, live, statusUnknown = false, thinking = false, startOpen = false }: { activities: Activity[]; live: boolean; statusUnknown?: boolean; thinking?: boolean; startOpen?: boolean }) {
  const running = activities.filter((a) => a.status === "running" && (a.kind !== "thinking" || thinking));
  const unconfirmed = activities.some((a) => a.status === "running");
  const errors = activities.filter((a) => a.status === "error").length;
  const current = running[running.length - 1];
  // Folded unless it's opened by hand, a working reply's too: its line says the step it's on, and the chat stays the
  // conversation instead of filling with commands. (It used to open a short list by itself while the reply worked,
  // which then stayed open however long it grew.) Opened or closed by hand it stays that way while the chat is on
  // screen, since the attribute is never set from here again; a chat that's opened afresh (ChatScreen is drawn anew
  // for each one) starts with every list folded.
  // Motion (motion-chat.css): a list that shows up on a chat that's up fades in, and so does a step that comes in while
  // it's on screen; opened by hand, its steps fade in as it opens; its chevron turns. Its words never move.
  const fresh = useEntrance() ? " m-fresh" : "";
  const [tapped, setTapped] = useState(false);
  // Its steps are drawn once it's opened, and stay from then on (one opened in it stays open). A folded list is its line
  // alone: a long chat holds thousands of steps, which made up nearly all of the page and most of the wait when it opened.
  const [drawn, setDrawn] = useState(startOpen);
  return (
    <details className={`activity${fresh}${tapped ? " m-tapped" : ""}`} open={startOpen ? true : undefined} onToggle={(e) => e.currentTarget.open && setDrawn(true)}>
      {/* On the tap itself, before it opens: it never shows empty for a frame (the toggle event comes a moment after). */}
      <summary onClick={() => (setTapped(true), setDrawn(true))}>
        {live && running.length ? <Loader2 size={13} className="spin" /> : errors ? <CircleAlert size={13} color="var(--red)" /> : unconfirmed ? <Info size={13} /> : <CheckCircle2 size={13} color="var(--green)" />}
        <span className="activity-said">
          {live && current ? current.title : summary(activities)}
          {!live && unconfirmed ? statusUnknown ? " · status unknown" : " · outcome not reported" : ""}
        </span>
        {errors > 0 && <span className="activity-failed">{errors} failed</span>}
        <ChevronRight size={13} className="activity-chevron" />
      </summary>
      {drawn && <Steps activities={activities} live={live} statusUnknown={statusUnknown} thinking={thinking} />}
    </details>
  );
}

/** More than a screenful: a list of a thousand shows as quickly as one of ten, and the rest of it comes in below. */
const FIRST_STEPS = 60;

function Steps({ activities, live, statusUnknown, thinking }: { activities: Activity[]; live: boolean; statusUnknown: boolean; thinking: boolean }) {
  const count = useDrawnCount(activities.length, FIRST_STEPS);
  const quietSince = useQuietSince(count < Infinity);
  return (
    <EntranceScope since={quietSince}>
      {activities.slice(0, count).map((a) => (
        <ActivityRow key={a.id} a={a} live={live && (a.kind !== "thinking" || thinking)} statusUnknown={statusUnknown} />
      ))}
    </EntranceScope>
  );
}

function ActivityRow({ a, live, statusUnknown }: { a: Activity; live: boolean; statusUnknown: boolean }) {
  const Icon = ICON[a.kind] ?? Info;
  const [open, setOpen] = useState(false);
  const fresh = useEntrance() ? " m-fresh" : "";
  return (
    <details className={`act-row${fresh}`} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {a.status === "running" && live ? <Loader2 size={13} className="spin" /> : a.status === "error" ? <CircleAlert size={13} color="var(--red)" /> : <Icon size={13} />}
        <span className="t">{a.title}</span>
        {a.status === "running" && !live && <span className="muted tiny" style={{ maxWidth: "45%" }}>{statusUnknown ? "Last reported running" : "Outcome not reported"}</span>}
      </summary>
      {open && <StepDetail a={a} />}
    </details>
  );
}

/** An opened step's detail. A long one arrives as its start: the rest loads now, and the start shows meanwhile. */
export function StepDetail({ a }: { a: Activity }) {
  const loadActivity = useStore((s) => s.loadActivity);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const partial = a.detailLength !== undefined;
  useEffect(() => {
    if (!partial) return;
    let current = true;
    setFailed(null);
    loadActivity(a.roomId, a.id).catch((e) => current && setFailed(e instanceof Error ? e.message : String(e)));
    return () => {
      current = false;
    };
  }, [partial, a.roomId, a.id, attempt, loadActivity]);
  return (
    <>
      {a.detail ? <pre>{a.kind === "file_change" ? <Diff text={a.detail} /> : a.detail}{partial && "…"}</pre> : <pre className="muted">{partial ? "Loading…" : "No output."}</pre>}
      {partial && (failed ? (
        <p className="step-more" role="alert">
          Couldn't load the rest. {failed}{" "}
          <button className="link-action" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </p>
      ) : (
        <p className="step-more muted" role="status">Loading the rest…</p>
      ))}
    </>
  );
}

export function Diff({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((l, i) => (
        <div key={i} className={/^\+(?!\+\+)/.test(l) ? "diff-add" : /^-(?!--)/.test(l) ? "diff-del" : undefined}>
          {l || " "}
        </div>
      ))}
    </>
  );
}
