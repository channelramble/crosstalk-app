import { appFiles, parseApps, type AppTarget, type Host, type PublishedApps } from "@crosstalk/shared/native";
import { api, loadConnection } from "./api";
import { olderThan } from "./version";

/** The newest release's apps, as the home machine found and checked them. Null when it can't say: signed out, offline, or a Crosstalk from before the apps. */
export async function publishedApps(refresh = false): Promise<PublishedApps | null> {
  const conn = loadConnection();
  if (!conn || conn.baseUrl) return null;
  const raw = await api<PublishedApps>("GET", "/api/native" + (refresh ? "?refresh=1" : ""), undefined, conn, 30_000).catch(() => null);
  const apps = parseApps(raw);
  return apps && raw && /^v\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(raw.tag) ? { ...apps, tag: raw.tag } : null;
}

/** Which of a release's files is this app's. */
export const appTarget = (host: Pick<Host, "can"> | undefined): AppTarget | undefined =>
  (Object.keys(appFiles("")) as AppTarget[]).find((k) => host?.can.includes("update." + k));

/**
 * What a release has for an app: nothing newer; something newer that the home machine (`hub`, its version) is too old for;
 * something newer, but not for this device yet; or a newer app.
 */
export function appOffer(host: Pick<Host, "app" | "can">, release: PublishedApps, hub: string | undefined): "none" | "hub" | "missing" | "newer" {
  if (!olderThan(host.app.version, release.version)) return "none";
  if (!hub || olderThan(hub, release.minHub)) return "hub";
  const target = appTarget(host);
  return target && release.files[target] ? "newer" : "missing";
}
