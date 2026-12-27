import { expect, test } from "bun:test";
import { deskFor, dropEmptyDesk, waitingAttachments } from "./jobs";

test("a chat left while its message is still going keeps its desk until it's over", () => {
  const id = "send-text";
  const desk = deskFor(id);
  desk.sending = "Sending…";
  dropEmptyDesk(id);
  expect(deskFor(id)).toBe(desk);
  expect(waitingAttachments()).toBe(0);
  desk.sending = null;
  dropEmptyDesk(id);
  expect(desk.jobs.alive).toBe(false);
});
