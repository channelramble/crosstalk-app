import { useSyncExternalStore } from "react";
import type { Host, Item, Menu, OwnUpdate, Setting, Surface, ToApp } from "@crosstalk/shared/native";
import type { SavedMachines } from "./machines";
import type { ChatCommand } from "./native/commands";
import type { ListInput } from "./native/list";

declare global {
  interface Window {
    crosstalkNative?: Host;
    crosstalkNativeSession?: unknown;
    crosstalkNativeReceive?: (json: string) => void;
    /** Whether closing the page now would take something away: asked before the app restarts for an update. */
    crosstalkNativeBusy?: () => boolean;
  }
}

// Keep the transport, list encoder and native style sheet out of the browser's initial bundle.
const injected = typeof window !== "undefined" && window === window.top ? window.crosstalkNative : undefined;
export const candidate = injected && injected.protocol >= 1 && typeof injected.post === "function" &&
  Array.isArray(injected.draws) && Array.isArray(injected.can) ? injected : undefined;
export interface Native {
  host: Host;
  load(): SavedMachines;
  save(m: SavedMachines): void;
  /** The home machine ended this device's sign-in by itself: said, in these words, with the list that follows. */
  ended(why: string): void;
  post(msg: ToApp): void;
  file(t: "save" | "preview" | "share", path: string, name: string, baseUrl?: string): boolean;
  /** The app's own menu at a place on the page; `pick` gets the choice, and nothing when it's closed without one. */
  menu(items: Item[], at: Menu["at"], pick: (act: string) => void): void;
  bar(el: HTMLElement, id: string, title?: string, close?: (then: () => void) => void): () => void;
  chatCommands(room: string, items: ChatCommand[]): () => void;
  list(input: ListInput): void;
  draws(s: Surface): boolean;
  /** The app's own rows for Settings → This device: they change as the app says so (`subscribe`). */
  readonly settings: Setting[];
  setting(act: string, value?: boolean): void;
  /** How its own update stands, for an app that installs them by itself; null before it said, and for any other. */
  readonly update: OwnUpdate | null;
  /** Whether its preview shows a file of this name. */
  previews(name: string): boolean;
  followsSystem(): boolean;
  /** One of the system's accessibility text sizes on a phone: a line holds a few words. */
  largeText(): boolean;
  selectSystem(follow: boolean): void;
  composer(room: string, machine: string, insert: (text: string, files: File[], folders?: File[]) => void): () => void;
  rename(name: string, save: (name: string) => void): void;
  subscribe(cb: () => void): () => void;
}
export let native: Native | undefined;
export function install(bridge: Native) { native = bridge; }
const noop = () => () => {};
/** Whether the app draws this part itself now: not in a theme the page draws all of. */
export function useNativeDraws(surface: Surface) {
  return useSyncExternalStore(native?.subscribe ?? noop, () => native?.draws(surface) ?? false, () => false);
}
export const useNativeList = () => useNativeDraws("list");
export const useOwnUpdate = () => useSyncExternalStore(native?.subscribe ?? noop, () => native?.update ?? null, () => null);
export const useLargeText = () => useSyncExternalStore(native?.subscribe ?? noop, () => native?.largeText() ?? false, () => false);

export const forgetProfile = "This clears all sign-ins, drafts and settings in this app. Chats stay on their machines. Pair again to come back.";
export function signOutQuestion(key: string) {
  return "Sign this device out? " + (native && !key ? forgetProfile : "You'll need a new pairing code to come back.");
}

// Folder labels use the hub's path syntax even on a phone or a different desktop.
// Keep Unix filenames containing a backslash intact. Never change the real request path.
export function displayFolderPath(path: string) {
  return /^(?:[A-Za-z]:\\|\\\\)/.test(path) ? path.replaceAll("\\", "/") : path;
}
