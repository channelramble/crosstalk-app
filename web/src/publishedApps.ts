import { parseApps, type PublishedApps } from "@crosstalk/shared/native";
import { api, loadConnection } from "./api";

/** The newest release's apps, as the home machine found and checked them. Null when it can't say: signed out, offline, or a Crosstalk from before the apps. */
export async function publishedApps(refresh = false): Promise<PublishedApps | null> {
  const conn = loadConnection();
  if (!conn || conn.baseUrl) return null;
  const raw = await api<PublishedApps>("GET", "/api/native" + (refresh ? "?refresh=1" : ""), undefined, conn, 30_000).catch(() => null);
  const apps = parseApps(raw);
  return apps && raw && /^v\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(raw.tag) ? { ...apps, tag: raw.tag } : null;
}
