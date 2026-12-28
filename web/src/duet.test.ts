import { describe, expect, test } from "bun:test";
import { DUET_ACCOUNT, DUET_WAKE, settingsPath, type AgentAccount, type DuetStatus, type Member } from "@crosstalk/shared";
import { accountGroups } from "./accountsList";
import { agentSections, choiceWords } from "./chatSettings";
import { DUET_HELP, DUET_RULE, doorWords, duetIsSetUp, duetLine, duetStage, duetWait } from "./duet";
import { groupAgentOptions } from "./groupChat";
import { chatStarters } from "./newChat";
import { statusWords } from "./statusWords";
import { switchRows } from "./switchAgent";

const status = (s: Partial<DuetStatus> = {}): DuetStatus => ({ on: true, step: "open", device: "door-abcde", link: null, address: "https://door-abcde.tail0000.ts.net/mcp", problem: null, percent: null, hasKey: true, firstAt: null, usedAt: null, workedAt: null, listening: false, waiting: 0, working: 0, ...s });
const inUse = (s: Partial<DuetStatus> = {}) => status({ firstAt: 1, usedAt: 2, workedAt: 2, ...s });
const ago = () => "2 min ago";

describe("setting it up", () => {
  test("one step at a time: let it in, add it, use it", () => {
    for (const step of ["getting", "starting", "sign-in", "approval", "allow", "naming", "trouble"] as const) expect(duetStage(status({ step }))).toBe("open");
    expect(duetStage(status())).toBe("add");
    expect(duetStage(status({ firstAt: 1 }))).toBe("use");
    // Claude has it, and nothing was given to it yet: the steps stay until Duet took a message.
    expect(duetIsSetUp(status({ firstAt: 1, usedAt: 1 }))).toBe(false);
    expect(duetIsSetUp(inUse())).toBe(true);
  });

  test("it stays set up while its way in comes back, and goes back a step when the person has to do something", () => {
    for (const step of ["getting", "starting", "naming", "trouble"] as const) expect(duetStage(inUse({ step }))).toBe("use");
    for (const step of ["sign-in", "approval", "allow"] as const) expect(duetStage(inUse({ step }))).toBe("open");
  });

  test("every step says what happens or what to do, and names the device to look for", () => {
    expect(doorWords(status({ step: "getting", percent: 40 }))).toBe("Getting its program: 40%");
    expect(doorWords(status({ step: "getting" }))).toBe("Getting its program…");
    for (const step of ["sign-in", "approval", "allow"] as const) expect(doorWords(status({ step }))).toContain("door-abcde");
    expect(doorWords(status({ step: "trouble", problem: "The internet can't be reached." }))).toBe("The internet can't be reached. Crosstalk tries again by itself.");
  });

  test("in use: what it's doing, the most telling first", () => {
    expect(duetLine(inUse({ working: 1, waiting: 2, listening: true }), ago)).toBe("Working on a message now");
    expect(duetLine(inUse({ waiting: 2 }), ago)).toBe("2 messages wait for it");
    expect(duetLine(inUse({ waiting: 1 }), ago)).toBe("A message waits for it");
    expect(duetLine(inUse({ listening: true }), ago)).toBe("Listening for your next message");
    expect(duetLine(inUse(), ago)).toBe("Ready. Claude last used it 2 min ago");
    expect(duetLine(inUse({ step: "starting" }), ago)).toBe("Opening again…");
  });

  test("the rule for Duet says the words that wake it, and whose the messages are", () => {
    expect(DUET_RULE).toContain(`“${DUET_WAKE}”`);
    expect(DUET_RULE).toContain("messages I wrote to you myself");
  });
});

describe("a message that waits", () => {
  test("tells how to wake Duet, or that it's busy", () => {
    expect(duetWait(inUse())).toMatchObject({ way: "wake", note: expect.stringContaining(DUET_WAKE) });
    // Nothing known yet (an app that just opened): the usual way on.
    expect(duetWait(null).way).toBe("wake");
    expect(duetWait(inUse({ working: 1 }))).toMatchObject({ text: "Claude Duet is busy with another message.", note: expect.stringContaining(`send “${DUET_WAKE}” again`), way: "wake" });
  });

  test("leads to Settings while something is left there", () => {
    for (const s of [status({ on: false, step: "off" }), status(), inUse({ step: "sign-in" }), inUse({ step: "trouble", problem: "No internet." })]) expect(duetWait(s).way).toBe("settings");
  });

  test("nobody works on it: the chat's line says it waits", () => {
    const member = { status: "queued", statusDetail: "Waiting for Claude Duet", provider: "duet" } as Member;
    expect(statusWords(member, []).text).toBe("Waiting for Claude Duet");
  });
});

describe("where agents are picked", () => {
  const duet = { provider: "duet", id: DUET_ACCOUNT, label: "Claude Duet", kind: "endpoint", signedIn: true, createdAt: 0, endpoint: { baseUrl: "https://claude.ai", models: ["duet"], protocol: "chat" } } as unknown as AgentAccount;
  const claude = { provider: "claude", id: "default", label: "Main", kind: "signin", signedIn: true, createdAt: 0 } as unknown as AgentAccount;
  const providers = { claude: { installed: true, signedIn: true } };

  test("New chat and Switch agent name it like an agent, not like a service on a server", () => {
    const { agents, services } = chatStarters({ ready: ["claude"], accounts: [claude, duet] });
    expect(agents.map((r) => [r.title, r.help])).toContainEqual(["Claude Duet", DUET_HELP]);
    expect(services).toEqual([]);
    const row = switchRows({ accounts: [claude, duet], providers }).find((r) => r.provider === "duet")!;
    expect(row).toMatchObject({ title: "Claude Duet", name: "Claude Duet", help: DUET_HELP, where: null, goesTo: "Anthropic", why: null });
  });

  test("a group chat doesn't offer it, nor tell people to add it for another agent", () => {
    expect(switchRows({ accounts: [claude, duet], providers, group: true }).some((r) => r.provider === "duet")).toBe(false);
    expect(groupAgentOptions({ accounts: [claude, duet], providers }).left).toEqual([]);
  });

  test("Accounts has its own part for it, so it isn't among the services too", () => {
    expect(accountGroups([claude, duet]).flatMap((g) => g.accounts).map((a) => a.provider)).toEqual(["claude"]);
  });

  test("a chat's settings leave out what's picked in Duet", () => {
    expect(agentSections("duet", false)).toEqual(["answers", "may"]);
    expect(choiceWords("duet" as never, { model: "duet", effort: "", permissionMode: "ask" }, [], { permissions: true })).toBe("Asks first");
  });

  test("its place in Settings is named the way the page draws it", () => expect(settingsPath("agent-duet")).toBe("Settings → Accounts → Claude Duet"));
});
