import { useEffect, useState, type CSSProperties } from "react";
import type { Host, OwnUpdate, PublishedApps } from "@crosstalk/shared/native";
import { native, useOwnUpdate } from "../nativeHost";
import { appOffer, appTarget, publishedApps } from "../publishedApps";
import { useMachines } from "../store";
import { WhatsNew } from "./UpdateReady";

/** This app's version against the newest release's, with what to do about it: get it, or how far it is. */
export function AppUpdate() {
  const [release, setRelease] = useState<PublishedApps | null>();
  const [attempt, retry] = useState(0);
  const home = useMachines(m => m.list.find(machine => !machine.key));
  const machine = home?.name ?? "your computer";
  const own = useOwnUpdate();
  const host = native?.host;
  const target = appTarget(host);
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
  const auto = own && <Automatic own={own} />;
  if (own && own.step !== "none") return <><OwnStep own={own} host={host} release={release ?? null} again={() => retry(n => n + 1)} />{auto}</>;
  if (release === undefined) return <><div className="list-row" role="status">Looking for a newer app…</div>{auto}</>;
  const offer = release && appOffer(host, release, home?.hub?.version);
  return <>
    <div className="list-row app-update">
      <div style={{ flex: 1 }} role="status">
        {!release ? `Couldn't look for a newer app. Check that ${machine} is on and online, then try again.` :
         offer === "none" ? "Up to date" : offer === "hub" ? `A newer app is out. Update Crosstalk on ${machine} to ${release.minHub} first (Settings → Machines).` :
         offer === "missing" ? "A newer version is out, but not for this device yet." :
         <>Crosstalk {release.version}
           {target === "ios-unsigned" && <div className="help">Sign the downloaded app on your Mac before installing it.</div>}</>}
      </div>
      {release && offer === "newer" ? <button className="btn primary" onClick={() => native?.post({t:"setting", act:"native.update", value:release.tag})}>Update</button> :
        <button className="btn" onClick={() => retry(n => n + 1)}>Check now</button>}
      {release && offer === "newer" && release.notes && <WhatsNew version={release.version} notes={release.notes} />}
    </div>
    {auto}
  </>;
}

/** An app that installs its updates by itself, at one: how far it is, and the button that doesn't wait for a quiet moment. */
function OwnStep({ own, host, release, again }: { own: OwnUpdate; host: Host; release: PublishedApps | null; again(): void }) {
  const name = `Crosstalk ${own.version ?? release?.version ?? ""}`.trim();
  const phone = host.platform === "android";
  const newer = release && release.version === own.version ? release : null;
  return (
    <div className="list-row app-update">
      <div style={{ flex: 1 }} role="status">
        {own.step === "getting" ? <>
          {`Getting ${name}…`}
          {own.percent !== undefined && <span className="upload-bar" aria-hidden="true" style={{ "--fill": own.percent / 100 } as CSSProperties}><span /></span>}
        </> :
         own.step === "ready" ? <>{name} is here<div className="help">{ready(own, phone)}</div></> :
         own.step === "installing" ? `Installing ${name}…` :
         <>{name} didn't install<div className="help">{own.why || "The app stays as it is. Try again later."}</div></>}
      </div>
      {own.step === "ready" && <button className="btn primary" onClick={() => native?.post({ t: "setting", act: "native.update.now" })}>{phone ? "Install now" : "Restart now"}</button>}
      {own.step === "failed" && <button className="btn" onClick={() => release ? native?.post({ t: "setting", act: "native.update", value: release.tag }) : again()}>Try again</button>}
      {own.step !== "failed" && newer?.notes && <WhatsNew version={newer.version} notes={newer.notes} />}
    </div>
  );
}

function ready(own: OwnUpdate, phone: boolean): string {
  if (own.asks) return "Tap Install now, then Android asks you before it goes in.";
  if (!own.auto) return phone ? "It waits until you tap Install now." : "It waits until you restart the app.";
  return phone ? "It goes in when you leave the app." : "It starts by itself when you aren't using the app.";
}

function Automatic({ own }: { own: OwnUpdate }) {
  return (
    <label className="list-row settings-page-row">
      <span className="row-text">
        <span className="title">Update by itself</span>
        <span className="subtitle">A new version goes in when you aren't using the app.</span>
      </span>
      <span className="switch">
        <input type="checkbox" checked={own.auto} onChange={(e) => native?.post({ t: "setting", act: "native.update.auto", value: e.currentTarget.checked })} />
        <span />
      </span>
    </label>
  );
}
