import {
  GeneralChatStore,
  NotificationStore,
  openDatabase,
  runMigrations,
  ScheduledDispatchStore
} from "@cosmora/db";
import { describe, expect, it } from "vitest";
import { dispatchScheduledChat } from "../src/scheduled-chat-dispatch.js";

describe("automatic chat schedules", () => {
  it("uses the same occurrence id after interruption and coalesces missed repeats", async () => {
    const db = openDatabase(":memory:");
    try {
      await runMigrations(db);
      const now = "2026-12-08T10:35:00.000Z";
      const store = new ScheduledDispatchStore(db.sqlite, () => now);
      const chats = new GeneralChatStore(db.sqlite);
      const chat = chats.createChat("Test", "initial", "owner");
      chats.cancelRun(chat.run.id, "owner");
      const schedule = store.create({
        ownerId: "owner",
        clientRequestId: "schedule",
        chatId: chat.chat.id,
        projectId: null,
        kind: "message",
        mode: "once",
        dueAt: "2026-12-08T10:00:00.000Z",
        payload: { text: "Check", automatic: "chat", interval_minutes: 15 }
      });
      const pending = store.beginAutomatic(schedule, now)!;
      const accepted = chats.createMessage(chat.chat.id, "Check", pending.id, "owner")!;
      expect(dispatchScheduledChat(store, chats, schedule, now, () => false)).toBe(true);
      expect(store.occurrences("owner")[0]).toMatchObject({
        run_id: accepted.run.id,
        state: "dispatched"
      });
      expect(store.get(schedule.id, "owner")?.due_at).toBe("2026-12-08T10:45:00.000Z");
      expect(dispatchScheduledChat(store, chats, schedule, now, () => false)).toBe(false);
      expect(store.dueAutomatic("2026-12-08T11:00:00.000Z")).toEqual([]);
      expect(
        chats.listMessages(chat.chat.id, "owner").filter((m) => m.content === "Check")
      ).toHaveLength(1);
      expect(store.occurrences("foreign")).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("creates a reminder without a chat or model run and keeps the notification owner scoped", async () => {
    const db = openDatabase(":memory:");
    try {
      await runMigrations(db);
      const now = "2026-12-08T10:00:00.000Z";
      const store = new ScheduledDispatchStore(db.sqlite, () => now);
      const chats = new GeneralChatStore(db.sqlite);
      const schedule = store.create({
        ownerId: "owner",
        clientRequestId: "reminder",
        chatId: null,
        projectId: null,
        kind: "message",
        mode: "once",
        dueAt: now,
        payload: { text: "Reminder", automatic: "reminder" }
      });
      expect(dispatchScheduledChat(store, chats, schedule, now, () => true)).toBe(false);
      expect(dispatchScheduledChat(store, chats, schedule, now, () => false)).toBe(true);
      expect(dispatchScheduledChat(store, chats, schedule, now, () => false)).toBe(false);
      expect(chats.listChats("owner")).toEqual([]);
      const notices = new NotificationStore(db.sqlite);
      expect(notices.list("owner").items).toContainEqual(
        expect.objectContaining({ title: "Reminder", source: "task" })
      );
      expect(notices.list("foreign").items).toEqual([]);
    } finally {
      db.close();
    }
  });
});
