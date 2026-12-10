import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DocumentsV2Coverage } from "@cosmora/contracts";
import {
  DocumentSourceError,
  DocumentSourceStore,
  type DocumentSourceScope
} from "./document-source-store.js";

export type SourceExtraction = {
  source_id: string;
  original_sha256: string;
  total_pages: number;
  reader_version: string;
};
export type SourcePageInput =
  | { page: number; state: "text" | "ocr"; text: string }
  | { page: number; state: "blank" | "unreadable" | "failed" };
export type SourcePage = {
  page: number;
  state: SourcePageInput["state"];
  text: string | null;
  sha256: string | null;
  bytes: number;
};
const digest = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const LIMITS = {
  sourceBytes: 250_000_000,
  projectBytes: 500_000_000,
  ownerBytes: 1_000_000_000,
  pageBytes: 2_000_000,
  pages: 10_000
};

export class DocumentPageStore {
  private readonly sources: DocumentSourceStore;
  constructor(private readonly sql: DatabaseSync) {
    this.sources = new DocumentSourceStore(sql);
  }
  private tx<T>(action: () => T): T {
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
  private lookup(id: string): SourceExtraction | undefined {
    return this.sql
      .prepare(
        "SELECT source_id,original_sha256,total_pages,reader_version FROM documents_v2_extractions WHERE source_id=?"
      )
      .get(id) as SourceExtraction | undefined;
  }
  begin(scope: DocumentSourceScope, input: SourceExtraction): SourceExtraction {
    if (
      !Number.isSafeInteger(input.total_pages) ||
      input.total_pages < 1 ||
      input.total_pages > LIMITS.pages ||
      !/^[A-Za-z0-9._:-]{1,128}$/u.test(input.reader_version)
    )
      throw new DocumentSourceError("INVALID_FILE");
    return this.tx(() => {
      const source = this.sources.get(scope, input.source_id);
      if (!source.sealed || source.sha256 !== input.original_sha256)
        throw new DocumentSourceError("CONFLICT");
      const prior = this.lookup(source.id);
      if (prior) {
        if (
          prior.total_pages !== input.total_pages ||
          prior.original_sha256 !== input.original_sha256 ||
          prior.reader_version !== input.reader_version
        )
          throw new DocumentSourceError("CONFLICT");
        return prior;
      }
      this.sql
        .prepare(
          "INSERT INTO documents_v2_extractions(source_id,original_sha256,total_pages,reader_version) VALUES(?,?,?,?)"
        )
        .run(source.id, input.original_sha256, input.total_pages, input.reader_version);
      return input;
    });
  }
  get(scope: DocumentSourceScope, id: string): SourceExtraction {
    const source = this.sources.get(scope, id);
    const extraction = this.lookup(id);
    if (!extraction) throw new DocumentSourceError("NOT_FOUND");
    if (!source.sealed || extraction.original_sha256 !== source.sha256)
      throw new DocumentSourceError("CORRUPT");
    return extraction;
  }
  private readRow(id: string, page: number): SourcePage | undefined {
    return this.sql
      .prepare(
        "SELECT page,state,text,sha256,bytes FROM documents_v2_pages WHERE source_id=? AND page=?"
      )
      .get(id, page) as SourcePage | undefined;
  }
  read(scope: DocumentSourceScope, id: string, page: number): SourcePage | null {
    const extraction = this.get(scope, id);
    if (!Number.isSafeInteger(page) || page < 1 || page > extraction.total_pages)
      throw new DocumentSourceError("INVALID_FILE");
    const row = this.readRow(id, page);
    if (
      row &&
      (row.text === null
        ? row.sha256 !== null || row.bytes !== 0 || row.state === "text" || row.state === "ocr"
        : row.sha256 !== digest(row.text) ||
          row.bytes !== Buffer.byteLength(row.text) ||
          (row.state !== "text" && row.state !== "ocr"))
    )
      throw new DocumentSourceError("CORRUPT");
    return row ?? null;
  }
  put(scope: DocumentSourceScope, expected: SourceExtraction, input: SourcePageInput): SourcePage {
    if (
      !Number.isSafeInteger(input.page) ||
      !["text", "ocr", "blank", "unreadable", "failed"].includes(input.state)
    )
      throw new DocumentSourceError("INVALID_FILE");
    const textual = input.state === "text" || input.state === "ocr";
    if (textual && (!("text" in input) || typeof input.text !== "string"))
      throw new DocumentSourceError("INVALID_FILE");
    if (!textual && "text" in input) throw new DocumentSourceError("INVALID_FILE");
    const raw = "text" in input ? input.text : null;
    const bytes = raw === null ? 0 : Buffer.byteLength(raw);
    if (bytes > LIMITS.pageBytes) throw new DocumentSourceError("LIMIT");
    // Reject invalid UTF-16 rather than hashing two different strings as the same UTF-8 bytes.
    if (raw !== null && Buffer.from(raw, "utf8").toString("utf8") !== raw)
      throw new DocumentSourceError("INVALID_FILE");
    const text = raw?.trim() ? raw : null;
    const next: SourcePage = {
      page: input.page,
      state: textual && text === null ? "unreadable" : input.state,
      text,
      sha256: text === null ? null : digest(text),
      bytes: text === null ? 0 : bytes
    };
    return this.tx(() => {
      const actual = this.get(scope, expected.source_id);
      if (
        actual.original_sha256 !== expected.original_sha256 ||
        actual.reader_version !== expected.reader_version ||
        actual.total_pages !== expected.total_pages
      )
        throw new DocumentSourceError("CONFLICT");
      if (input.page < 1 || input.page > actual.total_pages)
        throw new DocumentSourceError("INVALID_FILE");
      const prior = this.read(scope, actual.source_id, input.page);
      if (prior) {
        if (prior.state !== next.state || prior.text !== next.text || prior.sha256 !== next.sha256)
          throw new DocumentSourceError("CONFLICT");
        return prior;
      }
      const totals = this.sql
        .prepare(
          `SELECT
        coalesce(sum(CASE WHEN p.source_id=? THEN p.bytes ELSE 0 END),0) source_bytes,
        coalesce(sum(CASE WHEN s.project_id=? THEN p.bytes ELSE 0 END),0) project_bytes,
        coalesce(sum(p.bytes),0) owner_bytes
        FROM documents_v2_pages p JOIN documents_v2_sources s ON s.id=p.source_id WHERE s.owner_id=?`
        )
        .get(actual.source_id, scope.project_id, scope.owner_id);
      if (
        Number(totals?.source_bytes) + next.bytes > LIMITS.sourceBytes ||
        Number(totals?.project_bytes) + next.bytes > LIMITS.projectBytes ||
        Number(totals?.owner_bytes) + next.bytes > LIMITS.ownerBytes
      )
        throw new DocumentSourceError("LIMIT");
      this.sql
        .prepare(
          "INSERT INTO documents_v2_pages(source_id,page,state,text,sha256,bytes) VALUES(?,?,?,?,?,?)"
        )
        .run(actual.source_id, next.page, next.state, next.text, next.sha256, next.bytes);
      return next;
    });
  }
  coverage(scope: DocumentSourceScope, id: string): DocumentsV2Coverage {
    const extraction = this.get(scope, id);
    const rows = this.sql
      .prepare("SELECT page,state FROM documents_v2_pages WHERE source_id=? ORDER BY page")
      .all(id) as Pick<SourcePage, "page" | "state">[];
    const states = new Map(rows.map((row) => [row.page, row.state]));
    return {
      source_id: id,
      source_revision: 1,
      total_pages: extraction.total_pages,
      pages: Array.from({ length: extraction.total_pages }, (_, i) => {
        const page = i + 1;
        const state = states.get(page);
        return {
          page,
          state:
            state === undefined
              ? "pending"
              : state === "failed" || state === "unreadable"
                ? state
                : "indexed"
        };
      })
    };
  }
}
