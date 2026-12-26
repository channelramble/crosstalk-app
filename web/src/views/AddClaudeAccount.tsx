// A separate Claude plan, even while Main is signed out. Adding one never changes a chat or its account.
import { useState } from "react";
import { Plus } from "lucide-react";
import type { AgentAccount } from "@crosstalk/shared";
import { accountKey } from "../accounts";
import { api } from "../api";
import { openSignIn } from "../signInSheet";
import { hubStore, useStore } from "../store";
import { useMachineName } from "./MachinePicker";
import { NameDialog } from "./SmallDialogs";

export function AddClaudeAccountButton() {
  const ready = useStore((s) => !!s.providers.claude?.installed && s.signIns !== null);
  const [open, setOpen] = useState(false);
  if (!ready) return null;
  return (
    <>
      <button type="button" className="btn block add-claude" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Plus size={16} aria-hidden /> Add Claude account
      </button>
      {open && <AddClaudeAccount onClose={() => setOpen(false)} />}
    </>
  );
}

export function AddClaudeAccount({ onClose }: { onClose: () => void }) {
  // The name, the new account and the sign-in all belong to the machine the dialog opened on.
  const current = useMachineName();
  const [{ machineKey, machine }] = useState(() => ({ machineKey: useStore.getState().active, machine: current }));
  return (
    <NameDialog
      title="Add Claude account"
      label="Account name"
      value=""
      maxLength={40}
      placeholder="e.g. Personal or Work"
      help="Give this Claude plan a name, then sign in with its email. Your other accounts stay signed in. You can choose which one answers each chat."
      saveLabel="Save and sign in"
      onSave={async (label) => {
        const store = hubStore(machineKey);
        if (!store) throw new Error(`${machine} is no longer connected`);
        const added = await api<AgentAccount>("POST", "/api/accounts", { provider: "claude", label }, store.getState().conn);
        // A lost account-list request mustn't turn a successful creation into a second attempt.
        const key = accountKey("claude", added.id);
        store.setState((s) => s.accounts[key] ? s : { accounts: { ...s.accounts, [key]: added } });
        void store.getState().refreshAccounts().catch(() => {});
        openSignIn({
          provider: "claude", account: added.id, accountLabel: added.label, machineKey, machine,
          focusAfter: () => document.querySelector<HTMLElement>(`[data-account="${key}"] button, button[data-switch-account="${key}"]`),
        });
      }}
      onClose={onClose}
    />
  );
}
