// Under a message that waits for Claude Duet: why, and what makes it go on. It shows after a moment: a Duet that's
// listening takes the message at once.
import { useEffect, useState } from "react";
import { Clock, Copy, ExternalLink } from "lucide-react";
import { DUET_URL, DUET_WAKE } from "@crosstalk/shared";
import { duetWait } from "../duet";
import { showInSettings } from "../navigation";
import { useStore } from "../store";
import { copyText } from "../ui";

const AFTER_MS = 3000;

export function DuetWaiting({ since }: { since: number | null | undefined }) {
  const duet = useStore((s) => s.duet);
  const loadDuet = useStore((s) => s.loadDuet);
  const toast = useStore((s) => s.toast);
  const setView = useStore((s) => s.setView);
  const [late, setLate] = useState(() => !!since && Date.now() - since > AFTER_MS);
  useEffect(() => {
    void loadDuet().catch(() => {});
    const timer = setTimeout(() => setLate(true), AFTER_MS);
    return () => clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!late) return null;
  const { text, note, way } = duetWait(duet);
  return (
    <div className="duet-wait m-drop" role="status">
      <Clock size={14} aria-hidden="true" />
      <span className="send-now-text">
        <span>{text}</span>
        {note && <span className="send-now-note">{note}</span>}
      </span>
      {way === "wake" && (
        <span className="duet-wait-actions">
          <button className="btn small" onClick={() => void copyText(DUET_WAKE).then((ok) => toast(ok ? "info" : "error", ok ? `Copied “${DUET_WAKE}”.` : "Couldn't copy to the clipboard."))}>
            <Copy size={13} aria-hidden /> Copy
          </button>
          <a className="btn small primary" href={DUET_URL} target="_blank" rel="noreferrer">
            <ExternalLink size={13} aria-hidden /> Open Duet
          </a>
        </span>
      )}
      {way === "settings" && (
        <span className="duet-wait-actions">
          <button className="btn small primary" onClick={() => (showInSettings("agent-duet"), setView("settings"))}>
            Open Settings
          </button>
        </span>
      )}
    </div>
  );
}
