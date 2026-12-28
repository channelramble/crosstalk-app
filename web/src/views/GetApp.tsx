import { useEffect, useState } from "react";
import { appFiles, type PublishedApps } from "@crosstalk/shared/native";
import { installerFor } from "../appOffer";
import { native } from "../nativeHost";
import { publishedApps } from "../publishedApps";
import { formatBytes } from "../ui";

const releases = "https://github.com/channelramble/crosstalk-app/releases/";

/** "Get the app for Mac", folded: a download that comes from the newest release, never from an address in a pairing link. `card`: as one of a page's cards. */
export function GetApp({ card }: { card?: boolean }) {
  const [open, setOpen] = useState(false);
  const [apps, setApps] = useState<PublishedApps | null>();
  useEffect(() => {
    if (!open || apps !== undefined) return;
    let gone = false;
    void publishedApps().then((found) => gone || setApps(found));
    return () => {
      gone = true;
    };
  }, [open, apps]);
  const offer = native || typeof navigator === "undefined" ? null : installerFor(navigator.userAgent, navigator.maxTouchPoints);
  if (!offer) return null;
  const found = offer.files.flatMap(([target, kind]) => {
    const file = apps?.files[target];
    return file ? [{ file, kind }] : [];
  });
  return (
    <details className={`field-details get-app small${card ? " list-group" : ""}`} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Get the app for {offer.device}</summary>
      {open && apps === undefined ? (
        <p role="status">Looking for the newest version…</p>
      ) : found.length ? (
        <div className="row wrap" style={{ gap: 8 }}>
          {found.map(({ file, kind }, i) => (
            <a key={file.name} className={`btn${i ? "" : " primary"}`} href={`${releases}download/${apps!.tag}/${file.name}`} target="_blank" rel="noreferrer noopener">
              Download{kind && ` ${kind}`} ({formatBytes(file.size)})
            </a>
          ))}
        </div>
      ) : apps ? (
        <p>The newest version has no app for {offer.device} yet. This page does the same without one.</p>
      ) : (
        <p>
          Choose <b>{offer.files.map(([target]) => appFiles("…")[target]).join(" or ")}</b> on{" "}
          <a href={`${releases}latest`} target="_blank" rel="noreferrer noopener">
            Crosstalk's download page
          </a>
          .
        </p>
      )}
      {!(apps && !found.length) && <p>{offer.help}</p>}
    </details>
  );
}
