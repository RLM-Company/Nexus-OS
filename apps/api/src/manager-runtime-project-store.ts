import type { DatabaseSync } from "node:sqlite";
import { ProjectStore, type StoredMessage } from "@cosmora/db";

export interface QueuedManagerRun {
  run_id: string;
  project_id: string;
  owner_id: string;
}

/**
 * ProjectStore specialization used by the long-lived API process.
 *
 * The base store intentionally remains transport-agnostic for contract/unit tests.
 * This runtime specialization adds an atomic queued-run claim and prevents a second
 * transport/worker from becoming another executor once an assistant message already
 * exists for a running run.
 */
export class ManagerRuntimeProjectStore extends ProjectStore {
  readonly #runtimeSqlite: DatabaseSync;

  constructor(sqlite: DatabaseSync) {
    super(sqlite);
    this.#runtimeSqlite = sqlite;
  }

  listQueuedManagerRuns(limit = 16): QueuedManagerRun[] {
    if (!Number.isInteger(limit) || limit < 1) return [];
    return this.#runtimeSqlite
      .prepare(
        `SELECT r.id AS run_id, r.project_id, p.owner_id
         FROM runs r
         JOIN projects p ON p.id = r.project_id
         WHERE r.status = 'queued' AND p.status = 'ACTIVE'
           AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle f
             WHERE f.owner_id=p.owner_id AND f.state<>'active')
           AND NOT EXISTS (SELECT 1 FROM runs prior WHERE prior.project_id=r.project_id
             AND (prior.status='running' OR (prior.status='queued' AND prior.rowid<r.rowid)))
         ORDER BY r.created_at ASC,r.rowid ASC
         LIMIT ?`
      )
      .all(limit) as unknown as QueuedManagerRun[];
  }

  claimQueuedManagerRun(runId: string): boolean {
    const result = this.#runtimeSqlite
      .prepare(
        `UPDATE runs SET status = 'running', updated_at = ?
         WHERE id = ? AND status = 'queued'
           AND EXISTS (SELECT 1 FROM projects p WHERE p.id=runs.project_id
             AND p.status='ACTIVE' AND NOT EXISTS (
               SELECT 1 FROM kosmora_owner_data_lifecycle f
               WHERE f.owner_id=p.owner_id AND f.state<>'active'))
           AND NOT EXISTS (SELECT 1 FROM runs prior WHERE prior.project_id=runs.project_id
             AND (prior.status='running' OR (prior.status='queued' AND prior.rowid<runs.rowid)))`
      )
      .run(new Date().toISOString(), runId);
    return Number(result.changes) === 1;
  }

  override startAssistantMessage(runId: string, ownerId?: string): StoredMessage | null {
    const run = this.getRun(runId, ownerId);
    const existing = this.getAssistantMessage(runId, ownerId);
    if (run?.status === "running" && existing) return null;
    return super.startAssistantMessage(runId, ownerId);
  }
}
