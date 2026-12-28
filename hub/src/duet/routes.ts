// Claude Duet's connector in the app (Settings → Accounts → Claude Duet; duet/index.ts). The person's own devices only: a
// linked machine's hub has no business opening a way in from the internet here, or reading the key to it.

import type { Device } from "@crosstalk/shared";
import type { App } from "../app";
import { HttpError } from "../engine/engine";
import { route, type Route } from "../routes";
import { isPersonDevice } from "../signin";

function personOnly(device: Device) {
  if (!isPersonDevice(device)) throw new HttpError(403, "Only your own devices can set up Claude Duet. This came from a linked machine.", "person_only");
}

export function duetRoutes(app: App): Route[] {
  const { duet } = app;
  return [
    route("GET", "/api/duet", ({ device }) => (personOnly(device), duet.status())),
    route("PUT", "/api/duet", async ({ device, body }) => {
      personOnly(device);
      const { on } = await body().catch(() => ({}));
      if (typeof on !== "boolean") throw new HttpError(400, "Say on or off.");
      return duet.turn(on);
    }),
    // The key, to put into Claude. It's there to read until Claude has used it for a while.
    route("GET", "/api/duet/key", ({ device }) => {
      personOnly(device);
      const key = duet.on ? duet.key() : null;
      if (!key) throw new HttpError(410, "Claude has the key already, and it isn't kept here in a readable form. Make a new one if you need it again.", "gone");
      return { key };
    }),
    // A new key: the connector in Claude has to be added again with it.
    route("POST", "/api/duet/key", ({ device }) => {
      personOnly(device);
      if (!duet.on) throw new HttpError(409, "Claude Duet's connector is off.");
      return { key: duet.renew() };
    }),
    // Off, its device out of the person's Tailscale network, its key forgotten.
    route("DELETE", "/api/duet", ({ device }) => (personOnly(device), duet.forget())),
  ];
}
