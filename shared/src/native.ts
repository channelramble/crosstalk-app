// Protocol 1. Capabilities are independent of version. A sender may add fields or messages at any time.
export const platforms = ["ios", "macos", "android", "windows", "linux"] as const;
export type Platform = (typeof platforms)[number];
export const surfaces = ["list", "bar", "tabs", "menubar", "menus", "alerts"] as const;
export type Surface = (typeof surfaces)[number];
export type Capability = "haptics" | "share" | "save" | "preview" | "windows" | "badge" | "notes" | "resizes" | "listOutlines" | "watch";
export type Scheme = "light" | "dark";
export interface Appearance {
  scheme: Scheme;
  accent?: string;
  palette?: Partial<Colors>;
  contrast: boolean;
  reduceTransparency: boolean;
  reduceMotion: boolean;
  textScale: number;
}
export interface Host {
  protocol: number;
  platform: Platform;
  app: { version: string; build: string | number; settings?: Setting[] };
  device: { name: string; os: string };
  draws: readonly string[];
  can: readonly string[];
  /** The kinds of file its preview shows ("pdf", "png"). Without it, every kind is offered. */
  previews?: readonly string[];
  look: Appearance;
  post(json: string): void;
}
export interface Item {
  act: string;
  label: string;
  icon?: { name: string; path?: string };
  key?: string;
  role?: "main" | "danger";
  on?: boolean;
  off?: boolean;
  count?: number;
  hint?: string;
  items?: Item[];
}
/** A row of the app's own in Settings → This device: a switch when it has `on`, a button otherwise. */
export interface Setting extends Item { about?: "notifications" }
/** An agent's picture as the page draws it in the look that's on: its mark's colour, the tile's behind it and the line's round it. */
export interface Tile { ink: string; fill: string; edge: string }
export interface Mark { name: string; label: string; color: string; tile?: Tile; path?: string; box?: string }
export interface Search { act: string; label: string; value: string }
export interface Group { id: string; label: string; items: Item[] }
/** An agent to work with, as the page's first screen shows it. `note`: why it can't answer now; `busy`: what it's doing. */
export interface AgentCard {
  act: string;
  title: string;
  line: string;
  mark: Mark;
  note?: string;
  busy?: string;
  limits: { label: string; percent: number; level: "ok" | "warn" | "full"; line: string }[];
}
export type Status = "idle" | "working" | "waiting" | "queued" | "error";
export interface Row {
  id: string;
  room?: string;
  machine?: string;
  title: string;
  line: string;
  time: string;
  mark?: Mark;
  marks?: Mark[];
  state: Status;
  stateWords: string;
  /** Since when its reply runs, or since its newest request came (ms). */
  since?: number;
  unread: boolean;
  count: number;
  pinned: boolean;
  selected: boolean;
  act: string;
  menu: Item[];
  swipe: { start: Item[]; end: Item[] };
}
export interface Chrome {
  t: "chrome";
  rev: number;
  screen: { id: string; title: string; subtitle?: string; mark?: Mark; state: Status; titleAct?: string; modal: boolean };
  back: Item | null;
  leading: Item[];
  trailing: Item[];
  more: Item[];
  search: Search | null;
  segments: Item[];
  tabs: Item[];
  commands: Group[];
}
export interface ChatList {
  t: "list";
  rev: number;
  outlines?: Record<string, { path: string; box: string }>;
  search: Search;
  new: Item[];
  machines: Item[];
  /** The agents and what's left of their plans: for an app whose first screen is the list. Not while searching. */
  agents?: AgentCard[];
  /** `count`: the chats in it, folded or not. */
  sections: { id: string; title: string; count?: number; folded: boolean; act: string; rows: Row[] }[];
  empty: string;
  foot: Item[];
}
export type Colors = Record<"page" | "panel" | "raised" | "ink" | "ink2" | "ink3" | "accent" | "onAccent" | "line" | "danger" | "good" | "warn", string>;
export interface Look { t: "look"; mode: "platform" | "theme" | "web"; scheme: Scheme; colors: Colors }
/**
 * The saved machines; none: this device is signed out. With `ended` the home machine did that, not the person (no message
 * from here for a month, or removed there): these words say so, and nothing that's saved is erased for it.
 */
export interface Session { t: "session"; machines: { key: string; name: string; url: string; token: string; home: boolean }[]; ended?: string }
export interface Menu { t: "menu"; id: string; at: { x: number; y: number; w: number; h: number }; items: Item[] }
export interface Alert {
  t: "alert"; id: string; title: string; body: string;
  buttons: { id: string; label: string; role: "cancel" | "main" | "danger" | "normal" }[];
  field?: { label: string; value: string };
}
export type Reply = { t: "reply"; id: string } & ({ value: unknown } | { error: string });
export type ToApp = Chrome | ChatList | Look | Session | Menu | Alert | Reply
  | { t: "ready"; web: string }
  | { t: "share" | "save" | "preview"; url: string; name: string }
  | { t: "open" | "window"; url: string }
  | { t: "connection"; machine: string; name: string; state: "connecting" | "open" | "closed"; active: boolean; room?: string }
  | { t: "composed"; id: string; ok: boolean }
  | { t: "haptic"; kind: string }
  | { t: "badge"; count: number }
  | { t: "seen"; tag: string; machine?: string }
  | { t: "setting"; act: string; value?: boolean | string };
/** How the app's own update stands, for an app that installs it by itself ("update.self"). */
export interface OwnUpdate {
  t: "update";
  /** Nothing going on; being fetched and checked; here, and waiting until the app isn't in use; going in; it didn't work (`why`). */
  step: "none" | "getting" | "ready" | "installing" | "failed";
  version?: string;
  percent?: number;
  why?: string;
  /** Whether a newer version goes in by itself. */
  auto: boolean;
  /** The system asks the person before this one goes in, so it waits for their tap. */
  asks?: boolean;
}
export type ToPage = Reply | OwnUpdate | ({ t: "look" } & Appearance)
  | { t: "act"; act: string; value?: string | boolean }
  | { t: "go"; url: string; machine?: string }
  | { t: "compose"; id?: string; machine?: string; room: string | null; text: string; attachments: { name: string; url: string; folder?: boolean }[] }
  | { t: "settings"; items: Setting[] }
  | { t: "state"; active: boolean; insets: Record<"top" | "bottom" | "left" | "right", number>; width: number };

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (s: unknown): s is string => typeof s === "string";
const scheme = (v: unknown) => v === "light" || v === "dark";
const size = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 100_000;
const all = (v: unknown, ok: (x: unknown) => boolean) => Array.isArray(v) && v.every(ok);
const optionalString = (value: unknown) => value === undefined || str(value);
const optionalFlag = (value: unknown) => value === undefined || typeof value === "boolean";
const count = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2147483647;
function appearance(v: unknown) {
  return obj(v) && scheme(v.scheme) && (v.textScale === undefined || size(v.textScale))
    && optionalFlag(v.contrast) && optionalFlag(v.reduceMotion) && optionalFlag(v.reduceTransparency)
    && optionalString(v.accent) && (v.palette === undefined || obj(v.palette));
}
export function isItem(v: unknown, depth = 0): v is Item {
  return depth < 10 && obj(v) && str(v.act) && str(v.label)
    && optionalString(v.hint) && optionalString(v.key) && optionalFlag(v.on) && optionalFlag(v.off)
    && (v.count === undefined || count(v.count)) && (v.icon === undefined || (obj(v.icon) && str(v.icon.name) && optionalString(v.icon.path)))
    && (v.items === undefined || all(v.items, (i) => isItem(i, depth + 1)));
}
function items(v: unknown): boolean { return all(v, (i) => isItem(i)); }
export function isHost(v: unknown): v is Host {
  return obj(v) && Number.isSafeInteger(v.protocol) && Number(v.protocol) >= 1 && platforms.some(p => v.platform === p)
    && obj(v.app) && str(v.app.version) && (str(v.app.build) || Number.isSafeInteger(v.app.build))
    && obj(v.device) && str(v.device.name) && str(v.device.os) && all(v.can, str) && all(v.draws, str)
    && appearance(v.look) && typeof v.post === "function";
}
export function isSession(v: unknown): v is Session {
  if (!obj(v) || v.t !== "session" || !Array.isArray(v.machines) || v.machines.length > 100) return false;
  if (v.ended !== undefined && (!str(v.ended) || !v.ended || v.machines.length)) return false;
  const unique = new Set<string>();
  let homes = 0;
  for (const machine of v.machines) {
    if (!obj(machine) || !str(machine.name) || !str(machine.url) || !machine.url || !str(machine.token) || !machine.token ||
        typeof machine.home !== "boolean" || machine.key !== (machine.home ? "" : machine.url) || unique.has(machine.url)) return false;
    unique.add(machine.url);
    if (machine.home) homes++;
  }
  return !v.machines.length || homes === 1;
}
function reply(v: Record<string, unknown>) {
  if (!str(v.id)) return false;
  if (!("value" in v)) return str(v.error);
  // Unknown replies may gain new fields, but the existing alert fields reach text handlers.
  return !("error" in v) && (!obj(v.value) || (optionalString(v.value.button) && optionalString(v.value.text)));
}
function chatUpload(url: string) {
  const part = /^\/api\/rooms\/[\w-]+\/uploads\/([^/?#\\]+)$/.exec(url)?.[1];
  if (!part || /%2e/i.test(part)) return false;
  try {
    const name = decodeURIComponent(part);
    return name !== "." && name !== ".." && !/[\/\\\x00-\x1f\x7f]/.test(name);
  } catch { return false; }
}
export function fromApp(v: unknown): v is ToPage {
  if (!obj(v)) return false;
  switch (v.t) {
    case "reply": return reply(v);
    case "act": return str(v.act) && (v.value === undefined || str(v.value) || typeof v.value === "boolean");
    case "go": return (v.machine === undefined || str(v.machine)) && str(v.url) && /^#\/(?:room\/[\w-]+(?:\/home)?|settings(?:\/[\w-]+)?|rooms|bookmarks|terminal|screen|devices|setup|usage)$/.test(v.url);
    case "compose": return optionalString(v.id) && (v.machine === undefined || str(v.machine)) && (v.room === null || (str(v.room) && /^[\w-]+$/.test(v.room))) && str(v.text) && v.text.length <= 100000 &&
      Array.isArray(v.attachments) && v.attachments.length <= 100 && all(v.attachments, a => obj(a) && str(a.name) && str(a.url) && chatUpload(a.url) &&
        (a.folder === undefined || a.folder === false || (a.folder === true && /\.zip$/i.test(a.name))));
    case "look": return appearance(v);
    case "settings": return Array.isArray(v.items) && v.items.length <= 100 && items(v.items);
    case "update": return ["none", "getting", "ready", "installing", "failed"].some(s => v.step === s) && typeof v.auto === "boolean" && (v.asks === undefined || typeof v.asks === "boolean")
      && optionalString(v.version) && optionalString(v.why) && (v.percent === undefined || (count(v.percent) && Number(v.percent) <= 100));
    case "state": return typeof v.active === "boolean" && size(v.width) && obj(v.insets) && ["top","bottom","left","right"].every(k => size((v.insets as Record<string, unknown>)[k]));
    default: return false;
  }
}
export function fromPage(v: unknown): v is ToApp {
  if (!obj(v)) return false;
  switch (v.t) {
    case "ready": return str(v.web);
    case "reply": return reply(v);
    case "chrome": return sizeRevision(v.rev) && obj(v.screen) && str(v.screen.id) && str(v.screen.title) && typeof v.screen.modal === "boolean"
      && (v.back === null || isItem(v.back)) && [v.leading,v.trailing,v.more,v.tabs,v.segments].every(items) && all(v.commands, g => obj(g) && str(g.id) && str(g.label) && items(g.items));
    case "list": return sizeRevision(v.rev) && obj(v.search) && str(v.search.act) && str(v.search.label) && str(v.search.value) && str(v.empty) && [v.new,v.machines,v.foot].every(items)
      && all(v.sections, s => obj(s) && str(s.title) && str(s.id) && str(s.act) && typeof s.folded === "boolean"
        && all(s.rows, r => obj(r) && str(r.id) && str(r.title) && str(r.act) && items(r.menu) && str(r.line) && str(r.time)
          && optionalString(r.room) && optionalString(r.machine) && str(r.state) && str(r.stateWords) && count(r.count)
          && typeof r.unread === "boolean" && typeof r.selected === "boolean" && typeof r.pinned === "boolean"
          && obj(r.swipe) && items(r.swipe.start) && items(r.swipe.end)));
    case "session": return isSession(v);
    case "look": return scheme(v.scheme) && obj(v.colors) && str(v.mode) && ["platform","theme","web"].includes(v.mode);
    case "menu": return str(v.id) && obj(v.at) && size(v.at.w) && size(v.at.h)
      && [v.at.x,v.at.y].every(n => typeof n === "number" && size(Math.abs(n))) && items(v.items);
    case "alert": return str(v.id) && str(v.title) && str(v.body)
      && Array.isArray(v.buttons) && v.buttons.length > 0 && v.buttons.length <= 16
      && all(v.buttons, b => obj(b) && str(b.id) && str(b.label) && str(b.role))
      && new Set(v.buttons.map(b => b.id)).size === v.buttons.length
      && (v.field === undefined || (obj(v.field) && str(v.field.label) && str(v.field.value)));
    case "share": case "save": case "preview": return str(v.url) && str(v.name);
    case "open": return str(v.url) && /^(?:https?:\/\/|mailto:|tel:)/i.test(v.url);
    case "window": return fromApp({ t: "go", url: v.url });
    case "connection": return str(v.machine) && str(v.name) && typeof v.active === "boolean" && str(v.state) && ["connecting","open","closed"].includes(v.state) && optionalString(v.room);
    case "composed": return str(v.id) && typeof v.ok === "boolean";
    case "haptic": return str(v.kind);
    case "badge": return count(v.count);
    case "seen": return str(v.tag) && (v.machine === undefined || str(v.machine));
    case "setting": return v.act === "native.update" || v.act === "native.update.found"
      ? str(v.value) && /^v[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}$/.test(v.value)
      : str(v.act) && (v.value === undefined || typeof v.value === "boolean");
    default: return false;
  }
}
function sizeRevision(v: unknown) { return typeof v === "number" && Number.isSafeInteger(v) && v >= 0; }

/** Fixed release names. A hub never supplies a package URL or a command. */
export function appFiles(version: string) {
  return {
    macos: "Crosstalk-macos.zip",
    "ios-unsigned": "Crosstalk-ios-unsigned.ipa",
    "windows-x64": "Crosstalk-windows-x64-setup.exe",
    "windows-arm64": "Crosstalk-windows-arm64-setup.exe",
    android: "Crosstalk-android.apk",
    deb: "crosstalk_" + version + "_all.deb",
    flatpak: "Crosstalk.flatpak",
  };
}
export type AppTarget = keyof ReturnType<typeof appFiles>;
/** Match each installer's download limit so every advertised update can be verified. */
export const appSizeLimit = (target: AppTarget) => (target === "android" ? 128 : 512) * 1024 ** 2;
export type AppFile = { name: string; size: number; sha256: string };
export type AppRelease = {
  version: string;
  minHub: string;
  files: Partial<Record<AppTarget, AppFile>>;
  notes: string;
};
export type PublishedApps = AppRelease & { tag: string };

export function parseApps(raw: unknown): AppRelease | null {
  const version = (s: unknown): s is string => str(s) && /^(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})$/.test(s);
  if (!obj(raw) || !version(raw.version) || !version(raw.minHub) ||
      !str(raw.notes) || raw.notes.length > 4096 || !obj(raw.files)) return null;
  const names = appFiles(raw.version);
  const files: AppRelease["files"] = {};
  for (const key of Object.keys(names) as AppTarget[]) {
    const item = raw.files[key];
    if (item === undefined) continue;
    if (!obj(item) || item.name !== names[key] || typeof item.size !== "number" ||
        !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > appSizeLimit(key) ||
        !str(item.sha256) || !/^[0-9a-f]{64}$/.test(item.sha256)) return null;
    files[key] = { name: names[key], size: item.size, sha256: item.sha256 };
  }
  return { version: raw.version, minHub: raw.minHub, notes: raw.notes, files };
}
