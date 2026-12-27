import { isPlan, type AgentAccount, type Provider } from "@crosstalk/shared";

/** An agent's accounts with a plan: with several, what's said of one names it. */
export const plansOf = (accounts: readonly AgentAccount[] | Readonly<Record<string, AgentAccount>>, provider: Provider): AgentAccount[] => Object.values(accounts).filter((a) => a.provider === provider && isPlan(a));

/** Signing out (removing an account does too): the agent does it, then is asked whether it is, which may take longer than a call usually does. */
export const SIGN_OUT_MS = 60_000;

/** Default sign-ins retain the old provider key; named accounts never overwrite it. */
export function accountKey(provider: Provider, accountId?: string | null): string {
  return accountId && accountId !== "default" ? `${provider}:${accountId}` : provider;
}

/** Scope an existing provider route to one named account. */
export function accountQuery(path: string, accountId?: string | null): string {
  return accountId && accountId !== "default" ? `${path}${path.includes("?") ? "&" : "?"}account=${encodeURIComponent(accountId)}` : path;
}

export { memberAccount } from "@crosstalk/shared";

/** Keep a user's label separate from the detected sign-in identity. */
export function accountDescription(label: string, email?: string | null): string {
  return email && email !== label ? `${label} · ${email}` : label;
}
