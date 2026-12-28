// What Claude Duet can do through its connector: take the person's messages from Crosstalk as jobs, work in the chat's
// folder on this machine, and answer in the chat. Kept short: every Duet conversation carries this list along.

import type { WebTool } from "./mcpHttp";

export const DUET_INSTRUCTIONS =
  "Crosstalk is the account owner's own app for working on their computer. Messages they write to you there wait here as jobs. When they ask you to do their Crosstalk jobs (or a routine of theirs says so), call next_job and do what the job says with these tools, on their computer, not on yours. Finish each job with finish_job, then call next_job again, until it says there's nothing more.";

const job = { type: "string", description: "The job's id, from next_job" } as const;
const path = (what: string) => ({ type: "string", description: `${what}: relative to the job's folder, or absolute` }) as const;
const look = { readOnlyHint: true, openWorldHint: false } as const;
const act = (destructiveHint: boolean, openWorldHint = false) => ({ readOnlyHint: false, destructiveHint, openWorldHint }) as const;
const object = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false });

export const DUET_TOOLS: WebTool[] = [
  {
    name: "next_job",
    title: "Take the next job",
    description: "Take the next Crosstalk job: a message the account owner wrote to you in one of their Crosstalk chats, with its folder on their computer. Waits a few minutes for one when nothing is there yet, and says when to stop asking.",
    inputSchema: object({}, []),
    annotations: act(false),
  },
  {
    name: "read_file",
    title: "Read a file",
    description: "Read a file on the owner's computer: text with line numbers (2000 lines at a time), or a picture to look at.",
    inputSchema: object({ job, path: path("The file"), offset: { type: "integer", description: "First line (from 1)" }, limit: { type: "integer", description: "How many lines" } }, ["job", "path"]),
    annotations: look,
  },
  {
    name: "list_files",
    title: "List files",
    description: "List a folder on the owner's computer, or find files by name anywhere under it with a glob such as **/*.ts.",
    inputSchema: object({ job, path: path("The folder (default: the job's)"), glob: { type: "string", description: "Only names matching this, in subfolders too" } }, ["job"]),
    annotations: look,
  },
  {
    name: "search_files",
    title: "Search in files",
    description: "Search the text of files on the owner's computer with a regular expression. Gives file, line number and line.",
    inputSchema: object({ job, pattern: { type: "string", description: "Regular expression" }, path: path("Folder or file to search (default: the job's folder)"), glob: { type: "string", description: "Only files matching this, such as *.ts" }, ignore_case: { type: "boolean" } }, ["job", "pattern"]),
    annotations: look,
  },
  {
    name: "edit_file",
    title: "Change a file",
    description: "Replace one piece of a text file on the owner's computer. old_text must be there exactly once (or set replace_all). Read the file first.",
    inputSchema: object({ job, path: path("The file"), old_text: { type: "string" }, new_text: { type: "string" }, replace_all: { type: "boolean" } }, ["job", "path", "old_text", "new_text"]),
    annotations: act(true),
  },
  {
    name: "write_file",
    title: "Write a file",
    description: "Write a whole text file on the owner's computer, new or in place of the old one. For a small change use edit_file.",
    inputSchema: object({ job, path: path("The file"), content: { type: "string" } }, ["job", "path", "content"]),
    annotations: act(true),
  },
  {
    name: "run_command",
    title: "Run a command",
    description: "Run a shell command on the owner's computer, in the job's folder, and get its output. One that takes longer than about three minutes goes on: keep_waiting gives the rest.",
    inputSchema: object({ job, command: { type: "string" }, timeout_seconds: { type: "integer", description: "When to stop it (default 120, at most 1800)" } }, ["job", "command"]),
    annotations: act(true, true),
  },
  {
    name: "keep_waiting",
    title: "Keep waiting",
    description: "Go on waiting for something that isn't done yet: a command that's still running, or the owner's OK or answer. Only when a tool told you to, with the id it gave.",
    inputSchema: object({ job, id: { type: "string" } }, ["job", "id"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "update_plan",
    title: "Show the plan",
    description: "Show the owner your plan for a longer job as a list of steps, and update it as you go. Send the whole list each time.",
    inputSchema: object({ job, steps: { type: "array", items: { type: "object", properties: { step: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "completed"] } }, required: ["step", "status"] } } }, ["job", "steps"]),
    annotations: act(false),
  },
  {
    name: "say",
    title: "Write in the chat",
    description: "Write a short line in the Crosstalk chat while you work, so the owner sees how it's going: before the first step, and when there's something to tell. The answer itself goes with finish_job.",
    inputSchema: object({ job, text: { type: "string" } }, ["job", "text"]),
    annotations: act(false),
  },
  {
    name: "ask_owner",
    title: "Ask in the chat",
    description: "Ask the owner one question in the Crosstalk chat and wait for the answer. Only when you can't go on without it.",
    inputSchema: object({ job, question: { type: "string" }, options: { type: "array", items: { type: "string" }, description: "Up to four short answers to pick from; they can also write their own" } }, ["job", "question"]),
    annotations: act(false),
  },
  {
    name: "read_chat",
    title: "Read the chat so far",
    description: "Read what was said and done in the job's Crosstalk chat before this message. Only when the job says so.",
    inputSchema: object({ job }, ["job"]),
    annotations: look,
  },
  {
    name: "finish_job",
    title: "Finish the job",
    description: "Give the job's answer, which the owner reads in the Crosstalk chat (Markdown), and end the job. Say what you did, what you checked and what's left. Then call next_job.",
    inputSchema: object({ job, answer: { type: "string" } }, ["job", "answer"]),
    annotations: act(false),
  },
];
