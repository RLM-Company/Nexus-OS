import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const DOCUMENT_SOURCE_LIMITS = {
  chunkBytes: 1_000_000,
  fileBytes: 100_000_000,
  projectBytes: 250_000_000,
  ownerBytes: 500_000_000,
  projectFiles: 50,
  ownerFiles: 200
} as const;

export type DocumentSourceScope = { project_id: string; owner_id: string };
type Format = "pdf" | "docx" | "txt" | "csv";
type UploadInput = { id: string; name: string; bytes: number; sha256: string };
export type DocumentSource = UploadInput & {
  format: Format;
  received: number;
  sealed: number;
};
type Chunk = { offset_bytes: number; sha256: string; data: Uint8Array };
type ErrorCode =
  "NOT_FOUND" | "CONFLICT" | "INVALID_FILE" | "LIMIT" | "OWNER_DATA_FENCED" | "CORRUPT";
export class DocumentSourceError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const shaPattern = /^[a-f0-9]{64}$/u;
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu;

/** Internal storage only: no route or provider may activate this before privacy and ingestion acceptance. */
export class DocumentSourceStore {
  constructor(private readonly sql: DatabaseSync) {}

  private authorize(scope: DocumentSourceScope): void {
    if (
      !this.sql
        .prepare("SELECT 1 FROM projects WHERE id=? AND owner_id=?")
        .get(scope.project_id, scope.owner_id)
    )
      throw new DocumentSourceError("NOT_FOUND");
    if (
      this.sql
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(scope.owner_id)
    )
      throw new DocumentSourceError("OWNER_DATA_FENCED");
  }

  private tx<T>(scope: DocumentSourceScope, action: () => T): T {
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      this.authorize(scope);
      const result = action();
      this.sql.exec("COMMIT");
      return result;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  private lookup(scope: DocumentSourceScope, id: string): DocumentSource | undefined {
    return this.sql
      .prepare(
        "SELECT id,name,format,bytes,sha256,received,sealed FROM documents_v2_sources WHERE id=? AND project_id=? AND owner_id=?"
      )
      .get(id, scope.project_id, scope.owner_id) as DocumentSource | undefined;
  }

  list(scope: DocumentSourceScope): DocumentSource[] {
    this.authorize(scope);
    return this.sql
      .prepare(
        "SELECT id,name,format,bytes,sha256,received,sealed FROM documents_v2_sources WHERE owner_id=? AND project_id=? ORDER BY created_at DESC,id LIMIT 50"
      )
      .all(scope.owner_id, scope.project_id) as DocumentSource[];
  }
  get(scope: DocumentSourceScope, id: string): DocumentSource {
    this.authorize(scope);
    const row = this.lookup(scope, id);
    if (!row) throw new DocumentSourceError("NOT_FOUND");
    return row;
  }

  begin(scope: DocumentSourceScope, input: UploadInput): DocumentSource {
    const format = input.name.split(".").at(-1)?.toLowerCase() as Format;
    if (
      !idPattern.test(input.id) ||
      !/^[^/\\]{1,180}\.(pdf|docx|txt|csv)$/iu.test(input.name) ||
      Array.from(input.name).some(
        (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
      ) ||
      !shaPattern.test(input.sha256) ||
      !Number.isSafeInteger(input.bytes) ||
      input.bytes < 1
    )
      throw new DocumentSourceError("INVALID_FILE");
    if (input.bytes > DOCUMENT_SOURCE_LIMITS.fileBytes) throw new DocumentSourceError("LIMIT");
    return this.tx(scope, () => {
      const prior = this.lookup(scope, input.id);
      if (prior) {
        if (
          prior.name !== input.name ||
          prior.bytes !== input.bytes ||
          prior.sha256 !== input.sha256
        )
          throw new DocumentSourceError("CONFLICT");
        return prior;
      }
      // Reserve declared bytes, not uploaded bytes; incomplete sessions consume quota.
      const owner = this.sql
        .prepare(
          "SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM documents_v2_sources WHERE owner_id=?"
        )
        .get(scope.owner_id);
      const project = this.sql
        .prepare(
          "SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM documents_v2_sources WHERE owner_id=? AND project_id=?"
        )
        .get(scope.owner_id, scope.project_id);
      if (
        Number(owner?.n) >= DOCUMENT_SOURCE_LIMITS.ownerFiles ||
        Number(owner?.bytes) + input.bytes > DOCUMENT_SOURCE_LIMITS.ownerBytes ||
        Number(project?.n) >= DOCUMENT_SOURCE_LIMITS.projectFiles ||
        Number(project?.bytes) + input.bytes > DOCUMENT_SOURCE_LIMITS.projectBytes
      )
        throw new DocumentSourceError("LIMIT");
      if (this.sql.prepare("SELECT 1 FROM documents_v2_sources WHERE id=?").get(input.id))
        throw new DocumentSourceError("CONFLICT");
      this.sql
        .prepare(
          "INSERT INTO documents_v2_sources(id,project_id,owner_id,name,format,bytes,sha256,created_at) VALUES(?,?,?,?,?,?,?,?)"
        )
        .run(
          input.id,
          scope.project_id,
          scope.owner_id,
          input.name,
          format,
          input.bytes,
          input.sha256,
          new Date().toISOString()
        );
      return this.get(scope, input.id);
    });
  }

  append(
    scope: DocumentSourceScope,
    id: string,
    offset: number,
    data: Uint8Array,
    sha256: string
  ): DocumentSource {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !shaPattern.test(sha256) ||
      data.byteLength < 1 ||
      data.byteLength > DOCUMENT_SOURCE_LIMITS.chunkBytes ||
      hash(data) !== sha256
    )
      throw new DocumentSourceError("INVALID_FILE");
    return this.tx(scope, () => {
      const row = this.get(scope, id);
      // Fixed-size chunks except the last; retrying an accepted chunk is harmless.
      if (
        offset >= row.bytes ||
        offset % DOCUMENT_SOURCE_LIMITS.chunkBytes !== 0 ||
        data.byteLength !== Math.min(DOCUMENT_SOURCE_LIMITS.chunkBytes, row.bytes - offset)
      )
        throw new DocumentSourceError("INVALID_FILE");
      if (offset < row.received) {
        const previous = this.sql
          .prepare(
            "SELECT sha256,data FROM documents_v2_source_chunks WHERE source_id=? AND offset_bytes=?"
          )
          .get(id, offset) as Omit<Chunk, "offset_bytes"> | undefined;
        if (
          !previous ||
          previous.sha256 !== sha256 ||
          !Buffer.from(previous.data).equals(Buffer.from(data))
        )
          throw new DocumentSourceError("CONFLICT");
        return row;
      }
      if (row.sealed || offset !== row.received) throw new DocumentSourceError("CONFLICT");
      this.sql
        .prepare(
          "INSERT INTO documents_v2_source_chunks(source_id,offset_bytes,sha256,data) VALUES(?,?,?,?)"
        )
        .run(id, offset, sha256, data);
      this.sql
        .prepare("UPDATE documents_v2_sources SET received=? WHERE id=?")
        .run(offset + data.byteLength, id);
      return this.get(scope, id);
    });
  }

  private *chunks(id: string): IterableIterator<Chunk> {
    for (const raw of this.sql
      .prepare(
        "SELECT offset_bytes,sha256,data FROM documents_v2_source_chunks WHERE source_id=? ORDER BY offset_bytes"
      )
      .iterate(id))
      yield raw as Chunk;
  }

  private *verifiedChunks(row: DocumentSource): IterableIterator<Uint8Array> {
    let offset = 0;
    for (const chunk of this.chunks(row.id)) {
      if (
        chunk.offset_bytes !== offset ||
        hash(chunk.data) !== chunk.sha256 ||
        chunk.data.byteLength !== Math.min(DOCUMENT_SOURCE_LIMITS.chunkBytes, row.bytes - offset)
      )
        throw new DocumentSourceError("CORRUPT");
      offset += chunk.data.byteLength;
      yield chunk.data;
    }
    if (offset !== row.received) throw new DocumentSourceError("CORRUPT");
  }

  seal(scope: DocumentSourceScope, id: string): DocumentSource {
    return this.tx(scope, () => {
      const row = this.get(scope, id);
      if (row.sealed) return row;
      if (row.received !== row.bytes) throw new DocumentSourceError("CONFLICT");
      const digest = createHash("sha256");
      const decoder =
        row.format === "txt" || row.format === "csv"
          ? new TextDecoder("utf-8", { fatal: true })
          : null;
      let first = true;
      for (const data of this.verifiedChunks(row)) {
        if (first) {
          if (row.format === "pdf" && Buffer.from(data.subarray(0, 5)).toString() !== "%PDF-")
            throw new DocumentSourceError("INVALID_FILE");
          if (
            row.format === "docx" &&
            Buffer.from(data.subarray(0, 4)).toString("hex") !== "504b0304"
          )
            throw new DocumentSourceError("INVALID_FILE");
          first = false;
        }
        digest.update(data);
        try {
          decoder?.decode(data, { stream: true });
        } catch {
          throw new DocumentSourceError("INVALID_FILE");
        }
      }
      try {
        decoder?.decode();
      } catch {
        throw new DocumentSourceError("INVALID_FILE");
      }
      if (digest.digest("hex") !== row.sha256) throw new DocumentSourceError("INVALID_FILE");
      this.sql.prepare("UPDATE documents_v2_sources SET sealed=1 WHERE id=?").run(id);
      return this.get(scope, id);
    });
  }

  /** Verify full original before exposing bytes to a trusted extraction adapter. */
  *original(scope: DocumentSourceScope, id: string): IterableIterator<Uint8Array> {
    const row = this.get(scope, id);
    if (!row.sealed) throw new DocumentSourceError("CONFLICT");
    const digest = createHash("sha256");
    for (const chunk of this.verifiedChunks(row)) digest.update(chunk);
    if (digest.digest("hex") !== row.sha256) throw new DocumentSourceError("CORRUPT");
    for (const chunk of this.verifiedChunks(row)) {
      this.authorize(scope);
      yield chunk;
    }
  }

  cancel(scope: DocumentSourceScope, id: string): void {
    this.tx(scope, () => {
      if (this.get(scope, id).sealed) throw new DocumentSourceError("CONFLICT");
      this.sql
        .prepare("DELETE FROM documents_v2_sources WHERE id=? AND project_id=? AND owner_id=?")
        .run(id, scope.project_id, scope.owner_id);
    });
  }
}
