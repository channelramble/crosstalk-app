// Claude Duet (duet/) as a provider: nothing to install, nothing to sign in to here. It works in Claude; its one account
// is there while its connector is switched on (Providers.keepDuet).
import type { ProviderModule } from "./index";

export const duetProvider: ProviderModule = {
  id: "duet",
  binNames: [],
  extraPaths: [],
  versionArgs: [],
  installCommand: null,
};
