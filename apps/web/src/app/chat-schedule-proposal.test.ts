import { expect, it } from "vitest";
import { parseScheduleProposal } from "./chat-schedule-proposal";
it("validates the proposed schedule without executing or accepting extra authority", () => {
  const reminder = { kind: "reminder", text: "Check", delay_minutes: 10 };
  expect(parseScheduleProposal(JSON.stringify(reminder))).toEqual(reminder);
  for (const extra of [
    { email: "someone@example.com" },
    { chat_id: "foreign" },
    { delay_minutes: 0 },
    { due_at: "2026-12-09T10:00:00.000Z" },
    { repeat_minutes: 0 }
  ])
    expect(parseScheduleProposal(JSON.stringify({ ...reminder, ...extra }))).toBeNull();
});
