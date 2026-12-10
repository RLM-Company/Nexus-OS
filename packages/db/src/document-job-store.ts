import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  DocumentSourceError,
  DocumentSourceStore,
  type DocumentSourceScope
} from "./document-source-store.js";

export type DocumentJobStatus =
  "queued" | "running" | "cancelling" | "cancelled" | "failed" | "done";
export type DocumentJob = {
  source_id: string;
  status: DocumentJobStatus;
  attempt: number;
  error_code: string | null;
  created_at: string;
  updated_at: string;
};
export type DocumentJobClaim = {
  scope: DocumentSourceScope;
  source_id: string;
  token: string;
};
const now = () => new Date().toISOString();
const fields = "source_id,status,attempt,error_code,created_at,updated_at";

export class DocumentJobStore {
  private readonly sources: DocumentSourceStore;
  constructor(private readonly sql: DatabaseSync) {
    this.sources = new DocumentSourceStore(sql);
  }
  private transaction<T>(action: () => T): T {
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.sql.exec("COMMIT");
      return result;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }
  private row(id: string): DocumentJob | undefined {
    return this.sql
      .prepare("SELECT " + fields + " FROM documents_v2_jobs WHERE source_id=?")
      .get(id) as DocumentJob | undefined;
  }
  get(scope: DocumentSourceScope, id: string): DocumentJob | null {
    this.sources.get(scope, id);
    return this.row(id) ?? null;
  }
  enqueue(scope: DocumentSourceScope, id: string): DocumentJob {
    return this.transaction(() => {
      const source = this.sources.get(scope, id);
      if (!source.sealed) throw new DocumentSourceError("CONFLICT");
      const old = this.row(id);
      if (old && !["cancelled", "failed"].includes(old.status)) return old;
      if (old && old.attempt >= 20) throw new DocumentSourceError("LIMIT");
      const count = this.sql
        .prepare(
          `SELECT count(*) n FROM documents_v2_jobs j JOIN documents_v2_sources s ON s.id=j.source_id
        WHERE s.owner_id=? AND j.status IN ('queued','running','cancelling')`
        )
        .get(scope.owner_id);
      if (Number(count?.n) >= 8) throw new DocumentSourceError("LIMIT");
      const at = now();
      if (old) {
        this.sql
          .prepare(
            "UPDATE documents_v2_jobs SET status='queued',error_code=NULL,updated_at=? WHERE source_id=?"
          )
          .run(at, id);
      } else {
        this.sql
          .prepare(
            "INSERT INTO documents_v2_jobs(source_id,status,attempt,created_at,updated_at) VALUES(?,'queued',0,?,?)"
          )
          .run(id, at, at);
      }
      return this.row(id)!;
    });
  }
  /** One active job per owner, two globally, claimed transactionally. */
  claim(): DocumentJobClaim | null {
    return this.transaction(() => {
      const active = this.sql
        .prepare(
          "SELECT count(*) n FROM documents_v2_jobs WHERE status IN ('running','cancelling')"
        )
        .get();
      if (Number(active?.n) >= 2) return null;
      const next = this.sql
        .prepare(
          `SELECT j.source_id,s.owner_id,s.project_id FROM documents_v2_jobs j JOIN documents_v2_sources s ON s.id=j.source_id
        WHERE j.status='queued' AND j.attempt<20
        AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=s.owner_id AND l.state<>'active')
        AND NOT EXISTS (SELECT 1 FROM documents_v2_jobs r JOIN documents_v2_sources rs ON rs.id=r.source_id WHERE rs.owner_id=s.owner_id AND r.status IN ('running','cancelling'))
        ORDER BY j.updated_at,j.source_id LIMIT 1`
        )
        .get() as { source_id: string; owner_id: string; project_id: string } | undefined;
      if (!next) return null;
      const token = randomUUID();
      this.sql
        .prepare(
          "UPDATE documents_v2_jobs SET status='running',attempt=attempt+1,claim_token=?,updated_at=? WHERE source_id=? AND status='queued'"
        )
        .run(token, now(), next.source_id);
      return {
        source_id: next.source_id,
        scope: { owner_id: next.owner_id, project_id: next.project_id },
        token
      };
    });
  }
  cancel(scope: DocumentSourceScope, id: string): DocumentJob {
    return this.transaction(() => {
      const job = this.get(scope, id);
      if (!job) throw new DocumentSourceError("NOT_FOUND");
      if (job.status === "queued" || job.status === "running") {
        this.sql
          .prepare("UPDATE documents_v2_jobs SET status=?,updated_at=? WHERE source_id=?")
          .run(job.status === "queued" ? "cancelled" : "cancelling", now(), id);
      }
      return this.row(id)!;
    });
  }
  cancellationRequested(claim: DocumentJobClaim): boolean {
    const row = this.sql
      .prepare("SELECT status,claim_token FROM documents_v2_jobs WHERE source_id=?")
      .get(claim.source_id);
    return !row || row.claim_token !== claim.token || row.status !== "running";
  }
  /** Only the matching claim may finalize; cancellation is never reported as success. */
  finish(claim: DocumentJobClaim, result: "done" | "failed" | "cancelled"): boolean {
    return this.transaction(() => {
      const row = this.sql
        .prepare("SELECT status,claim_token FROM documents_v2_jobs WHERE source_id=?")
        .get(claim.source_id);
      if (
        !row ||
        row.claim_token !== claim.token ||
        !["running", "cancelling"].includes(String(row.status))
      )
        return false;
      const status = row.status === "cancelling" ? "cancelled" : result;
      const code = status === "failed" ? "READER_FAILED" : null;
      this.sql
        .prepare(
          "UPDATE documents_v2_jobs SET status=?,claim_token=NULL,error_code=?,updated_at=? WHERE source_id=? AND claim_token=?"
        )
        .run(status, code, now(), claim.source_id, claim.token);
      return true;
    });
  }
  hasActiveOwner(owner: string): boolean {
    return Boolean(
      this.sql
        .prepare(
          "SELECT 1 FROM documents_v2_jobs j JOIN documents_v2_sources s ON s.id=j.source_id WHERE s.owner_id=? AND j.status IN ('running','cancelling') LIMIT 1"
        )
        .get(owner)
    );
  }
  /** Offline maintenance ONLY after all old workers and scratch processes are confirmed stopped. */
  recoverAfterExclusiveRestart(): number {
    return this.transaction(() =>
      Number(
        this.sql
          .prepare(
            `UPDATE documents_v2_jobs SET status=CASE WHEN status='cancelling' THEN 'cancelled' ELSE 'failed' END,
      error_code=CASE WHEN status='cancelling' THEN NULL ELSE 'READER_INTERRUPTED' END,claim_token=NULL,updated_at=?
      WHERE status IN ('running','cancelling')`
          )
          .run(now()).changes
      )
    );
  }
}
