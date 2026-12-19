import { openDatabase, runMigrations, GeneralChatBusyError } from "@cosmora/db";
import { describe, expect, it } from "vitest";
import { GeneralChatRuntimeStore } from "../src/general-chat-runtime-store.js";

describe("durable chat FIFO", () => {
  it("claims one run per chat and includes the prior answer, not subsequent requests", async () => {
    const db = openDatabase(":memory:");
    try {
      await runMigrations(db);
      const store = new GeneralChatRuntimeStore(db.sqlite);
      const first = store.createChat("First", "first", "owner");
      const action = { web_search: false, text_action: null };
      const chatId = first.chat.id;
      expect(() => store.createMessage(chatId, "Legacy", "legacy", "owner")).toThrow(
        GeneralChatBusyError
      );
      const second = store.createMessage(chatId, "Second", "second", "owner", [], action, true)!;
      const third = store.createMessage(chatId, "Third", "third", "owner", [], action, true)!;
      expect(
        store.createMessage(chatId, "Second", "second", "owner", [], action, true)?.run.id
      ).toBe(second.run.id);
      expect(store.listQueuedGeneralChatRuns().map((run) => run.run_id)).toEqual([first.run.id]);
      expect(store.claimQueuedGeneralChatRun(second.run.id)).toBe(false);
      expect(store.claimQueuedGeneralChatRun(first.run.id)).toBe(true);
      expect(store.claimQueuedGeneralChatRun(third.run.id)).toBe(false);
      expect(store.listQueuedGeneralChatRuns()).toEqual([]);
      const assistant = store.startAssistantMessage(first.run.id, "owner")!;
      store.appendAssistantDelta(assistant.id, "First response");
      store.cancelRun(first.run.id, "owner");
      expect(store.claimQueuedGeneralChatRun(second.run.id)).toBe(true);
      store.startAssistantMessage(second.run.id, "owner");
      expect(
        store.getConversationForRun(second.run.id, "owner").map((message) => message.content)
      ).toEqual(["First", "First response", "Second"]);
      expect(store.getConversationForRun(second.run.id, "foreign")).toEqual([]);
      expect(store.listMessages(chatId, "owner").map((message) => message.content)).toEqual([
        "First",
        "First response",
        "Second",
        "",
        "Third"
      ]);
    } finally {
      db.close();
    }
  });
});

it("fences stale queued claims without starving an unrelated owner", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const store = new GeneralChatRuntimeStore(db.sqlite);
    const first = store.createChat("Private", "private", "owner-a");
    const second = store.createChat("Independent", "independent", "owner-b");
    const at = "2026-12-11T00:00:00.000Z";
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES (?,1,'quiescing',?,?,?)"
      )
      .run("owner-a", "privacy-operation", at, at);
    expect(store.listQueuedGeneralChatRuns().map((run) => run.run_id)).toEqual([second.run.id]);
    expect(store.claimQueuedGeneralChatRun(first.run.id)).toBe(false);
    expect(store.getRun(first.run.id, "owner-a")?.status).toBe("queued");
    expect(store.claimQueuedGeneralChatRun(second.run.id)).toBe(true);
  } finally {
    db.close();
  }
});
