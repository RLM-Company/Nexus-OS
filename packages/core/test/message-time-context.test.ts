import { expect, it } from "vitest";
import { latestUserMessageTime, messageTimeContext } from "../src/message-time-context.js";

it("derives exact inter-message time from persisted UTC metadata", () => {
  const first = { role: "user", created_at: "2026-12-08T14:00:00.000Z" };
  const last = { role: "user", created_at: "2026-12-08T14:17:42.000Z" };
  expect(latestUserMessageTime([first, last])).toBe(Date.parse(last.created_at));
  const table = messageTimeContext([first, last]);
  expect(table).toContain('"milliseconds_before_latest_user_message":1062000');
  expect(table).toContain('"from_end":1');
  expect(table).toContain('"from_end":0');
  expect(messageTimeContext([{ role: "user" }])).toBe("");
});

it("limits timestamp context to eight recent messages and excludes message text", () => {
  const messages = Array.from({ length: 10 }, (_, index) => ({
    role: "user",
    content: "private text " + index,
    created_at: new Date(Date.UTC(2026, 11, 8, 14, index)).toISOString()
  }));
  const table = messageTimeContext(messages);
  expect(table).not.toContain("private text");
  expect(table.match(/"created_at_utc"/g)).toHaveLength(8);
  expect(table).not.toContain("14:01:00");
  expect(table).toContain("14:02:00");
});
