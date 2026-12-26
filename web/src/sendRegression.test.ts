import { expect, test } from "bun:test";
import { deskFor, dropEmptyDesk, waitingAttachments } from "./jobs";

test("leaving a chat while a text-only send is pending keeps the same send lock until it settles", async () => {
  const id = "send-text";
  const desk = deskFor(id);
  let finish!: (sent: boolean) => void;
  const flight = { text: "A draft", done: new Promise<boolean>((resolve) => { finish = resolve; }) };
  desk.sending = flight;
  try {
    dropEmptyDesk(id);
    expect(deskFor(id).sending).toBe(flight);
    expect(waitingAttachments()).toBe(0);
  } finally {
    finish(true);
    await flight.done;
    desk.sending = null;
    dropEmptyDesk(id);
  }
  expect(desk.jobs.alive).toBe(false);
});
