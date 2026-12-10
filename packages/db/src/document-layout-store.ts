import type { DatabaseSync } from "node:sqlite";
import { DocumentLayoutSampleSchema } from "@cosmora/contracts";
import { Value } from "typebox/value";
import {
  DocumentSourceStore,
  DocumentSourceError,
  type DocumentSourceScope
} from "./document-source-store.js";

export class DocumentLayoutStore {
  private readonly sources: DocumentSourceStore;
  constructor(private readonly sql: DatabaseSync) {
    this.sources = new DocumentSourceStore(sql);
  }
  get(scope: DocumentSourceScope, id: string) {
    const source = this.sources.get(scope, id);
    const row = this.sql
      .prepare(
        "SELECT original_sha256,reader_version,sample_json FROM documents_v2_layout_samples WHERE source_id=?"
      )
      .get(id);
    if (!row) return null;
    const sample: unknown = JSON.parse(String(row.sample_json));
    if (
      !source.sealed ||
      source.sha256 !== row.original_sha256 ||
      !Value.Check(DocumentLayoutSampleSchema, sample)
    )
      throw new DocumentSourceError("CORRUPT");
    return {
      source_id: id,
      original_sha256: source.sha256,
      reader_version: String(row.reader_version),
      sample
    };
  }
  put(scope: DocumentSourceScope, id: string, version: string, sample: unknown) {
    const source = this.sources.get(scope, id);
    if (
      !source.sealed ||
      !Value.Check(DocumentLayoutSampleSchema, sample) ||
      !/^[A-Za-z0-9._:-]{1,128}$/u.test(version) ||
      (sample.method === "docx_declared" ? source.format !== "docx" : source.format !== "pdf")
    )
      throw new DocumentSourceError("INVALID_FILE");
    const serialized = JSON.stringify(sample);
    const old = this.get(scope, id);
    if (old) {
      if (old.reader_version !== version || JSON.stringify(old.sample) !== serialized)
        throw new DocumentSourceError("CONFLICT");
      return old;
    }
    this.sql
      .prepare(
        "INSERT INTO documents_v2_layout_samples(source_id,original_sha256,reader_version,sample_json) VALUES(?,?,?,?)"
      )
      .run(id, source.sha256, version, serialized);
    return this.get(scope, id)!;
  }
}
