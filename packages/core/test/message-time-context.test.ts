import { expect, it } from "vitest";
import { latestUserMessageTime, withMessageTime } from "../src/message-time-context.js";

it("derives exact inter-message time from persisted UTC metadata", () => {
  const first = { role: "user", created_at: "2026-12-08T14:00:00.000Z" };
  const last = { role: "user", created_at: "2026-12-08T14:17:42.000Z" };
  const message = { role: "user" as const, content: "Начинай" };
  const timed = withMessageTime(message, first, latestUserMessageTime([first, last]));
  expect(timed.content).toContain('"milliseconds_before_latest_user_message":1062000');
  expect(message.content).toBe("Начинай");
  expect(withMessageTime(message, { role: "user" }, undefined)).toEqual(message);
});
