import type { BackupStatus } from "@crosstalk/shared";
import { timeAgo } from "../ui";

/** Settings → Storage: when the owner's own backup last ran, what's wrong with it if anything, and running it now. */
export function BackupCard({ backup, onRun }: { backup: BackupStatus; onRun: () => void }) {
  const ago = (at: number | null) => (at ? timeAgo(at) : "Not yet");
  const trouble = backup.state === "failed" || backup.state === "no-disk";
  return (
    <section className="card" aria-label="Backup">
      <div className="row" style={{ alignItems: "center", gap: 8 }}>
        <div style={{ fontWeight: 600, flex: 1 }}>Backup</div>
        {backup.late ? <span className="pill red">Out of date</span> : trouble ? <span className="pill orange">Needs a look</span> : null}
      </div>
      <div className="storage-line">
        <span>Your chats</span>
        <span className="muted">{ago(backup.chatsAt)}</span>
      </div>
      <div className="storage-line">
        <span>Files, sign-ins and settings</span>
        <span className="muted">{ago(backup.everythingAt)}</span>
      </div>
      {trouble && backup.words && <p className="help" role="alert">{backup.words}</p>}
      <div className="storage-foot">
        <button className="btn small" onClick={onRun} disabled={backup.running}>
          {backup.running ? "Backing up…" : "Back up now"}
        </button>
      </div>
    </section>
  );
}
