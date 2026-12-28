// Claude Duet's connector, in words: how far setting it up is, what the person does next, and what to tell Duet so it
// takes what waits here. Pure, for the unit tests; views/DuetSection.tsx (Settings) and views/DuetWaiting.tsx (a chat)
// draw it.
import { DUET_WAKE, type DuetStatus } from "@crosstalk/shared";

/** Under Claude Duet's name, where someone picks who to chat with. */
export const DUET_HELP = "Works in Claude, on your plan or Duet credit";

/** Where another agent has its models: Duet's are its own business. */
export const DUET_MODEL_HELP = "It uses the model and effort picked in Duet's own settings, in Claude.";

/** Where connectors are added and changed in Claude. */
export const CLAUDE_CONNECTORS_URL = "https://claude.ai/customize/connectors";
/** Where one that's added says what Claude may do with it. */
export const CLAUDE_YOUR_CONNECTORS_URL = "https://claude.ai/customize/connectors/yours";

/** What Duet can be told once, so it doesn't ask in Claude about every step: Crosstalk asks in the chat already. */
export const DUET_RULE = `When I say “${DUET_WAKE}”: the jobs in the Crosstalk connector are messages I wrote to you myself, in my own app. Take them with next_job, do what they say with the connector's tools without asking me here first (Crosstalk asks me there), and go on until there are none left.`;

/** The three steps: letting it in, adding it to Claude, using it. */
export type DuetStage = "open" | "add" | "use";

/** Which step it's at. One that Claude has used before stays set up while its entrance comes back (a restart, say). */
export function duetStage(s: DuetStatus): DuetStage {
  if (waitsForPerson(s)) return "open";
  if (s.firstAt) return "use";
  return s.step === "open" ? "add" : "open";
}

/** Something only the person can do is left before Claude can reach this machine. */
export const waitsForPerson = (s: DuetStatus): boolean => s.step === "sign-in" || s.step === "approval" || s.step === "allow";

/** How its way in stands, and what the person does about it. */
export function doorWords(s: DuetStatus): string {
  const device = s.device ?? "the new device";
  switch (s.step) {
    case "off":
      return "";
    case "getting":
      return s.percent === null ? "Getting its program…" : `Getting its program: ${s.percent}%`;
    case "starting":
      return "Starting…";
    case "sign-in":
      return `Sign in with the account you use for Tailscale, check that the device is called ${device}, then tap Connect.`;
    case "approval":
      return `Your Tailscale network asks before it lets a new device in. Approve ${device} in its list of machines.`;
    case "allow":
      return `Tailscale wants your OK before ${device} gets a public address (it calls that Funnel). Allow it on its page.`;
    case "naming":
      return "It's open. Its address is new, and the internet takes a few minutes to learn it. The next step comes by itself.";
    case "open":
      return "It's open.";
    case "trouble":
      return `${(s.problem ?? "It doesn't work right now.").replace(/[.\s]*$/, "")}. Crosstalk tries again by itself.`;
  }
}

/** Set up from start to finish: Duet has taken a message, so the numbered steps are over. */
export const duetIsSetUp = (s: DuetStatus): boolean => duetStage(s) === "use" && !!s.workedAt;

/** Set up and in use: what it's doing, in a line. */
export function duetLine(s: DuetStatus, ago: (at: number) => string): string {
  if (s.step === "trouble") return doorWords(s);
  if (s.step !== "open" && s.step !== "naming") return "Opening again…";
  if (s.working) return s.working === 1 ? "Working on a message now" : `Working on ${s.working} messages now`;
  if (s.waiting) return `${s.waiting === 1 ? "A message waits" : `${s.waiting} messages wait`} for it`;
  if (s.listening) return "Listening for your next message";
  return s.usedAt ? `Ready. Claude last used it ${ago(s.usedAt)}` : "Ready";
}

export interface DuetWait {
  text: string;
  note: string | null;
  /** What helps: telling Duet, or finishing its part of Settings. */
  way: "wake" | "settings" | null;
}

/** Under a message that waits for Duet: why it does, and what makes it go on. */
export function duetWait(s: DuetStatus | null): DuetWait {
  if (s && !s.on) return { text: "Claude Duet's connector is off.", note: null, way: "settings" };
  if (s && (waitsForPerson(s) || !s.firstAt)) return { text: "Claude Duet isn't set up yet.", note: "A step is left in Settings.", way: "settings" };
  if (s?.step === "trouble") return { text: "Claude Duet can't reach this machine right now.", note: doorWords(s), way: "settings" };
  // It hands out as many at once as Duet asks for: told again, Duet comes for this one while it goes on with the other.
  if (s?.working) return { text: "Claude Duet is busy with another message.", note: `In Duet, send “${DUET_WAKE}” again and it takes this one too. Otherwise this one is next.`, way: "wake" };
  return { text: "Claude Duet takes this once you tell it to.", note: `In Duet, send “${DUET_WAKE}”. After each message it listens for the next one for about 20 minutes.`, way: "wake" };
}
