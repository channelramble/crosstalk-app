// "Hide from other models", under a message with its other actions: only the model it was said to (or that wrote it) keeps
// it. It's for you alone from then on: any other model that answers in the chat isn't told of it (hub/src/hide.ts).

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import type { HideResult, Message } from "@crosstalk/shared";
import { api } from "../api";
import { hiddenWords, withHideResult } from "../hidden";
import { hubStore, useStore } from "../store";

/** Hides a message or an answer from the chat's other models, or shows it to them again. Nothing on a machine that can't. */
export function HideButton({ message: m }: { message: Message }) {
  const can = useStore((s) => !!s.hub?.hides);
  const [saving, setSaving] = useState(false);
  if (!can || m.status === "streaming") return null;
  const hide = !m.hiddenAt;
  const save = async () => {
    if (saving) return;
    setSaving(true);
    const { active, toast } = useStore.getState();
    const store = hubStore(active);
    const before = store?.getState().roomData[m.roomId]?.messages ?? [];
    try {
      const done = await api<HideResult>("POST", `/api/messages/${m.id}/hide`, { hidden: hide });
      if (!store || hubStore(active) !== store) return;
      store.setState((s) => {
        const here = s.roomData[m.roomId];
        if (!here) return s;
        const messages = withHideResult(before, here.messages, done.messages);
        return messages === here.messages ? s : { roomData: { ...s.roomData, [m.roomId]: { ...here, messages } } };
      });
      // A newer change may also have made the old confirmation misleading.
      const current = store.getState().roomData[m.roomId]?.messages;
      if (current) {
        const ids = new Set(done.messages.map((x) => x.id));
        if (current.some((x) => ids.has(x.id) && !!x.hiddenAt !== hide)) {
          toast("warn", "That was changed again meanwhile. A hidden message says so below it.");
          return;
        }
      }
      const said = hiddenWords(m, done, hide);
      toast(said.level, said.text);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const keeps = m.authorKind === "agent" ? "Only the model that wrote it keeps it" : "Only whoever it was sent to keeps it";
  return (
    // aria-disabled while it saves, so the keyboard keeps its place. On a phone it reads just "Hide": in full it would
    // take a row of its own above a long reply.
    <button type="button" className="link-action" aria-disabled={saving || undefined} onClick={save} aria-label={hide ? "Hide from other models" : "Show to other models"} title={hide ? keeps : "Every model that answers here may read it again"}>
      {hide ? <EyeOff size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
      <span>
        {hide ? "Hide" : "Show"}
        <span className="hide-whom">{hide ? " from other models" : " to other models"}</span>
      </span>
    </button>
  );
}

/** Under a message that's hidden: that it is, always in view. */
export function HiddenLine({ message: m }: { message: Message }) {
  if (!m.hiddenAt) return null;
  return (
    <div className={`msg-hidden${m.authorKind === "agent" ? " of-agent" : ""}`}>
      <EyeOff size={12} aria-hidden="true" /> Hidden from other models
    </div>
  );
}
