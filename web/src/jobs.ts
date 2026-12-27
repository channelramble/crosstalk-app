/** Background attachment uploads, and the attachments themselves, per chat: see AttachmentDesk. */
import type { AskProblem } from "./asks";
import type { PendingFile, PendingFolder } from "./folders";

export type Phase = "packing" | "uploading" | "unpacking" | "done" | "error";
export type Job = { phase: Phase; done: number; total: number; error?: string; result?: string; promise: Promise<void>; abort: () => void };

/**
 * Tracks each attachment's upload. Once disposed (its chat's desk let go, because nothing is waiting there any more)
 * it cancels everything and refuses new work, so a folder that finishes reading afterwards can't start an upload.
 */
export class UploadJobs {
  private jobs = new Map<string, Job>();
  private disposed = false;

  constructor(private onChange: (force: boolean) => void) {}

  get alive(): boolean {
    return !this.disposed;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  /** Starts (or restarts) the upload for `id`. Returns undefined, doing nothing, once disposed. */
  run(id: string, work: (job: Job, signal: AbortSignal) => Promise<string>): Job | undefined {
    if (this.disposed) return undefined;
    this.jobs.get(id)?.abort();
    const ctl = new AbortController();
    const job: Job = { phase: "uploading", done: 0, total: 0, promise: Promise.resolve(), abort: () => ctl.abort() };
    job.promise = work(job, ctl.signal).then(
      (result) => { if (ctl.signal.aborted) return; job.result = result; job.phase = "done"; this.onChange(true); },
      (e) => { if (ctl.signal.aborted) return; job.phase = "error"; job.error = e instanceof Error ? e.message : String(e); this.onChange(true); },
    );
    this.jobs.set(id, job);
    this.onChange(true);
    return job;
  }

  remove(id: string): void {
    this.jobs.get(id)?.abort();
    this.jobs.delete(id);
  }

  dispose(): void {
    this.disposed = true;
    for (const j of this.jobs.values()) j.abort();
    this.jobs.clear();
  }
}

/** A chat's message box, while it's on screen. */
export interface BoxOnScreen {
  /** Draws what the desk holds again (not `force`: an upload moved on a little). */
  draw(force: boolean): void;
  /** What's written in it. */
  text(): string;
  write(text: string): void;
  /** Whoever the words name couldn't be asked: the notice above the box says why. */
  refused(problem: AskProblem): void;
}

/** Why a message with attachments can't go. */
export const UPLOAD_FAILED = "An attachment didn't upload. Retry it or remove it, then send.";

const nameOf = (a: PendingFile | PendingFolder) => ("file" in a ? a.upload?.filename : a.token && `folder:${a.token}`);

/**
 * The attachments one chat is waiting to send, and their uploads, kept outside the message box's own life. Looking at
 * another chat unmounts the box (ChatScreen keys it by room), and a file attached here — or a folder still going up —
 * has to survive that trip the way the typed draft does: dropping it took minutes of upload with it and said nothing.
 * One desk per chat; it is let go once it holds nothing (the message was sent, or the attachments were taken off).
 */
export class AttachmentDesk {
  files: PendingFile[] = [];
  folders: PendingFolder[] = [];
  readonly jobs: UploadJobs;
  /** The message box on screen for this chat, while there is one. */
  box: BoxOnScreen | null = null;
  /**
   * What this chat is sending, in words for its box ("Finishing uploads…"), which outlives the box as its uploads do. While it goes on
   * nothing else can be sent (send.ts).
   */
  sending: string | null = null;

  constructor() {
    this.jobs = new UploadJobs((force) => this.box?.draw(force));
  }

  /** What the machine calls the attachments here, as a message names them; null while some aren't up. */
  get names(): string[] | null {
    const all = [...this.files, ...this.folders];
    const up = all.flatMap((a) => nameOf(a) ?? []);
    return up.length === all.length ? up : null;
  }

  /** The same, once they're all up. */
  async uploaded(): Promise<string[]> {
    await Promise.all([...this.files, ...this.folders].map((a) => this.jobs.get(a.id)?.promise));
    const { names } = this;
    if (!names) throw new Error(UPLOAD_FAILED);
    return names;
  }

  /** These went with a message: they leave the desk. */
  sent(names: readonly string[]): void {
    const went = (a: PendingFile | PendingFolder) => names.includes(nameOf(a) ?? "");
    for (const f of this.files) if (went(f) && f.preview) URL.revokeObjectURL(f.preview);
    for (const a of [...this.files, ...this.folders]) if (went(a)) this.jobs.remove(a.id);
    this.files = this.files.filter((f) => !went(f));
    this.folders = this.folders.filter((f) => !went(f));
  }

  get empty(): boolean {
    // Even a text-only send keeps this desk until the machine responds. A box opened again meanwhile
    // must see the pending send before it can offer the saved draft for a second send.
    return !this.sending && !this.files.length && !this.folders.length;
  }

  /** Lets everything go: uploads cancelled, previews freed. Only for a desk that holds nothing. */
  close(): void {
    for (const f of this.files) if (f.preview) URL.revokeObjectURL(f.preview);
    this.files = [];
    this.folders = [];
    this.jobs.dispose();
  }
}

const desks = new Map<string, AttachmentDesk>();

export const deskFor = (roomId: string): AttachmentDesk => {
  const desk = desks.get(roomId);
  if (desk?.jobs.alive) return desk;
  const made = new AttachmentDesk();
  desks.set(roomId, made);
  return made;
};

/** Every chat's waiting attachments: what a reload would lose, which the update banner asks about first. */
export const waitingAttachments = (): number => {
  let n = 0;
  for (const desk of desks.values()) n += desk.files.length + desk.folders.length;
  return n;
};

/**
 * They live in this page only, and a phone may end the page while another app is in front. How many waited is kept for
 * the page that loads next: it can't bring them back, but it says that they're gone (App.tsx). Those already on their
 * way with a message are that message's to tell about (send.ts).
 */
const WAITED = "crosstalk.attachmentsWaiting";
export const keepWaitingCount = (): number => {
  let left = 0;
  for (const desk of desks.values()) if (!desk.sending) left += desk.files.length + desk.folders.length;
  try {
    if (left) sessionStorage.setItem(WAITED, String(left));
    else sessionStorage.removeItem(WAITED);
  } catch {
    // no storage here: the next page says nothing
  }
  return waitingAttachments();
};
export const takeWaitingCount = (): number => {
  try {
    const n = Number(sessionStorage.getItem(WAITED));
    sessionStorage.removeItem(WAITED);
    return n > 0 ? n : 0;
  } catch {
    return 0;
  }
};

/** Nothing waiting in this chat: let its desk go. Anything waiting stays, and its uploads carry on. */
export const dropEmptyDesk = (roomId: string): void => {
  const desk = desks.get(roomId);
  if (!desk?.empty) return;
  desk.close();
  desks.delete(roomId);
};

/** A native document update must wait for all drafts' transient upload and send state. */
export const busyDesks = () => [...desks.values()].some(desk => !desk.empty);
