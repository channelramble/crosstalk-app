import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronDown, Ellipsis, FileDown, FileText, Folder, Image as ImageIcon, Play } from "lucide-react";
import type { Item } from "@crosstalk/shared/native";
import { native } from "../nativeHost";
import { api, attachmentBlob, folderFileBlob, projectFileBlob } from "../api";
export { projectPath } from "../links";
import { ATTACHMENT_URL, FOLDER_URL } from "../links";
import { useStore } from "../store";
import { useHold } from "../useHold";

export const isAttachmentUrl = (url?: string) => !!url && ATTACHMENT_URL.test(url);

const IMAGE_NAME = /\.(png|jpe?g|gif|webp|avif|heic|heif)$/i;
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", heic: "image/heic", heif: "image/heif" };

/** Whether a file path or URL names an image the chat can preview. */
export const isImageName = (name?: string | null) => !!name && IMAGE_NAME.test(name);

export const isFolderUrl = (url?: string) => !!url && FOLDER_URL.test(url);

const projectUrl = (room: string, path: string) => `/api/rooms/${encodeURIComponent(room)}/files?path=${encodeURIComponent(path)}`;

/**
 * Where a file's link stands. "line": by itself, so a picture shows and any other file is a row to tap. "words": among the
 * words of a sentence, where it's a word like the others: a card in the middle of a line tore the sentence apart.
 */
export const FilePlace = createContext<"line" | "words">("words");

/** A file in a chat, a sent one or one of the chat's folder: its address on the hub, its name and how its bytes come. */
interface ChatFile {
  url: string;
  name: string;
  load(signal?: AbortSignal): Promise<Blob>;
}

const failed = (e: unknown) => useStore.getState().toast("error", e instanceof Error ? e.message : String(e));

/** Saves a copy: with the app's own file picker, or as a browser's download. */
async function saveFile(file: ChatFile) {
  if (native?.file("save", file.url, file.name)) return;
  try { saveBlob(await file.load(), file.name); } catch (e) { failed(e); }
}

/** The picture itself onto the clipboard. The promise is handed over at once: a browser only takes one made in the tap. */
async function copyPicture(file: ChatFile, shown?: string | null) {
  const png = async () => {
    const url = shown ?? URL.createObjectURL(await file.load());
    try {
      const pic = new Image();
      pic.src = url;
      await pic.decode();
      const canvas = document.createElement("canvas");
      canvas.width = pic.naturalWidth;
      canvas.height = pic.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw Error();
      context.drawImage(pic, 0, 0);
      return await new Promise<Blob>((ok, fail) => canvas.toBlob(b => b ? ok(b) : fail(), "image/png"));
    } finally { if (!shown) URL.revokeObjectURL(url); }
  };
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png() })]);
    useStore.getState().toast("info", "Picture copied.");
  } catch { useStore.getState().toast("warn", "Can't copy this picture here. Save it or use Share."); }
}

const copies = () => typeof navigator.clipboard?.write === "function" && typeof ClipboardItem !== "undefined";

/** What an app can do with a file, for its own menu. None in a browser, which has a long press and a download of its own. */
function choicesFor(file: ChatFile): Item[] {
  if (!native) return [];
  const { can, platform } = native.host;
  const items: Item[] = [];
  if (can.includes("preview") && native.previews(file.name)) items.push({ act: "preview", label: "Open", icon: { name: "open" } });
  if (isImageName(file.name) && copies()) items.push({ act: "copy", label: "Copy picture", icon: { name: "copy" } });
  if (can.includes("save")) items.push({ act: "save", label: platform === "ios" ? "Save to Files" : "Save a copy", icon: { name: "download" } });
  if (can.includes("share")) items.push({ act: "share", label: "Share", icon: { name: "share" } });
  return items;
}

/**
 * What a tap and a long press do with a file. In an app a tap opens it in the system's preview (which has Share and Copy
 * itself); one that preview doesn't know gets the menu. In a browser a tap downloads it.
 */
function useFile(file: ChatFile, shown?: string | null) {
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const choices = choicesFor(file);
  const run = (act: string) => {
    if (act === "copy") void copyPicture(file, shown);
    else if (act === "save") void saveFile(file);
    else if (act === "preview" || act === "share") native?.file(act, file.url, file.name);
  };
  const menu = choices.length > 1 && native?.host.draws.includes("menus")
    ? (el: HTMLElement, point?: { x: number; y: number }) => {
        const r = el.getBoundingClientRect();
        native!.menu(choices, point ? { ...point, w: 0, h: 0 } : { x: r.left, y: r.top, w: r.width, h: r.height }, run);
      }
    : null;
  const open = async (el: HTMLElement) => {
    if (working.current || native?.file("preview", file.url, file.name)) return;
    if (native && menu) return menu(el);
    working.current = true;
    setBusy(true);
    try { await saveFile(file); } finally { working.current = false; setBusy(false); }
  };
  return { busy, open, menu, hold: useHold<HTMLElement>(menu) };
}

/** A file among the words of a sentence: its icon and its name, in the line like any other word. */
function FileWord({ file, title, children }: { file: ChatFile; title?: string; children: ReactNode }) {
  const { busy, open, hold } = useFile(file);
  const Icon = isImageName(file.name) ? ImageIcon : FileDown;
  // Not a <button>: a browser draws one as a box, and a long name would stand in the sentence as a block.
  return (
    <span role="button" tabIndex={0} className={`file-word ${title ? "project-file-link" : ""}`} title={title} aria-busy={busy || undefined} {...hold}
      onClick={(e: MouseEvent<HTMLElement>) => void open(e.currentTarget)}
      onKeyDown={(e: KeyboardEvent<HTMLElement>) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); void open(e.currentTarget); } }}>
      <Icon size={14} aria-hidden="true" />{children}
    </span>
  );
}

/** A file on a line of its own: a row to tap, with the app's other choices behind its ⋯. */
function FileRow({ file, title, children }: { file: ChatFile; title?: string; children: ReactNode }) {
  const { busy, open, menu, hold } = useFile(file);
  return (
    <span className="chat-attachment">
      <span className="file-row">
        <button className={`attachment-download ${title ? "project-file-link" : ""}`} title={title} disabled={busy} {...hold} onClick={(e) => void open(e.currentTarget)}>
          {native ? <FileText size={17} /> : <FileDown size={16} />} <span>{busy ? "Downloading…" : children}</span>
        </button>
        {menu && <MoreButton name={file.name} menu={menu} />}
      </span>
      {native && <NativePlayer key={file.url} url={file.url} name={file.name} />}
    </span>
  );
}

function MoreButton({ name, menu }: { name: string; menu: (el: HTMLElement) => void }) {
  return (
    <button type="button" className="file-more" aria-label={`More for ${name}`} title="More" onClick={(e) => menu(e.currentTarget)}>
      <Ellipsis size={17} aria-hidden="true" />
    </button>
  );
}

/**
 * A picture in a message, fetched with the device's token. A tap opens it. Under it, its words: in an app with a ⋯ for
 * Copy, Save and Share (a long press on the picture gives the same), in a browser as its download. One that can't be
 * fetched (moved, or outside the folder) is its row alone, and one a sentence speaks of (`bare`) the picture alone.
 */
function Picture({ file, title, children, large, bare }: { file: ChatFile; title?: string; children: ReactNode; large?: boolean; bare?: boolean }) {
  const [shown, setShown] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const { url, name } = file;
  const load = useRef(file.load);
  load.current = file.load;
  useEffect(() => {
    setShown(null);
    setMissing(false);
    const ctl = new AbortController();
    let object: string | undefined;
    load.current(ctl.signal).then((blob) => {
      if (ctl.signal.aborted) return;
      // The hub sends a project's files as downloads; label it as the image it is so every browser shows it.
      const type = IMAGE_TYPES[name.split(".").pop()!.toLowerCase()];
      object = URL.createObjectURL(blob.type.startsWith("image/") || !type ? blob : new Blob([blob], { type }));
      setShown(object);
    }).catch(() => { if (!ctl.signal.aborted) setMissing(true); });
    return () => { ctl.abort(); if (object) URL.revokeObjectURL(object); };
  }, [url, name]);
  const { busy, open, menu, hold } = useFile(file, shown);
  if (bare && !shown) return null;
  return (
    <span className={`chat-attachment picture ${large ? "large" : ""}`}>
      {shown && !missing && (
        <a href={shown} {...hold} onClick={(e) => {
          if (native?.file("preview", url, name)) e.preventDefault();
          else if (native) { e.preventDefault(); void open(e.currentTarget); }
        }} target="_blank" rel="noopener noreferrer" aria-label={`View ${name}`} draggable={native ? false : undefined}>
          <img src={shown} alt={name} loading="lazy" draggable={native ? false : undefined} onError={() => setMissing(true)} />
        </a>
      )}
      {!bare && (menu && !missing ? (
        <button type="button" className="picture-name" onClick={(e) => menu(e.currentTarget)} aria-label={`More for ${name}`} title={title}>
          <span>{children}</span> <Ellipsis size={16} aria-hidden="true" />
        </button>
      ) : (
        <button className={`attachment-download ${title ? "project-file-link" : ""}`} title={title} disabled={busy} onClick={(e) => void open(e.currentTarget)}>
          <ImageIcon size={16} /> {busy ? "Downloading…" : children}
        </button>
      ))}
      {missing && !bare && <span className="tiny">Preview unavailable; open the file instead.</span>}
    </span>
  );
}

// A file can be very large, so nothing plays until the user asks. A temporary blob keeps authorization out of media URLs.
function NativePlayer({ url, name }: { url: string; name: string }) {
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
  if (!audio && !video) return null;
  if (!source) return (
    <button className="btn small file-play" disabled={busy} onClick={() => setPlay(true)}>
      <Play size={13} aria-hidden="true" /> {busy ? "Opening…" : video ? "Open video" : "Open audio"}
    </button>
  );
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

const projectFile = (roomId: string, path: string): ChatFile => ({
  url: projectUrl(roomId, path), name: path.split("/").pop() || "download", load: (signal) => projectFileBlob(roomId, path, signal),
});

/** A link to a file in the room's project folder, fetched with the device's token. */
export function ProjectFileLink({ roomId, path, children }: { roomId: string; path: string; children: ReactNode }) {
  const file = projectFile(roomId, path);
  const title = `Download ${path}`;
  return useContext(FilePlace) === "line" ? <FileRow file={file} title={title}>{children}</FileRow> : <FileWord file={file} title={title}>{children}</FileWord>;
}

/** A picture from the room's project folder. `large`: one the message shows (![…]), not a link to one. */
export function ProjectImage({ roomId, path, children, large, bare }: { roomId: string; path: string; children?: ReactNode; large?: boolean; bare?: boolean }) {
  const line = useContext(FilePlace) === "line" || large || bare;
  if (!line) return <ProjectFileLink roomId={roomId} path={path}>{children}</ProjectFileLink>;
  return <Picture file={projectFile(roomId, path)} title={`Download ${path}`} large={large} bare={bare}>{children}</Picture>;
}

/** A file sent in the chat. */
export function Attachment({ url, children, large, bare }: { url: string; children?: ReactNode; large?: boolean; bare?: boolean }) {
  const line = useContext(FilePlace) === "line" || large || bare;
  let filename = url.split("/").pop()!;
  // A malformed link from an agent must produce a download error, not crash chat.
  try { filename = decodeURIComponent(filename); } catch { /* use the raw name */ }
  const file: ChatFile = { url, name: filename.replace(/^[a-f0-9-]{36}_/i, ""), load: (signal) => attachmentBlob(url, signal) };
  if (!line) return <FileWord file={file}>{children}</FileWord>;
  return isImageName(url) ? <Picture file={file} large={large} bare={bare}>{children}</Picture> : <FileRow file={file}>{children}</FileRow>;
}
