import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DocumentsV2Store, DocumentsV2StorageError } from "./documents-v2-store.js";
import type { DocumentSourceScope } from "./document-source-store.js";

export type DocumentImageMime = "image/png" | "image/jpeg" | "image/webp";
export type DocumentImageAsset = {
  id: string;
  mime: DocumentImageMime;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
};
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
export const DOCUMENT_IMAGE_MAX_BYTES = 8_000_000;
const fields = "id,mime,width,height,bytes,sha256";
export class DocumentImageStore {
  constructor(
    private readonly sql: DatabaseSync,
    private readonly documents = new DocumentsV2Store(sql)
  ) {}
  get(scope: DocumentSourceScope, documentId: string, id: string): DocumentImageAsset {
    this.documents.get(scope, documentId);
    const row = this.sql
      .prepare(
        "SELECT " +
          fields +
          " FROM documents_v2_image_assets WHERE id=? AND document_id=? AND project_id=? AND owner_id=?"
      )
      .get(id, documentId, scope.project_id, scope.owner_id) as DocumentImageAsset | undefined;
    if (!row) throw new DocumentsV2StorageError("NOT_FOUND");
    return row;
  }
  read(scope: DocumentSourceScope, documentId: string, id: string) {
    const asset = this.get(scope, documentId, id);
    const row = this.sql
      .prepare(
        "SELECT data FROM documents_v2_image_assets WHERE id=? AND document_id=? AND project_id=? AND owner_id=?"
      )
      .get(id, documentId, scope.project_id, scope.owner_id);
    const data = Buffer.from(row?.data as Uint8Array);
    if (data.length !== asset.bytes || hash(data) !== asset.sha256)
      throw new DocumentsV2StorageError("CORRUPT");
    return { asset, data };
  }
  /** Bytes and geometry must be verified by the authorized API ingress. */
  put(
    scope: DocumentSourceScope,
    documentId: string,
    input: { mime: DocumentImageMime; width: number; height: number; data: Uint8Array }
  ): DocumentImageAsset {
    if (
      !["image/png", "image/jpeg", "image/webp"].includes(input.mime) ||
      !Number.isInteger(input.width) ||
      !Number.isInteger(input.height) ||
      input.width < 1 ||
      input.height < 1 ||
      input.width > 4096 ||
      input.height > 4096 ||
      input.data.length < 1 ||
      input.data.length > DOCUMENT_IMAGE_MAX_BYTES
    )
      throw new DocumentsV2StorageError("INVALID_DOCUMENT");
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      this.documents.get(scope, documentId);
      const digest = hash(input.data);
      const existing = this.sql
        .prepare(
          "SELECT " + fields + " FROM documents_v2_image_assets WHERE document_id=? AND sha256=?"
        )
        .get(documentId, digest) as DocumentImageAsset | undefined;
      if (existing) {
        this.sql.exec("COMMIT");
        return existing;
      }
      const usage = this.sql
        .prepare(
          "SELECT coalesce(sum(bytes),0) bytes,count(*) n FROM documents_v2_image_assets WHERE owner_id=?"
        )
        .get(scope.owner_id);
      const doc = this.sql
        .prepare(
          "SELECT coalesce(sum(bytes),0) bytes,count(*) n FROM documents_v2_image_assets WHERE document_id=?"
        )
        .get(documentId);
      if (
        Number(usage?.bytes) + input.data.length > 250_000_000 ||
        Number(usage?.n) >= 500 ||
        Number(doc?.bytes) + input.data.length > 40_000_000 ||
        Number(doc?.n) >= 100
      )
        throw new DocumentsV2StorageError("LIMIT");
      const id = randomUUID();
      this.sql
        .prepare(
          "INSERT INTO documents_v2_image_assets(id,document_id,project_id,owner_id,mime,width,height,bytes,sha256,data,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
        )
        .run(
          id,
          documentId,
          scope.project_id,
          scope.owner_id,
          input.mime,
          input.width,
          input.height,
          input.data.length,
          digest,
          input.data,
          new Date().toISOString()
        );
      const result = this.get(scope, documentId, id);
      this.sql.exec("COMMIT");
      return result;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }
}
