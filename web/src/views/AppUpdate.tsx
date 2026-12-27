import { useEffect, useState } from "react";
import { appFiles, type PublishedApps, type AppTarget } from "@crosstalk/shared/native";
import { native } from "../nativeHost";
import { publishedApps } from "../publishedApps";
import { useMachines } from "../store";
import { olderThan } from "../version";
import { WhatsNew } from "./UpdateReady";

export function AppUpdate() {
  const [release, setRelease] = useState<PublishedApps | null>();
  const [attempt, retry] = useState(0);
  const home = useMachines(m => m.list.find(machine => !machine.key));
  const hub = home?.hub?.version;
  const machine = home?.name ?? "your computer";
  const host = native?.host;
  const target = (Object.keys(appFiles("")) as AppTarget[]).find(k => host?.can.includes("update." + k));
  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setRelease(undefined);
    void publishedApps(attempt > 0).then((found) => {
      if (!cancelled) setRelease(found);
    });
    return () => { cancelled = true; };
  }, [target, attempt]);
  if (host?.can.includes("update.testflight")) return <div className="list-row">Updates come through TestFlight.</div>;
  if (!host || !target) return null;
  if (release === undefined) return <div className="list-row" role="status">Looking for a newer app…</div>;
  const later = release && olderThan(host.app.version, release.version);
  const needsHub = release && later && (!hub || olderThan(hub, release.minHub));
  const available = release && later && !needsHub && release.files[target];
  return <div className="list-row app-update">
    <div style={{ flex: 1 }} role="status">
      {!release ? `Couldn't look for a newer app. Check that ${machine} is on and online, then try again.` :
       !later ? "Up to date" : needsHub ? `A newer app is out. Update Crosstalk on ${machine} to ${release.minHub} first (Settings → Machines).` :
       !available ? "A newer version is out, but not for this device yet." :
       <>Crosstalk {release.version}
         {target === "ios-unsigned" && <div className="help">Sign the downloaded app on your Mac before installing it.</div>}</>}
    </div>
    {available ? <button className="btn primary" onClick={() => native?.post({t:"setting", act:"native.update", value:release.tag})}>Update</button> :
      <button className="btn" onClick={() => retry(n => n + 1)}>Check now</button>}
    {available && release.notes && <WhatsNew version={release.version} notes={release.notes} />}
  </div>;
}
