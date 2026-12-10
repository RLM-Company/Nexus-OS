import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  DocumentTemplateInputSchema,
  type DocumentTemplateInput,
  type StoredDocumentTemplate
} from "@cosmora/contracts";
import { Value } from "typebox/value";
import {
  DocumentSourceStore,
  DocumentSourceError,
  type DocumentSourceScope
} from "./document-source-store.js";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
type Row = { id: string; revision: number; content_json: string; sha256: string };
export class DocumentTemplateStore {
  private readonly sources: DocumentSourceStore;
  constructor(private readonly sql: DatabaseSync) {
    this.sources = new DocumentSourceStore(sql);
  }
  private authorize(scope: DocumentSourceScope) {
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
  private decode(row: Row): StoredDocumentTemplate {
    const input: unknown = JSON.parse(row.content_json);
    if (digest(row.content_json) !== row.sha256 || !Value.Check(DocumentTemplateInputSchema, input))
      throw new DocumentSourceError("CORRUPT");
    return { ...input, id: row.id, revision: row.revision };
  }
  get(scope: DocumentSourceScope, id: string, revision?: number): StoredDocumentTemplate {
    this.authorize(scope);
    const row = (
      revision === undefined
        ? this.sql
            .prepare(
              "SELECT * FROM documents_v2_templates WHERE id=? AND project_id=? AND owner_id=? ORDER BY revision DESC LIMIT 1"
            )
            .get(id, scope.project_id, scope.owner_id)
        : this.sql
            .prepare(
              "SELECT * FROM documents_v2_templates WHERE id=? AND project_id=? AND owner_id=? AND revision=?"
            )
            .get(id, scope.project_id, scope.owner_id, revision)
    ) as Row | undefined;
    if (!row) throw new DocumentSourceError("NOT_FOUND");
    return this.decode(row);
  }
  list(scope: DocumentSourceScope): StoredDocumentTemplate[] {
    this.authorize(scope);
    return (
      this.sql
        .prepare(
          `SELECT t.* FROM documents_v2_templates t WHERE t.owner_id=? AND t.project_id=?
      AND NOT EXISTS (SELECT 1 FROM documents_v2_templates n WHERE n.id=t.id AND n.revision>t.revision)
      ORDER BY t.created_at DESC,t.id`
        )
        .all(scope.owner_id, scope.project_id) as Row[]
    ).map((row) => this.decode(row));
  }
  save(
    scope: DocumentSourceScope,
    input: DocumentTemplateInput,
    previous?: { id: string; revision: number }
  ): StoredDocumentTemplate {
    if (!Value.Check(DocumentTemplateInputSchema, input))
      throw new DocumentSourceError("INVALID_FILE");
    const layout = input.page_layout;
    if (
      !input.name.trim() ||
      layout.margin_left_mm + layout.margin_right_mm >= layout.width_mm ||
      layout.margin_top_mm + layout.margin_bottom_mm >= layout.height_mm ||
      new Set(input.sections.map((s) => s.id)).size !== input.sections.length ||
      input.sections.some((s) => !s.heading.trim()) ||
      new Set(input.references.map((r) => r.source_id)).size !== input.references.length
    )
      throw new DocumentSourceError("INVALID_FILE");
    const serialized = JSON.stringify(input);
    if (Buffer.byteLength(serialized) > 64000) throw new DocumentSourceError("LIMIT");
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      this.authorize(scope);
      for (const reference of input.references) {
        const original = this.sources.get(scope, reference.source_id);
        if (!original.sealed || original.sha256 !== reference.sha256)
          throw new DocumentSourceError("CONFLICT");
      }
      const id = previous?.id ?? randomUUID();
      const revision = previous ? previous.revision + 1 : 1;
      if (previous && this.get(scope, id).revision !== previous.revision)
        throw new DocumentSourceError("CONFLICT");
      if (revision > 100) throw new DocumentSourceError("LIMIT");
      const count = this.sql
        .prepare("SELECT count(*) n FROM documents_v2_templates WHERE owner_id=?")
        .get(scope.owner_id);
      if (Number(count?.n) >= 1000) throw new DocumentSourceError("LIMIT");
      this.sql
        .prepare(
          "INSERT INTO documents_v2_templates(id,revision,project_id,owner_id,content_json,sha256,created_at) VALUES(?,?,?,?,?,?,?)"
        )
        .run(
          id,
          revision,
          scope.project_id,
          scope.owner_id,
          serialized,
          digest(serialized),
          new Date().toISOString()
        );
      const result = this.get(scope, id, revision);
      this.sql.exec("COMMIT");
      return result;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }
}
