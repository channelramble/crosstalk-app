// Another plan for Claude Code or Codex, even while Main is signed out. Adding one never changes a chat or its account.
import { useRef, useState, type RefObject } from "react";
import { Plus } from "lucide-react";
import { CHAT_PROVIDERS, PROVIDER_INFO, type AgentAccount, type ChatProvider, type Provider } from "@crosstalk/shared";
import { accountKey } from "../accounts";
import { api } from "../api";
import { openSignIn } from "../signInSheet";
import { hubStore, useStore } from "../store";
import { useMachineName } from "./MachinePicker";
import { NameDialog } from "./SmallDialogs";

/** Whose plans can be added here. */
export const addsPlans = (p: Provider): p is ChatProvider => (CHAT_PROVIDERS as readonly Provider[]).includes(p);
const planOf = (p: ChatProvider) => (p === "claude" ? "Claude" : "ChatGPT");

export function AddPlanAccountButton({ provider }: { provider: ChatProvider }) {
  const ready = useStore((s) => !!s.providers[provider]?.installed && s.signIns !== null);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!ready) return null;
  return (
    <>
      <button ref={button} type="button" className="btn block add-plan" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Plus size={16} aria-hidden /> Add {planOf(provider)} account
      </button>
      {open && <AddPlanAccount provider={provider} opener={button} onClose={() => setOpen(false)} />}
    </>
  );
}

/** `opener`: the button it was asked for with. The keyboard goes back there, unless the new account's own row is on the screen. */
export function AddPlanAccount({ provider, opener, onClose }: { provider: ChatProvider; opener: RefObject<HTMLElement | null>; onClose: () => void }) {
  // The name, the new account and the sign-in all belong to the machine the dialog opened on.
  const current = useMachineName();
  const [{ machineKey, machine }] = useState(() => ({ machineKey: useStore.getState().active, machine: current }));
  return (
    <NameDialog
      title={`Add ${planOf(provider)} account`}
      label="Account name"
      value=""
      maxLength={40}
      placeholder="e.g. Personal or Work"
      help={`Give this ${planOf(provider)} plan a name, then sign in to ${PROVIDER_INFO[provider].name} with its email. Your other accounts stay signed in. You can choose which one answers each chat.`}
      saveLabel="Save and sign in"
      onSave={async (label) => {
        const store = hubStore(machineKey);
        if (!store) throw new Error(`${machine} is no longer connected`);
        const added = await api<AgentAccount>("POST", "/api/accounts", { provider, label }, store.getState().conn);
        // A lost account-list request mustn't turn a successful creation into a second attempt.
        const key = accountKey(provider, added.id);
        store.setState((s) => s.accounts[key] ? s : { accounts: { ...s.accounts, [key]: added } });
        void store.getState().refreshAccounts().catch(() => {});
        openSignIn({
          provider, account: added.id, accountLabel: added.label, machineKey, machine, added: true,
          focusAfter: () => document.querySelector<HTMLElement>(`[data-account="${key}"] button, button[data-switch-account="${key}"]`) ?? opener.current,
        });
      }}
      onClose={onClose}
    />
  );
}
