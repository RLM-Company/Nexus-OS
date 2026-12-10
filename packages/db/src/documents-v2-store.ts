import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DocumentsV2Schema, type DocumentsV2 } from "@cosmora/contracts";
import { Value } from "typebox/value";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const now = () => new Date().toISOString();
const MAX_REVISION_BYTES = 20_000_000;
const MAX_DOCUMENT_HISTORY_BYTES = 100_000_000;
const MAX_PROJECT_BYTES = 250_000_000;
const MAX_REVISIONS = 200;
const MAX_CHECKPOINT_BYTES = 256_000;
const MAX_CHECKPOINTS = 100_000;
type Scope = { project_id: string; owner_id: string };
type Checkpoint = {
  run_id: string;
  source_id: string;
  source_revision: number;
  ordinal: number;
  input_sha256: string;
};
export type DocumentRecoveryDraft = { token: string; updated_at: string; document: DocumentsV2 };
type RevisionRow = {
  content_json: string;
  sha256: string;
  bytes: number;
  restored_from: number | null;
};
export class DocumentsV2StorageError extends Error {
  constructor(
    readonly code:
      "NOT_FOUND" | "CONFLICT" | "INVALID_DOCUMENT" | "LIMIT" | "OWNER_DATA_FENCED" | "CORRUPT"
  ) {
    super(code);
  }
}
function encode(value: DocumentsV2): string {
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) > MAX_REVISION_BYTES)
    throw new DocumentsV2StorageError("LIMIT");
  if (!Value.Check(DocumentsV2Schema, value)) throw new DocumentsV2StorageError("INVALID_DOCUMENT");
  return serialized;
}
export class DocumentsV2Store {
  constructor(private readonly sql: DatabaseSync) {}
  private scope(scope: Scope): void {
    if (
      !this.sql
        .prepare("SELECT 1 FROM projects WHERE id=? AND owner_id=?")
        .get(scope.project_id, scope.owner_id)
    )
      throw new DocumentsV2StorageError("NOT_FOUND");
    if (
      this.sql
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(scope.owner_id)
    )
      throw new DocumentsV2StorageError("OWNER_DATA_FENCED");
  }
  private transaction<T>(scope: Scope, fn: () => T): T {
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      this.scope(scope);
      const value = fn();
      this.sql.exec("COMMIT");
      return value;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }
  private current(scope: Scope, id: string): number {
    const row = this.sql
      .prepare(
        "SELECT current_revision FROM documents_v2 WHERE id=? AND project_id=? AND owner_id=?"
      )
      .get(id, scope.project_id, scope.owner_id);
    if (!row) throw new DocumentsV2StorageError("NOT_FOUND");
    return Number(row.current_revision);
  }
  private projectQuota(scope: Scope, additional: number): void {
    const rows = this.sql
      .prepare(
        `SELECT
      (SELECT coalesce(sum(r.bytes),0) FROM documents_v2_revisions r JOIN documents_v2 d ON d.id=r.document_id WHERE d.project_id=? AND d.owner_id=?) +
      (SELECT coalesce(sum(length(CAST(result_json AS BLOB))),0) FROM documents_v2_checkpoints WHERE project_id=? AND owner_id=?) +
      (SELECT coalesce(sum(bytes),0) FROM documents_v2_drafts WHERE project_id=? AND owner_id=?) AS bytes`
      )
      .get(
        scope.project_id,
        scope.owner_id,
        scope.project_id,
        scope.owner_id,
        scope.project_id,
        scope.owner_id
      );
    if (Number(rows?.bytes) + additional > MAX_PROJECT_BYTES)
      throw new DocumentsV2StorageError("LIMIT");
  }
  private append(scope: Scope, value: DocumentsV2, restored: number | null): DocumentsV2 {
    const serialized = encode(value);
    const bytes = Buffer.byteLength(serialized);
    const usage = this.sql
      .prepare(
        "SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM documents_v2_revisions WHERE document_id=?"
      )
      .get(value.id);
    if (
      Number(usage?.n) >= MAX_REVISIONS ||
      Number(usage?.bytes) + bytes > MAX_DOCUMENT_HISTORY_BYTES
    )
      throw new DocumentsV2StorageError("LIMIT");
    this.projectQuota(scope, bytes);
    this.sql
      .prepare(
        "INSERT INTO documents_v2_revisions(document_id,revision,content_json,sha256,bytes,restored_from,created_at) VALUES(?,?,?,?,?,?,?)"
      )
      .run(value.id, value.revision, serialized, hash(serialized), bytes, restored, now());
    return JSON.parse(serialized) as DocumentsV2;
  }
  create(scope: Scope, input: Omit<DocumentsV2, "id" | "revision">): DocumentsV2 {
    return this.transaction(scope, () => {
      const value: DocumentsV2 = { ...input, id: randomUUID(), revision: 1 };
      const at = now();
      this.sql
        .prepare(
          "INSERT INTO documents_v2(id,project_id,owner_id,current_revision,created_at,updated_at) VALUES(?,?,?,1,?,?)"
        )
        .run(value.id, scope.project_id, scope.owner_id, at, at);
      return this.append(scope, value, null);
    });
  }
  get(scope: Scope, id: string, revision?: number): DocumentsV2 {
    this.scope(scope);
    const current = this.current(scope, id);
    const row = this.sql
      .prepare(
        "SELECT content_json,sha256,bytes,restored_from FROM documents_v2_revisions WHERE document_id=? AND revision=?"
      )
      .get(id, revision ?? current) as RevisionRow | undefined;
    if (!row) throw new DocumentsV2StorageError("NOT_FOUND");
    if (hash(row.content_json) !== row.sha256 || Buffer.byteLength(row.content_json) !== row.bytes)
      throw new DocumentsV2StorageError("CORRUPT");
    const result: unknown = JSON.parse(row.content_json);
    if (
      !Value.Check(DocumentsV2Schema, result) ||
      result.id !== id ||
      result.revision !== (revision ?? current)
    )
      throw new DocumentsV2StorageError("CORRUPT");
    return result;
  }
  list(scope: Scope) {
    this.scope(scope);
    return this.sql
      .prepare(
        `SELECT d.id,d.current_revision revision,d.updated_at,
      json_extract(r.content_json,'$.title') title
      FROM documents_v2 d JOIN documents_v2_revisions r
      ON r.document_id=d.id AND r.revision=d.current_revision
      WHERE d.owner_id=? AND d.project_id=?
      ORDER BY d.updated_at DESC,d.id LIMIT 100`
      )
      .all(scope.owner_id, scope.project_id);
  }
  history(scope: Scope, id: string) {
    this.scope(scope);
    this.current(scope, id);
    return this.sql
      .prepare(
        "SELECT revision,sha256,bytes,restored_from,created_at FROM documents_v2_revisions WHERE document_id=? ORDER BY revision DESC"
      )
      .all(id);
  }
  readDraft(scope: Scope, id: string): DocumentRecoveryDraft | null {
    this.scope(scope);
    this.current(scope, id);
    const row = this.sql
      .prepare(
        "SELECT token,base_revision,content_json,sha256,bytes,updated_at FROM documents_v2_drafts WHERE document_id=? AND project_id=? AND owner_id=?"
      )
      .get(id, scope.project_id, scope.owner_id);
    if (!row) return null;
    const serialized = String(row.content_json);
    if (hash(serialized) !== row.sha256 || Buffer.byteLength(serialized) !== row.bytes)
      throw new DocumentsV2StorageError("CORRUPT");
    const document: unknown = JSON.parse(serialized);
    if (
      !Value.Check(DocumentsV2Schema, document) ||
      document.id !== id ||
      document.revision !== row.base_revision
    )
      throw new DocumentsV2StorageError("CORRUPT");
    return { token: String(row.token), updated_at: String(row.updated_at), document };
  }
  writeDraft(
    scope: Scope,
    id: string,
    candidate: DocumentsV2,
    expectedToken: string | null
  ): DocumentRecoveryDraft {
    return this.transaction(scope, () => {
      if (candidate.id !== id || this.current(scope, id) !== candidate.revision)
        throw new DocumentsV2StorageError("CONFLICT");
      const prior = this.readDraft(scope, id);
      if (
        (prior?.token ?? null) !== expectedToken ||
        (prior && prior.document.revision !== candidate.revision)
      )
        throw new DocumentsV2StorageError("CONFLICT");
      const serialized = encode(candidate);
      const bytes = Buffer.byteLength(serialized);
      this.projectQuota(
        scope,
        bytes - (prior ? Buffer.byteLength(JSON.stringify(prior.document)) : 0)
      );
      const token = randomUUID(),
        at = now();
      this.sql
        .prepare(
          `INSERT INTO documents_v2_drafts(document_id,project_id,owner_id,base_revision,token,content_json,sha256,bytes,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(document_id) DO UPDATE SET
        base_revision=excluded.base_revision,token=excluded.token,content_json=excluded.content_json,
        sha256=excluded.sha256,bytes=excluded.bytes,updated_at=excluded.updated_at`
        )
        .run(
          id,
          scope.project_id,
          scope.owner_id,
          candidate.revision,
          token,
          serialized,
          hash(serialized),
          bytes,
          at
        );
      return { token, updated_at: at, document: JSON.parse(serialized) as DocumentsV2 };
    });
  }
  discardDraft(scope: Scope, id: string, token: string): void {
    this.transaction(scope, () => {
      this.current(scope, id);
      const removed = this.sql
        .prepare(
          "DELETE FROM documents_v2_drafts WHERE document_id=? AND project_id=? AND owner_id=? AND token=?"
        )
        .run(id, scope.project_id, scope.owner_id, token);
      if (!removed.changes) throw new DocumentsV2StorageError("CONFLICT");
    });
  }
  save(
    scope: Scope,
    id: string,
    expected: number,
    input: Omit<DocumentsV2, "id" | "revision">,
    draftToken?: string
  ): DocumentsV2 {
    return this.transaction(scope, () => {
      if (this.current(scope, id) !== expected) throw new DocumentsV2StorageError("CONFLICT");
      if (draftToken) {
        const deleted = this.sql
          .prepare(
            "DELETE FROM documents_v2_drafts WHERE document_id=? AND project_id=? AND owner_id=? AND token=? AND base_revision=?"
          )
          .run(id, scope.project_id, scope.owner_id, draftToken, expected);
        if (!deleted.changes) throw new DocumentsV2StorageError("CONFLICT");
      }
      return this.advance(scope, id, expected, input, null);
    });
  }
  private advance(
    scope: Scope,
    id: string,
    expected: number,
    input: Omit<DocumentsV2, "id" | "revision">,
    restored: number | null
  ): DocumentsV2 {
    if (this.current(scope, id) !== expected) throw new DocumentsV2StorageError("CONFLICT");
    const saved = this.append(scope, { ...input, id, revision: expected + 1 }, restored);
    this.sql
      .prepare(
        "UPDATE documents_v2 SET current_revision=?,updated_at=? WHERE id=? AND project_id=? AND owner_id=?"
      )
      .run(saved.revision, now(), id, scope.project_id, scope.owner_id);
    return saved;
  }
  restore(scope: Scope, id: string, expected: number, target: number): DocumentsV2 {
    return this.transaction(scope, () =>
      this.advance(scope, id, expected, this.get(scope, id, target), target)
    );
  }
  private checkpointKey(key: Checkpoint): void {
    if (
      ![key.run_id, key.source_id].every((id) => /^[A-Za-z0-9._:-]{1,128}$/.test(id)) ||
      !Number.isSafeInteger(key.source_revision) ||
      key.source_revision < 1 ||
      !Number.isSafeInteger(key.ordinal) ||
      key.ordinal < 0 ||
      !/^[a-f0-9]{64}$/.test(key.input_sha256)
    )
      throw new DocumentsV2StorageError("INVALID_DOCUMENT");
  }
  private checkpointRow(scope: Scope, key: Checkpoint) {
    return this.sql
      .prepare(
        `SELECT input_sha256,result_json FROM documents_v2_checkpoints WHERE
      project_id=? AND owner_id=? AND run_id=? AND source_id=? AND source_revision=? AND ordinal=?`
      )
      .get(
        scope.project_id,
        scope.owner_id,
        key.run_id,
        key.source_id,
        key.source_revision,
        key.ordinal
      );
  }
  readCheckpoint(scope: Scope, key: Checkpoint): { result_json: string } | null {
    this.scope(scope);
    this.checkpointKey(key);
    const row = this.checkpointRow(scope, key);
    if (!row) return null;
    if (row.input_sha256 !== key.input_sha256) throw new DocumentsV2StorageError("CONFLICT");
    return { result_json: String(row.result_json) };
  }
  writeCheckpoint(scope: Scope, key: Checkpoint, result: unknown): void {
    this.transaction(scope, () => {
      this.checkpointKey(key);
      const encoded = JSON.stringify(result);
      if (typeof encoded !== "string" || Buffer.byteLength(encoded) > MAX_CHECKPOINT_BYTES)
        throw new DocumentsV2StorageError("LIMIT");
      const previous = this.readCheckpoint(scope, key);
      if (previous) {
        if (previous.result_json !== encoded) throw new DocumentsV2StorageError("CONFLICT");
        return;
      }
      const usage = this.sql
        .prepare(
          "SELECT count(*) n FROM documents_v2_checkpoints WHERE project_id=? AND owner_id=?"
        )
        .get(scope.project_id, scope.owner_id);
      if (Number(usage?.n) >= MAX_CHECKPOINTS) throw new DocumentsV2StorageError("LIMIT");
      this.projectQuota(scope, Buffer.byteLength(encoded));
      this.sql
        .prepare(
          `INSERT INTO documents_v2_checkpoints(project_id,owner_id,run_id,source_id,source_revision,ordinal,input_sha256,result_json,created_at)
        VALUES(?,?,?,?,?,?,?,?,?)`
        )
        .run(
          scope.project_id,
          scope.owner_id,
          key.run_id,
          key.source_id,
          key.source_revision,
          key.ordinal,
          key.input_sha256,
          encoded,
          now()
        );
    });
  }
}
