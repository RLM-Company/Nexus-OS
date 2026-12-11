import type { ChatStudioKind } from "./media/chat-studio.js";
import type { DatabaseSync } from "node:sqlite";
import { GeneralChatStore, type StoredGeneralChatMessage } from "@cosmora/db";

export interface QueuedGeneralChatRun {
  run_id: string;
  chat_id: string;
  owner_id: string;
}

/**
 * GeneralChatStore specialization used by the long-lived API process.
 *
 * The atomic claim makes the server coordinator the only executor for a queued
 * chat run. The assistant-message guard also prevents an observer or a second
 * coordinator instance from attaching another execution to a claimed run.
 */
export class GeneralChatRuntimeStore extends GeneralChatStore {
  readonly #runtimeSqlite: DatabaseSync;

  constructor(sqlite: DatabaseSync) {
    super(sqlite);
    this.#runtimeSqlite = sqlite;
  }

  listQueuedGeneralChatRuns(limit = 16): QueuedGeneralChatRun[] {
    if (!Number.isInteger(limit) || limit < 1) return [];
    return this.#runtimeSqlite
      .prepare(
        `SELECT r.id AS run_id, r.chat_id, c.owner_id
         FROM general_chat_runs r
         JOIN general_chats c ON c.id = r.chat_id
         WHERE r.status = 'queued'
           AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle f
             WHERE f.owner_id=c.owner_id AND f.state<>'active')
           AND NOT EXISTS (SELECT 1 FROM general_chat_runs prior WHERE prior.chat_id=r.chat_id
             AND (prior.status='running' OR (prior.status='queued' AND prior.rowid<r.rowid)))
         ORDER BY r.created_at ASC, r.rowid ASC
         LIMIT ?`
      )
      .all(limit) as unknown as QueuedGeneralChatRun[];
  }

  claimQueuedGeneralChatRun(runId: string): boolean {
    const result = this.#runtimeSqlite
      .prepare(
        `UPDATE general_chat_runs SET status = 'running', updated_at = ?
         WHERE id = ? AND status = 'queued'
           AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle f
             JOIN general_chats c ON c.owner_id=f.owner_id
             WHERE c.id=general_chat_runs.chat_id AND f.state<>'active')
           AND NOT EXISTS (SELECT 1 FROM general_chat_runs prior
             WHERE prior.chat_id=general_chat_runs.chat_id
             AND (prior.status='running' OR (prior.status='queued' AND prior.rowid<general_chat_runs.rowid)))`
      )
      .run(new Date().toISOString(), runId);
    return Number(result.changes) === 1;
  }
  completeImageRun(runId: string, ownerId: string, assetId: string): boolean {
    return this.completeMediaRun(runId, ownerId, "image", assetId);
  }

  completeStudioRun(
    runId: string,
    ownerId: string,
    result: { kind: ChatStudioKind; id: string }
  ): boolean {
    return this.completeMediaRun(runId, ownerId, result.kind, result.id);
  }

  private completeMediaRun(
    runId: string,
    ownerId: string,
    kind: "image" | ChatStudioKind,
    assetId: string
  ): boolean {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(assetId))
      throw new Error("Invalid media asset ID");
    this.#runtimeSqlite.exec("BEGIN IMMEDIATE");
    try {
      const run = this.getRun(runId, ownerId);
      if (!run || run.status !== "running") {
        this.#runtimeSqlite.exec("COMMIT");
        return false;
      }
      const now = new Date().toISOString();
      const url = `/api/v1/media/assets/${assetId}`;
      const content =
        kind === "image"
          ? `![Сгенерированное изображение](${url})`
          : `[${{ video: "Открыть видео", speech: "Прослушать речь", sfx: "Прослушать звуковой эффект", music: "Прослушать музыку" }[kind]}](${url}) · [Скачать файл](${url}?download=1)`;
      const changed = this.#runtimeSqlite
        .prepare(
          "UPDATE general_chat_messages SET content=?,status='completed',updated_at=? WHERE run_id=? AND role='assistant' AND status='streaming'"
        )
        .run(content, now, runId);
      if (Number(changed.changes) !== 1) throw new Error("Missing media response");
      this.#runtimeSqlite
        .prepare(
          "UPDATE general_chat_runs SET status='succeeded',provider='media',model_resolved=?,updated_at=? WHERE id=?"
        )
        .run(kind === "image" ? "image_generation" : `studio_${kind}`, now, runId);
      this.#runtimeSqlite
        .prepare("UPDATE general_chats SET updated_at=? WHERE id=? AND owner_id=?")
        .run(now, run.chat_id, ownerId);
      this.#runtimeSqlite.exec("COMMIT");
      return true;
    } catch (error) {
      this.#runtimeSqlite.exec("ROLLBACK");
      throw error;
    }
  }

  override startAssistantMessage(runId: string, ownerId?: string): StoredGeneralChatMessage | null {
    const run = this.getRun(runId, ownerId);
    const existing = this.getAssistantMessage(runId, ownerId);
    if (run?.status === "running" && existing) return null;
    return super.startAssistantMessage(runId, ownerId);
  }
}
