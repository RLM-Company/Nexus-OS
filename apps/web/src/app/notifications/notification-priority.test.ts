import { expect, it } from "vitest";
import { prioritizeNotifications } from "./notification-priority";

it("promotes only unread actionable notices without mutating the feed or duplicating events", () => {
  const items = [
    { id: "new", read: false, priority: "normal" as const },
    { id: "old-read", read: true, priority: "action_required" as const },
    { id: "blocked", read: false, priority: "action_required" as const },
    { id: "legacy", read: false }
  ];
  expect(prioritizeNotifications(items).map((item) => item.id)).toEqual([
    "blocked",
    "new",
    "old-read",
    "legacy"
  ]);
  expect(items[0]!.id).toBe("new");
});
