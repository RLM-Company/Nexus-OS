import {
  GeneralChatStore,
  NotificationStore,
  openDatabase,
  runMigrations,
  ScheduledDispatchError,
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

describe("explicit run now", () => {
  it("queues a separate one-off reminder, preserves cadence and deduplicates retries", async () => {
    const db = openDatabase(":memory:");
    try {
      await runMigrations(db);
      const now = "2026-12-08T10:00:00.000Z";
      const store = new ScheduledDispatchStore(db.sqlite, () => now);
      const chats = new GeneralChatStore(db.sqlite);
      const source = store.create({
        ownerId: "owner",
        clientRequestId: "original",
        chatId: null,
        projectId: null,
        kind: "message",
        mode: "daily",
        dueAt: "2026-12-08T11:00:00.000Z",
        payload: { text: "Check", automatic: "reminder", interval_minutes: 60 }
      });
      expect(() => store.queueRunNow(source.id, "foreign", "request")).toThrow(
        ScheduledDispatchError
      );
      const child = store.queueRunNow(source.id, "owner", "request");
      expect(child).toMatchObject({
        due_at: now,
        mode: "once",
        payload: { automatic: "reminder", manual_parent_id: source.id }
      });
      expect(child.payload.interval_minutes).toBeUndefined();
      expect(store.queueRunNow(source.id, "owner", "request").id).toBe(child.id);
      expect(() => store.queueRunNow(source.id, "owner", "different")).toThrow(
        ScheduledDispatchError
      );
      expect(dispatchScheduledChat(store, chats, child, now, () => true)).toBe(false);
      expect(dispatchScheduledChat(store, chats, child, now, () => false)).toBe(true);
      expect(store.get(source.id, "owner")).toEqual(source);
      expect(store.get(child.id, "owner")?.status).toBe("dispatched");
      expect(store.queueRunNow(source.id, "owner", "request").id).toBe(child.id);
      expect(store.occurrences("owner")).toHaveLength(1);
      const notices = new NotificationStore(db.sqlite);
      expect(notices.list("owner").items).toContainEqual(
        expect.objectContaining({ title: "Внеплановое напоминание: Check", priority: "normal" })
      );
      expect(notices.list("foreign").items).toEqual([]);
      expect(chats.listChats("owner")).toEqual([]);
      store.cancel(source.id, "owner");
      expect(() => store.queueRunNow(source.id, "owner", "new")).toThrow(ScheduledDispatchError);
    } finally {
      db.close();
    }
  });

  it("prevents an overlapping scheduled request while a manual chat run is active", async () => {
    const db = openDatabase(":memory:");
    try {
      await runMigrations(db);
      let now = "2026-12-08T10:00:00.000Z";
      const store = new ScheduledDispatchStore(db.sqlite, () => now);
      const chats = new GeneralChatStore(db.sqlite);
      const chat = chats.createChat("Test", "initial", "owner");
      chats.cancelRun(chat.run.id, "owner");
      const source = store.create({
        ownerId: "owner",
        clientRequestId: "original-chat",
        chatId: chat.chat.id,
        projectId: null,
        kind: "message",
        mode: "once",
        dueAt: "2026-12-08T11:00:00.000Z",
        payload: { text: "Check", automatic: "chat", interval_minutes: 60 }
      });
      const child = store.queueRunNow(source.id, "owner", "request");
      expect(dispatchScheduledChat(store, chats, child, now, () => false)).toBe(true);
      const runId = store.occurrences("owner")[0]!.run_id!;
      expect(store.get(source.id, "owner")).toEqual(source);
      now = source.due_at;
      expect(store.dueAutomatic(now)).toEqual([]);
      expect(dispatchScheduledChat(store, chats, source, now, () => false)).toBe(false);
      chats.cancelRun(runId, "owner");
      expect(store.dueAutomatic(now).map((item) => item.id)).toEqual([source.id]);
      expect(dispatchScheduledChat(store, chats, source, now, () => false)).toBe(true);
      expect(store.get(source.id, "owner")?.due_at).toBe("2026-12-08T12:00:00.000Z");
    } finally {
      db.close();
    }
  });

  it("cannot bypass a GitHub condition with run now", async () => {
    const db = openDatabase(":memory:");
    try {
      await runMigrations(db);
      const now = "2026-12-08T10:00:00.000Z";
      const store = new ScheduledDispatchStore(db.sqlite, () => now);
      const source = store.create({
        ownerId: "owner",
        clientRequestId: "watch",
        chatId: null,
        projectId: null,
        kind: "message",
        mode: "once",
        dueAt: "2026-12-08T11:00:00.000Z",
        payload: {
          text: "Check",
          automatic: "reminder",
          github_run_id: 1,
          github_head_sha: "a".repeat(40),
          until_at: "2026-12-08T12:00:00.000Z"
        }
      });
      expect(() => store.queueRunNow(source.id, "owner", "request")).toThrow(
        ScheduledDispatchError
      );
      expect(store.list("owner")).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
