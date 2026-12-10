import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DocumentsV2Store, DocumentsV2StorageError } from "./documents-v2-store.js";
import type { DocumentSourceScope } from "./document-source-store.js";

export type DocumentGenerationInput = {
  id: string;
  document_id: string;
  revision: number;
  kind: "plan" | "section" | "selection" | "review";
  block_id: string | null;
  input_sha256: string;
};
type Status = "running" | "cancelling" | "succeeded" | "failed" | "cancelled";
type Row = DocumentGenerationInput &
  DocumentSourceScope & {
    status: Status;
    result_json: string | null;
    result_sha256: string | null;
    error_code: string | null;
    created_at: string;
    updated_at: string;
  };
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
export const documentGenerationFingerprint = (prompt: { system: string; input: string }) =>
  hash(JSON.stringify([prompt.system, prompt.input]));

export class DocumentGenerationStore {
  constructor(
    private readonly sql: DatabaseSync,
    private readonly documents: DocumentsV2Store = new DocumentsV2Store(sql)
  ) {}
  private lookup(scope: DocumentSourceScope, id: string): Row | undefined {
    return this.sql
      .prepare(
        "SELECT * FROM documents_v2_generation_jobs WHERE id=? AND project_id=? AND owner_id=?"
      )
      .get(id, scope.project_id, scope.owner_id) as Row | undefined;
  }
  private expose(row: Row) {
    if (row.result_json !== null && hash(row.result_json) !== row.result_sha256)
      throw new DocumentsV2StorageError("CORRUPT");
    const { result_json, result_sha256, owner_id, project_id, ...view } = row;
    void result_sha256;
    void owner_id;
    void project_id;
    const result: unknown = result_json === null ? null : JSON.parse(result_json);
    return { ...view, result };
  }
  get(scope: DocumentSourceScope, documentId: string, id: string) {
    this.documents.get(scope, documentId);
    const row = this.lookup(scope, id);
    if (!row || row.document_id !== documentId) throw new DocumentsV2StorageError("NOT_FOUND");
    return this.expose(row);
  }
  list(scope: DocumentSourceScope, documentId: string) {
    this.documents.get(scope, documentId);
    return this.sql
      .prepare(
        "SELECT id,document_id,revision,kind,block_id,status,error_code,created_at,updated_at FROM documents_v2_generation_jobs WHERE project_id=? AND owner_id=? AND document_id=? ORDER BY created_at DESC,id LIMIT 100"
      )
      .all(scope.project_id, scope.owner_id, documentId);
  }
  begin(scope: DocumentSourceScope, input: DocumentGenerationInput) {
    if (
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(input.id) ||
      !/^[a-f0-9]{64}$/u.test(input.input_sha256) ||
      !Number.isSafeInteger(input.revision) ||
      input.revision < 1 ||
      (input.kind !== "plan" &&
        input.kind !== "section" &&
        input.kind !== "selection" &&
        input.kind !== "review") ||
      (input.kind === "plan" || input.kind === "review"
        ? input.block_id !== null
        : !input.block_id || !/^[A-Za-z0-9._:-]{1,128}$/u.test(input.block_id))
    )
      throw new DocumentsV2StorageError("INVALID_DOCUMENT");
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      const doc = this.documents.get(scope, input.document_id);
      const old = this.lookup(scope, input.id);
      if (old) {
        if (
          old.document_id !== input.document_id ||
          old.revision !== input.revision ||
          old.kind !== input.kind ||
          old.block_id !== input.block_id ||
          old.input_sha256 !== input.input_sha256
        )
          throw new DocumentsV2StorageError("CONFLICT");
        const result = { job: this.expose(old), duplicate: true };
        this.sql.exec("COMMIT");
        return result;
      }
      if (doc.revision !== input.revision) throw new DocumentsV2StorageError("CONFLICT");
      if (
        input.kind !== "plan" &&
        input.kind !== "review" &&
        !doc.blocks.some(
          (b) =>
            b.id === input.block_id &&
            (b.kind === "paragraph" || (input.kind === "selection" && b.kind === "heading"))
        )
      )
        throw new DocumentsV2StorageError("INVALID_DOCUMENT");
      if (
        this.sql
          .prepare(
            "SELECT 1 FROM documents_v2_generation_jobs WHERE id=? OR (owner_id=? AND status IN ('running','cancelling')) LIMIT 1"
          )
          .get(input.id, scope.owner_id)
      )
        throw new DocumentsV2StorageError("CONFLICT");
      const count = this.sql
        .prepare("SELECT count(*) n FROM documents_v2_generation_jobs WHERE owner_id=?")
        .get(scope.owner_id);
      if (Number(count?.n) >= 1000) throw new DocumentsV2StorageError("LIMIT");
      const now = new Date().toISOString();
      this.sql
        .prepare(
          "INSERT INTO documents_v2_generation_jobs(id,document_id,revision,owner_id,project_id,kind,block_id,input_sha256,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'running',?,?)"
        )
        .run(
          input.id,
          input.document_id,
          input.revision,
          scope.owner_id,
          scope.project_id,
          input.kind,
          input.block_id,
          input.input_sha256,
          now,
          now
        );
      const result = { job: this.expose(this.lookup(scope, input.id)!), duplicate: false };
      this.sql.exec("COMMIT");
      return result;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }
  active(scope: DocumentSourceScope, id: string): boolean {
    const row = this.lookup(scope, id);
    if (row?.status !== "running") return false;
    return !this.sql
      .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
      .get(scope.owner_id);
  }
  cancel(scope: DocumentSourceScope, documentId: string, id: string) {
    this.get(scope, documentId, id);
    this.sql
      .prepare(
        "UPDATE documents_v2_generation_jobs SET status='cancelling',updated_at=? WHERE id=? AND owner_id=? AND project_id=? AND document_id=? AND status='running'"
      )
      .run(new Date().toISOString(), id, scope.owner_id, scope.project_id, documentId);
    return this.get(scope, documentId, id);
  }
  finish(scope: DocumentSourceScope, id: string, result: unknown, errorCode: string | null) {
    const serialized = errorCode === null ? JSON.stringify(result) : null;
    if (
      serialized !== null &&
      (typeof serialized !== "string" || Buffer.byteLength(serialized) > 128000)
    )
      throw new DocumentsV2StorageError("LIMIT");
    this.sql
      .prepare(
        `UPDATE documents_v2_generation_jobs SET
      status=CASE WHEN status='cancelling' THEN 'cancelled' WHEN ? IS NULL THEN 'succeeded' ELSE 'failed' END,
      result_json=CASE WHEN status='cancelling' THEN NULL ELSE ? END,
      result_sha256=CASE WHEN status='cancelling' THEN NULL ELSE ? END,
      error_code=CASE WHEN status='cancelling' THEN 'CANCELLED' ELSE ? END,updated_at=?
      WHERE id=? AND owner_id=? AND project_id=? AND status IN ('running','cancelling')`
      )
      .run(
        errorCode,
        serialized,
        serialized === null ? null : hash(serialized),
        errorCode,
        new Date().toISOString(),
        id,
        scope.owner_id,
        scope.project_id
      );
  }
  hasActiveOwner(owner: string): boolean {
    return Boolean(
      this.sql
        .prepare(
          "SELECT 1 FROM documents_v2_generation_jobs WHERE owner_id=? AND status IN ('running','cancelling') LIMIT 1"
        )
        .get(owner)
    );
  }
  /** Exclusive offline recovery only, after old workers are known stopped. No redispatch. */
  recoverInterrupted(): void {
    this.sql
      .prepare(
        "UPDATE documents_v2_generation_jobs SET status=CASE WHEN status='cancelling' THEN 'cancelled' ELSE 'failed' END,error_code='INTERRUPTED',updated_at=? WHERE status IN ('running','cancelling')"
      )
      .run(new Date().toISOString());
  }
}
export type DocumentGenerationJob = ReturnType<DocumentGenerationStore["get"]>;
