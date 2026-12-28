// Settings → Accounts → Claude Duet: the switch for its connector, then the three steps until Duet can work here, one
// at a time: letting it in (Tailscale), adding it to Claude, telling Duet to start. Set up, it's one line and how to
// wake it. What the steps say is duet.ts.
import { useEffect, useId, useState, type ReactNode } from "react";
import { Check, Copy, ExternalLink, KeyRound, Plus, Trash2 } from "lucide-react";
import { DUET_URL, DUET_WAKE, PROVIDER_INFO, type DuetStatus } from "@crosstalk/shared";
import { api, ApiError } from "../api";
import { CLAUDE_CONNECTORS_URL, CLAUDE_YOUR_CONNECTORS_URL, DUET_RULE, doorWords, duetIsSetUp, duetLine, duetStage, waitsForPerson, type DuetStage } from "../duet";
import { useStore } from "../store";
import { ProviderAvatar, Switch, copyText, timeAgo } from "../ui";
import { useReconnected } from "../useReconnected";
import { NewChatDialog } from "./AgentScreen";
import { useMachineName } from "./MachinePicker";
import { ConfirmDialog } from "./SmallDialogs";

const STAGES: DuetStage[] = ["open", "add", "use"];
const TITLES: Record<DuetStage, string> = { open: "Let it in", add: "Add it to Claude", use: "Give it something to do" };

export function DuetSection() {
  const machine = useMachineName();
  const duet = useStore((s) => s.duet);
  const loadDuet = useStore((s) => s.loadDuet);
  const toast = useStore((s) => s.toast);
  // A hub older than this has no connector: nothing is shown for it then.
  const [there, setThere] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const help = useId();
  const load = () =>
    loadDuet().then(
      () => setThere(true),
      (e) => setThere((was) => (e instanceof ApiError && e.status === 404 ? false : was)),
    );
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps
  useReconnected(() => void load());
  if (!duet || there === false) return <section className="acct-group settings-target" id="agent-duet" />;
  const turn = async (on: boolean) => {
    setBusy(true);
    try {
      await api<DuetStatus>("PUT", "/api/duet", { on });
      await loadDuet();
    } catch (e) {
      toast("error", e instanceof ApiError ? e.message : "Couldn't reach the machine. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="acct-group settings-target" id="agent-duet" aria-label={PROVIDER_INFO.duet.name}>
      <h2 className="settings-heading">{PROVIDER_INFO.duet.name}</h2>
      <div className="card duet-card">
        <div className="duet-top">
          <ProviderAvatar provider="duet" size="sm" />
          <div className="duet-top-text">
            <div className="duet-title">Duet as an agent in your chats</div>
            <div className="help" id={help}>
              It works in a chat's folder on {machine} and asks for your OK there, like the others. It thinks in Claude, on your plan or your Duet credit.
            </div>
          </div>
          <Switch checked={duet.on} disabled={busy} onChange={(on) => void turn(on)} label="Claude Duet as an agent in your chats" describedBy={help} />
        </div>
        {duet.on && <Steps duet={duet} machine={machine} />}
      </div>
    </section>
  );
}

function Steps({ duet, machine }: { duet: DuetStatus; machine: string }) {
  const at = duetStage(duet);
  // Set up: no more numbered steps, only how it is.
  if (duetIsSetUp(duet))
    return (
      <>
        <p className={`duet-line${duet.step === "trouble" ? " bad" : ""}`} role="status">
          {duetLine(duet, timeAgo)}
        </p>
        {duet.problem && duet.step !== "trouble" && <p className="small duet-problem">{duet.problem}</p>}
        <UseIt />
        <More duet={duet} />
      </>
    );
  return (
    <>
      <ol className="duet-steps">
        {STAGES.map((stage, i) => {
          const done = STAGES.indexOf(at) > i;
          return (
            <li key={stage} className={done ? "done" : stage === at ? "now" : "later"} aria-current={stage === at ? "step" : undefined}>
              <span className="duet-num" {...(done ? { role: "img", "aria-label": "Done" } : { "aria-hidden": true })}>
                {done ? <Check size={13} /> : i + 1}
              </span>
              <div className="duet-step">
                <div className="duet-title">{TITLES[stage]}</div>
                {stage === at && (stage === "open" ? <LetIn duet={duet} machine={machine} /> : stage === "add" ? <AddToClaude duet={duet} /> : <FirstUse />)}
              </div>
            </li>
          );
        })}
      </ol>
      <More duet={duet} />
    </>
  );
}

/** The way in: what's going on, and Tailscale's page while it waits for the person. */
function LetIn({ duet, machine }: { duet: DuetStatus; machine: string }) {
  const waits = waitsForPerson(duet);
  return (
    <>
      {duet.step === "sign-in" && (
        <p className="help">Duet works on Anthropic's side, so it needs an address it can reach. This adds one small device to your Tailscale network. Its public address leads only to this connector, never to the rest of Crosstalk or {machine}.</p>
      )}
      <p className={`small${duet.step === "trouble" ? " duet-problem" : ""}`} role="status">
        {doorWords(duet)}
      </p>
      {waits && duet.link && (
        <a className="btn primary" href={duet.link} target="_blank" rel="noreferrer">
          <ExternalLink size={15} aria-hidden /> Open Tailscale
        </a>
      )}
    </>
  );
}

/** A key as the screen shows it: its first letters, so it's known again. Copy has the rest. */
const hidden = (key: string) => `${key.slice(0, 3)}${"•".repeat(16)}`;

/** What goes into Claude's form, in its order, with its own words for each field. */
function AddToClaude({ duet }: { duet: DuetStatus }) {
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [other, setOther] = useState(false);
  const otherId = useId();
  const load = () => {
    setError("");
    api<{ key: string }>("GET", "/api/duet/key").then(
      (r) => setKey(r.key),
      (e) => setError(e instanceof ApiError ? e.message : "Couldn't reach the machine."),
    );
  };
  useEffect(load, [duet.device, duet.hasKey]);
  return (
    <ol className="duet-form">
      <li>
        Open Claude's connectors with the account whose plan or credit Duet uses. Tap <b>Add</b>, then <b>Add custom connector</b>.
        <a className="btn primary" href={CLAUDE_CONNECTORS_URL} target="_blank" rel="noreferrer">
          <ExternalLink size={15} aria-hidden /> Open connectors
        </a>
      </li>
      <li>
        Paste this address, then tap <b>Continue</b>.
        <CopyLine label="Address" text={duet.address ?? ""} />
      </li>
      <li>
        As the <b>Sign-in method</b>, choose <b>API key</b> and paste this key. Then tap <b>Add</b>.
        {key ? <CopyLine label="Key" text={key} shown={hidden(key)} /> : error && <Again error={error} onAgain={load} />}
        {key && (
          <>
            <button type="button" className="btn small ghost duet-other" aria-expanded={other} aria-controls={otherId} onClick={() => setOther((o) => !o)}>
              No “API key” there?
            </button>
            <div id={otherId} hidden={!other}>
              Choose <b>No sign-in</b>. Under <b>Request headers</b>, add <b>authorization</b> with this value:
              <CopyLine label="Header value" text={`Bearer ${key}`} shown={`Bearer ${hidden(key)}`} />
            </div>
          </>
        )}
      </li>
    </ol>
  );
}

/** The first time: letting it use the tools without asking in Claude, then its first message. */
function FirstUse() {
  return (
    <>
      <p className="small">
        Claude has the connector. Open <b>Crosstalk</b> among your connectors there and set its tools to <b>Always allow</b>. Crosstalk asks you in the chat what Duet may do here, so Claude doesn't have to ask as well.
      </p>
      <a className="btn" href={CLAUDE_YOUR_CONNECTORS_URL} target="_blank" rel="noreferrer">
        <ExternalLink size={15} aria-hidden /> Open connectors
      </a>
      <UseIt />
    </>
  );
}

function Again({ error, onAgain }: { error: string; onAgain: () => void }) {
  return (
    <p className="small duet-problem" role="alert">
      {error}{" "}
      <button className="btn small" onClick={onAgain}>
        Try again
      </button>
    </p>
  );
}

/** How a message gets to Duet, and the rule that saves it from asking twice. */
function UseIt() {
  const [starting, setStarting] = useState(false);
  const [rule, setRule] = useState(false);
  const ruleId = useId();
  return (
    <>
      <p className="small">Start a chat with it and write your message. Then tell Duet to take it:</p>
      <CopyLine label="What to send Duet" text={DUET_WAKE} />
      <div className="row wrap duet-actions">
        <button className="btn primary" onClick={() => setStarting(true)}>
          <Plus size={15} aria-hidden /> New chat
        </button>
        <a className="btn" href={DUET_URL} target="_blank" rel="noreferrer">
          <ExternalLink size={15} aria-hidden /> Open Duet
        </a>
        <button className="btn ghost" aria-expanded={rule} aria-controls={ruleId} onClick={() => setRule((r) => !r)}>
          If it asks too often
        </button>
      </div>
      <div id={ruleId} hidden={!rule}>
        <p className="help">Add this to the rules in Duet's settings. Duet then knows that these messages are yours.</p>
        <CopyLine label="Rule for Duet" text={DUET_RULE} wrap />
      </div>
      {starting && <NewChatDialog target={{ kind: "service", provider: "duet", account: "claude", model: "duet", label: PROVIDER_INFO.duet.name }} onClose={() => setStarting(false)} />}
    </>
  );
}

/** Something to copy, with its button beside it. `shown`: what's drawn in its place (a key), cut short if need be; `wrap`: a text to read. */
function CopyLine({ label, text, shown, wrap = false }: { label: string; text: string; shown?: string; wrap?: boolean }): ReactNode {
  const [said, setSaid] = useState<"" | "yes" | "no">("");
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(""), 2000);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <div className={`duet-copy${wrap ? " text" : shown ? "" : " whole"}`}>
      <span className={wrap ? "small" : "mono"}>{shown ?? text}</span>
      <button type="button" className="btn small" aria-label={`Copy: ${label}`} onClick={() => void copyText(text).then((ok) => setSaid(ok ? "yes" : "no"))}>
        {said === "yes" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
        <span role="status">{said === "yes" ? "Copied" : said === "no" ? "Couldn't copy" : "Copy"}</span>
      </button>
    </div>
  );
}

/** What's seldom needed: another key, and taking it all away. */
function More({ duet }: { duet: DuetStatus }) {
  const loadDuet = useStore((s) => s.loadDuet);
  const [asking, setAsking] = useState<"key" | "remove" | null>(null);
  return (
    <>
      <div className="row wrap duet-actions duet-more">
        {!!duet.firstAt && (
          <button className="btn small ghost" onClick={() => setAsking("key")}>
            <KeyRound size={13} aria-hidden /> New key
          </button>
        )}
        <button className="btn small ghost" onClick={() => setAsking("remove")}>
          <Trash2 size={13} aria-hidden /> Remove
        </button>
      </div>
      {asking === "key" && (
        <ConfirmDialog title="Make a new key?" confirmLabel="Make a new key" workingLabel="Making it…" onConfirm={async () => (await api("POST", "/api/duet/key"), await loadDuet())} onClose={() => setAsking(null)}>
          The connector in Claude stops working until you remove it there and add it again with the new key. Its address stays the same.
        </ConfirmDialog>
      )}
      {asking === "remove" && (
        <ConfirmDialog title="Remove Claude Duet's connector?" confirmLabel="Remove" workingLabel="Removing…" onConfirm={async () => (await api("DELETE", "/api/duet"), await loadDuet())} onClose={() => setAsking(null)}>
          It takes {duet.device} out of your Tailscale network and forgets the key. Your chats stay. To use Duet here again, you set it up from the start. Remove the connector in Claude, too.
        </ConfirmDialog>
      )}
    </>
  );
}
