import { NotificationStore, openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { SupportQueue } from "../src/support-queue.js";

it("surfaces support replies in the existing private notification center", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const queue = new SupportQueue(db.sqlite);
    const ticket = queue.create("alice", "site", {
      client_request_id: "notify-support-001",
      subject: "Notification fixture",
      category: "account",
      message: "Owner message is private"
    });
    queue.respond("tech", ticket.id, 1, "Support response is private", true);
    const notifications = new NotificationStore(db.sqlite);
    const result = notifications.list("alice");
    const item = result.items.find((entry) => entry.source === "support");
    expect(item).toMatchObject({
      id: `support:${ticket.id}:2`,
      kind: "support_reply",
      title: "Новый ответ поддержки",
      priority: "action_required",
      read: false
    });
    expect(item?.title).not.toContain("Support response is private");
    expect(notifications.mark("alice", [item!.id])).toBe(1);
    expect(notifications.list("alice").items.find((entry) => entry.id === item!.id)?.read).toBe(
      true
    );
  } finally {
    db.close();
  }
});
