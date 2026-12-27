import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, FileDown, Folder, Image as ImageIcon } from "lucide-react";
import { native } from "../nativeHost";
import { api, attachmentBlob, folderFileBlob, projectFileBlob } from "../api";
export { projectPath } from "../links";
import { ATTACHMENT_URL, FOLDER_URL } from "../links";
import { useStore } from "../store";

export const isAttachmentUrl = (url?: string) => !!url && ATTACHMENT_URL.test(url);

const IMAGE_NAME = /\.(png|jpe?g|gif|webp|avif|heic|heif)$/i;
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", heic: "image/heic", heif: "image/heif" };

/** Whether a file path or URL names an image the chat can preview. */
export const isImageName = (name?: string | null) => !!name && IMAGE_NAME.test(name);

export const isFolderUrl = (url?: string) => !!url && FOLDER_URL.test(url);

const projectUrl = (room: string, path: string) => `/api/rooms/${encodeURIComponent(room)}/files?path=${encodeURIComponent(path)}`;
function NativeFileActions({ url, name }: { url: string; name: string }) {
  if (!native?.host.can.includes("save")) return null;
  const actions = ["preview", "share"] as const;
  return <>{actions.filter(t => native?.host.can.includes(t) && (t !== "preview" || native.previews(name))).map(t =>
    <button className="attachment-download" key={t} onClick={() => native?.file(t,url,name)}>
      {t === "preview" ? "Preview" : "Share"}
    </button>)}</>;
}

/** A picture tapped inside an app: its own preview, or a copy to open elsewhere when that kind can't be shown there. */
const appOpens = (url: string, name: string) => !!native && (native.file("preview", url, name) || native.file("save", url, name));

// A file can be very large, so neither playback nor a copy starts until the
// user asks. A temporary blob keeps authorization out of media and image URLs.
function NativeMedia({ url, name, image }: { url: string; name: string; image?: string | null }) {
  const video = /\.(mp4|m4v|mov|webm)$/i.test(name);
  const audio = /\.(ogg|wav|mp3|aac|flac|m4a|opus)$/i.test(name);
  const [source, setSource] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [play, setPlay] = useState(false);
  const problem = () => useStore.getState().toast("error", "Can't play this file here. Save it and open it in a media player.");
  useEffect(() => {
    if (!play || !video && !audio) return;
    const ctl = new AbortController();
    let object: string | undefined;
    setBusy(true);
    attachmentBlob(url, ctl.signal).then(blob => {
      if (!ctl.signal.aborted) {
        object = URL.createObjectURL(blob);
        setSource(object);
      }
    }).catch(() => { if (!ctl.signal.aborted) { setPlay(false); problem(); } }).finally(() => { if (!ctl.signal.aborted) setBusy(false); });
    return () => { ctl.abort(); if (object) URL.revokeObjectURL(object); };
  }, [play, url, video, audio]);
  async function copy() {
    if (!image) return;
    try {
      const png = async () => {
        const pic = new Image();
        pic.src = image;
        await pic.decode();
        const canvas = document.createElement("canvas");
        canvas.width = pic.naturalWidth;
        canvas.height = pic.naturalHeight;
        const context = canvas.getContext("2d");
        if (!context) throw Error();
        context.drawImage(pic,0,0);
        return new Promise<Blob>((ok,fail) => canvas.toBlob(b => b ? ok(b) : fail(), "image/png"));
      };
      await navigator.clipboard.write([new ClipboardItem({"image/png": png()})]);
      useStore.getState().toast("info","Picture copied.");
    } catch { useStore.getState().toast("warn","Can't copy this picture here. Save it or use Share."); }
  }
  if (image && typeof navigator.clipboard?.write === "function" && typeof ClipboardItem !== "undefined")
    return <button className="attachment-download" onClick={copy}>Copy picture</button>;
  if (!audio && !video) return null;
  if (!source) return <button className="attachment-download" disabled={busy} onClick={() => setPlay(true)}>{busy ? "Opening…" : video ? "Open video" : "Open audio"}</button>;
  const Player = video ? "video" : "audio";
  return <Player aria-label={name} controls playsInline preload="metadata" style={{maxWidth:"100%"}} src={source} onError={problem}/>;
}

function saveBlob(blob: Blob, name: string) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl; link.download = name; link.hidden = true;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}

function size(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** An uploaded folder in a message: tap to list its files, tap a file to download it. */
export function FolderAttachment({ url, children }: { url: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<{ files: { path: string; size: number }[]; total: number } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const load = async (offset: number) => {
    setLoading(true);
    try {
      const page = await api<{ files: { path: string; size: number }[]; total: number }>("GET", `${url}?offset=${offset}`);
      // An answer that isn't a list of files (the address led somewhere else) is a failure, not something to draw.
      if (!page || !Array.isArray(page.files)) throw new Error("That isn't a folder of this chat.");
      setListing((cur) => ({ files: [...(offset ? cur?.files ?? [] : []), ...page.files], total: Number(page.total) || page.files.length }));
      setError("");
      setFailedAt(null);
    } catch (e) {
      // Keep whatever is already listed; remember which page failed so it can be retried.
      setError(e instanceof Error ? e.message : String(e));
      setFailedAt(offset);
    } finally {
      setLoading(false);
    }
  };
  const toggle = () => {
    setOpen(!open);
    if (!open && !listing && !loading) void load(0);
  };
  const openFile = async (rel: string) => {
    if (native?.file("save", url + "?file=" + encodeURIComponent(rel), rel.split("/").pop()!)) return;
    try { saveBlob(await folderFileBlob(url, rel), rel.split("/").pop()!); }
    catch (e) { useStore.getState().toast("error", e instanceof Error ? e.message : String(e)); }
  };
  return (
    <span className="chat-attachment chat-folder">
      <button className="attachment-download" onClick={toggle} aria-expanded={open}>
        <Folder size={16} /> {children}
        <ChevronDown size={14} style={{ transform: open ? "rotate(180deg)" : undefined }} aria-hidden="true" />
      </button>
      {open && (
        <span className="chat-folder-files">
          {!listing ? (
            error ? null : <span className="tiny">Loading…</span>
          ) : (
            <>
              {listing.files.map((f) => (
                <button key={f.path} className="chat-folder-file" onClick={() => openFile(f.path)} title={`Download ${f.path}`}>
                  <span>{f.path}</span>
                  <span className="muted">{size(f.size)}</span>
                </button>
              ))}
              {listing.total > listing.files.length && failedAt === null && (
                <button className="btn small ghost" onClick={() => load(listing.files.length)} disabled={loading}>
                  {loading ? "Loading…" : `Show ${Math.min(1000, listing.total - listing.files.length).toLocaleString()} more of ${(listing.total - listing.files.length).toLocaleString()} remaining`}
                </button>
              )}
            </>
          )}
          {error && failedAt !== null && (
            <span className="row" style={{ gap: 8, alignItems: "center" }}>
              <span className="tiny" style={{ color: "var(--red)" }}>{error}</span>
              <button className="btn small" onClick={() => load(failedAt)} disabled={loading}>{loading ? "Retrying…" : "Retry"}</button>
            </span>
          )}
        </span>
      )}
    </span>
  );
}

/** A download link to a file in the room's project folder, fetched with the device's token. */
export function ProjectFileLink({ roomId, path, children }: { roomId: string; path: string; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const download = async () => {
    if (busy) return;
    setBusy(true);
    if (native?.file("save", projectUrl(roomId,path), path.split("/").pop() || "download")) { setBusy(false); return; }
    try { saveBlob(await projectFileBlob(roomId, path), path.split("/").pop() || "download"); }
    catch (e) { useStore.getState().toast("error", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <><button className="attachment-download project-file-link" onClick={download} disabled={busy} title={`Download ${path}`}>
      <FileDown size={15} /> {busy ? "Downloading…" : children}
    </button>
    {native && <NativeFileActions url={projectUrl(roomId,path)} name={path.split("/").pop() || "download"} />}</>
  );
}

/**
 * An image from the room's project folder, previewed in the message (fetched with the device's token), with a
 * download button. If it can't be fetched (moved, or outside the folder) only the button shows.
 */
export function ProjectImage({ roomId, path, children, large }: { roomId: string; path: string; children: ReactNode; large?: boolean }) {
  const [preview, setPreview] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const name = path.split("/").pop() || "image";
  useEffect(() => {
    setPreview(null);
    setFailed(false);
    const ctl = new AbortController();
    let objectUrl: string | undefined;
    projectFileBlob(roomId, path, ctl.signal)
      .then((blob) => {
        if (ctl.signal.aborted) return;
        // The hub sends project files as downloads; label it as the image it is so every browser shows it.
        objectUrl = URL.createObjectURL(new Blob([blob], { type: IMAGE_TYPES[name.split(".").pop()!.toLowerCase()] ?? "" }));
        setPreview(objectUrl);
      })
      .catch(() => { if (!ctl.signal.aborted) setFailed(true); });
    return () => { ctl.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [roomId, path, name]);
  return (
    <span className={`chat-attachment ${large ? "large" : ""}`}>
      {preview && !failed && <a href={preview} onClick={e => { if (appOpens(projectUrl(roomId,path), name)) e.preventDefault(); }} target="_blank" rel="noopener noreferrer" aria-label={`View ${name}`}><img src={preview} alt={name} loading="lazy" onError={() => setFailed(true)} /></a>}
      {native && preview && <NativeMedia url={preview} name={name} image={preview} />}
      <ProjectFileLink roomId={roomId} path={path}>{children}</ProjectFileLink>
    </span>
  );
}

export function Attachment({ url, children, large }: { url: string; children: ReactNode; large?: boolean }) {
  const image = /\.(png|jpe?g|gif|webp|avif|heic|heif)$/i.test(url);
  const [preview, setPreview] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  let filename = url.split("/").pop()!;
  // A malformed link from an agent must produce a download error, not crash chat.
  try { filename = decodeURIComponent(filename); } catch { /* use the raw name */ }
  const name = filename.replace(/^[a-f0-9-]{36}_/i, "");
  useEffect(() => {
    setPreview(null);
    setFailed(false);
    if (!image) return;
    const ctl = new AbortController();
    let objectUrl: string | undefined;
    attachmentBlob(url, ctl.signal).then((blob) => {
      if (ctl.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setPreview(objectUrl);
    }).catch(() => { if (!ctl.signal.aborted) setFailed(true); });
    return () => { ctl.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [url, image]);

  const download = async () => {
    if (opening || native?.file("save", url, name)) return;
    setOpening(true);
    try {
      const objectUrl = URL.createObjectURL(await attachmentBlob(url));
      const link = document.createElement("a");
      link.href = objectUrl; link.download = name; link.hidden = true;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (e) { useStore.getState().toast("error", e instanceof Error ? e.message : String(e)); }
    finally { setOpening(false); }
  };
  return (
    <span className={`chat-attachment ${large ? "large" : ""}`}>
      {image && preview && !failed && <a href={preview} onClick={e => { if (appOpens(url, name)) e.preventDefault(); }} target="_blank" rel="noopener noreferrer" aria-label={`View ${name}`}><img src={preview} alt={name} loading="lazy" onError={() => setFailed(true)} /></a>}
      <button className="attachment-download" onClick={download} disabled={opening}>
        {image ? <ImageIcon size={16} /> : <FileDown size={16} />} {opening ? "Opening…" : children}
      </button>
      {native && <NativeMedia key={url} url={url} name={name} image={preview} />}
      {native && <NativeFileActions url={url} name={name} />}
      {image && failed && <span className="tiny">Preview unavailable; open the file instead.</span>}
    </span>
  );
}
