import { randomUUID, createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { LibraryHitRow } from "./document-library-store.js";

export type AnswerSource = Pick<
  LibraryHitRow,
  "chunk_id" | "file_id" | "name" | "page" | "line_start" | "line_end" | "content"
> & {
  ref: string;
  /** Version/sha256 of the source file captured when the answer was produced.
   *  Optional for legacy runs. Used to detect stale evidence on read. */
  file_version?: string;
  file_sha256?: string;
};

/** Honest validity of a saved answer's evidence at read time. `stale` means at
 *  least one source changed/disappeared/was excluded since the answer was made;
 *  the answer text is kept as history, never silently presented as current. */
export type AnswerValidity = {
  valid: boolean;
  stale: boolean;
  changed_file_ids: string[];
  deleted_file_ids: string[];
  excluded_file_ids: string[];
};
export type DocumentAnalysisCoverage = {
  sources_sha256?: string;
  total_chunks: number;
  analyzed_chunks: number;
  reused_chunks?: number;
  indexed_chunks_read?: number;
  failed_chunks: number;
  phase: "reading" | "synthesis" | "complete";
  files: Array<{
    name: string;
    file_id?: string;
    version?: string;
    sha256?: string;
    bytes?: number;
    analyzed_pages?: number;
    chunks: number;
    analyzed_chunks: number;
    failed_chunks: number;
    is_pdf: boolean;
    total_pages: number | null;
    indexed_pages: number | null;
    unindexed_page_ranges?: Array<[number, number]>;
  }>;
};
export type DocumentAnswer = {
  id: string;
  project_id: string;
  owner_id: string;
  question: string;
  selected_file_ids: string[];
  sources: AnswerSource[];
  answer: string | null;
  coverage: DocumentAnalysisCoverage | null;
  citations: string[];
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  error_code: string | null;
  /** Stable retry link. Optional: legacy runs have neither field. */
  retry_of?: string | null;
  retry_request_id?: string | null;
  created_at: string;
  updated_at: string;
};
export class DocumentAnswerError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "CONFLICT" | "INVALID_SOURCES" | "QUIESCED" | "SOURCE_EXCLUDED"
  ) {
    super(code);
  }
}
const json = <T>(value: string): T => JSON.parse(value) as T;
const asAnswer = (row: Record<string, unknown>): DocumentAnswer => ({
  id: String(row.id),
  project_id: String(row.project_id),
  owner_id: String(row.owner_id),
  question: String(row.question),
  selected_file_ids: json<string[]>(String(row.selected_files_json)),
  sources: json<AnswerSource[]>(String(row.sources_json)),
  coverage:
    typeof row.coverage_json === "string"
      ? json<DocumentAnalysisCoverage>(row.coverage_json)
      : null,
  answer: row.answer_text as string | null,
  citations: json<string[]>(String(row.citations_json)),
  status: row.status as DocumentAnswer["status"],
  error_code: row.error_code as string | null,
  retry_of: typeof row.retry_of === "string" && row.retry_of ? row.retry_of : null,
  retry_request_id:
    typeof row.retry_request_id === "string" && row.retry_request_id ? row.retry_request_id : null,
  created_at: String(row.created_at),
  updated_at: String(row.updated_at)
});
export class DocumentAnswerStore {
  constructor(private readonly sqlite: DatabaseSync) {}
  list(projectId: string, ownerId: string): DocumentAnswer[] {
    this.assertProject(projectId, ownerId);
    return (
      this.sqlite
        .prepare(
          `SELECT * FROM document_answer_runs WHERE project_id=? AND owner_id=?
      ORDER BY created_at DESC LIMIT 40`
        )
        .all(projectId, ownerId) as Record<string, unknown>[]
    ).map(asAnswer);
  }
  get(projectId: string, ownerId: string, id: string): DocumentAnswer | null {
    const row = this.sqlite
      .prepare(
        `SELECT * FROM document_answer_runs
      WHERE id=? AND project_id=? AND owner_id=?`
      )
      .get(id, projectId, ownerId);
    return row ? asAnswer(row) : null;
  }
  assertProject(projectId: string, ownerId: string): void {
    if (
      !this.sqlite
        .prepare("SELECT 1 FROM projects WHERE id=? AND owner_id=?")
        .get(projectId, ownerId)
    )
      throw new DocumentAnswerError("NOT_FOUND");
  }
  /** Honest read-time check of an answer's evidence. Answers are kept as
   *  history; this only reports which sources no longer match the saved run.
   *  `excludedFileIds` comes from the route from current project exclusions so
   *  revoked material is never presented as current evidence. */
  validity(answer: DocumentAnswer, excludedFileIds: readonly string[] = []): AnswerValidity {
    const excluded = new Set(excludedFileIds);
    const recorded = new Map<string, { version?: string; sha256?: string }>();
    for (const source of answer.sources)
      if (source.file_id)
        recorded.set(source.file_id, {
          ...recorded.get(source.file_id),
          ...(source.file_version ? { version: source.file_version } : {}),
          ...(source.file_sha256 ? { sha256: source.file_sha256 } : {})
        });
    for (const file of answer.coverage?.files ?? [])
      if (file.file_id)
        recorded.set(file.file_id, {
          ...recorded.get(file.file_id),
          ...(file.version ? { version: file.version } : {}),
          ...(file.sha256 ? { sha256: file.sha256 } : {})
        });
    for (const id of answer.selected_file_ids) if (!recorded.has(id)) recorded.set(id, {});

    const changed_file_ids: string[] = [];
    const deleted_file_ids: string[] = [];
    const excluded_file_ids: string[] = [];
    const lookup = this.sqlite.prepare(
      "SELECT updated_at FROM document_library_files WHERE id=? AND project_id=? AND owner_id=?"
    );
    const original = this.sqlite.prepare(
      "SELECT original FROM document_library_files WHERE id=? AND project_id=? AND owner_id=?"
    );
    for (const [id, expected] of recorded) {
      if (excluded.has(id)) {
        excluded_file_ids.push(id);
        continue;
      }
      const current = lookup.get(id, answer.project_id, answer.owner_id) as
        { updated_at: string } | undefined;
      if (!current) {
        deleted_file_ids.push(id);
        continue;
      }
      const changedVersion = Boolean(expected.version && current.updated_at !== expected.version);
      let changedSha = false;
      if (expected.sha256) {
        const bytes = original.get(id, answer.project_id, answer.owner_id) as
          { original: Uint8Array } | undefined;
        changedSha =
          !bytes ||
          createHash("sha256").update(Buffer.from(bytes.original)).digest("hex") !==
            expected.sha256;
      }
      if (changedVersion || changedSha) changed_file_ids.push(id);
    }
    const stale =
      changed_file_ids.length > 0 || deleted_file_ids.length > 0 || excluded_file_ids.length > 0;
    const verifiable =
      recorded.size > 0 &&
      [...recorded.values()].every((expected) => Boolean(expected.version || expected.sha256));
    return {
      valid: !stale && verifiable,
      stale,
      changed_file_ids: [...new Set(changed_file_ids)],
      deleted_file_ids: [...new Set(deleted_file_ids)],
      excluded_file_ids: [...new Set(excluded_file_ids)]
    };
  }
  create(
    projectId: string,
    ownerId: string,
    question: string,
    fileIds: string[],
    sources: AnswerSource[],
    coverage?: DocumentAnalysisCoverage,
    retry?: { of: string; requestId: string }
  ): DocumentAnswer {
    if (
      !fileIds.length ||
      fileIds.length > (coverage ? 100 : 20) ||
      (!coverage && !sources.length) ||
      sources.length > 8 ||
      sources.some((source, i) => source.ref !== `S${i + 1}` || !fileIds.includes(source.file_id))
    )
      throw new DocumentAnswerError("INVALID_SOURCES");
    const id = randomUUID();
    const at = new Date().toISOString();
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.assertProject(projectId, ownerId);
      const existing = retry && this.findByRetryRequest(projectId, ownerId, retry.requestId);
      if (existing) {
        if (existing.retry_of !== retry.of) throw new DocumentAnswerError("CONFLICT");
        this.sqlite.exec("COMMIT");
        return existing;
      }
      // Revalidate every selected chunk at creation time (search results are not trusted).
      for (const source of sources) {
        const row = this.sqlite
          .prepare(
            `SELECT c.id, c.content, c.page, c.line_start,c.line_end, f.name
          FROM document_library_chunks c JOIN document_library_files f ON f.id=c.file_id
          WHERE c.id=? AND c.file_id=? AND f.project_id=? AND f.owner_id=? AND f.status='ready'`
          )
          .get(source.chunk_id, source.file_id, projectId, ownerId);
        if (
          !row ||
          row.content !== source.content ||
          row.name !== source.name ||
          row.page !== source.page ||
          row.line_start !== source.line_start ||
          row.line_end !== source.line_end
        )
          throw new DocumentAnswerError("INVALID_SOURCES");
      }
      this.sqlite
        .prepare(
          `INSERT INTO document_answer_runs
        (id,project_id,owner_id,question,selected_files_json,sources_json,coverage_json,status,retry_of,retry_request_id,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,'queued',?,?,?,?)`
        )
        .run(
          id,
          projectId,
          ownerId,
          question,
          JSON.stringify(fileIds),
          JSON.stringify(sources),
          coverage ? JSON.stringify(coverage) : null,
          retry?.of ?? null,
          retry?.requestId ?? null,
          at,
          at
        );
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
    return this.get(projectId, ownerId, id)!;
  }
  transition(
    projectId: string,
    ownerId: string,
    id: string,
    from: DocumentAnswer["status"],
    to: DocumentAnswer["status"],
    output: {
      answer?: string;
      citations?: string[];
      error?: string;
      sources?: AnswerSource[];
      coverage?: DocumentAnalysisCoverage;
    } = {}
  ): boolean {
    return (
      Number(
        this.sqlite
          .prepare(
            `UPDATE document_answer_runs SET status=?, answer_text=COALESCE(?,answer_text),
      citations_json=COALESCE(?,citations_json), sources_json=COALESCE(?,sources_json),
      coverage_json=COALESCE(?,coverage_json), error_code=?,updated_at=?
      WHERE id=? AND project_id=? AND owner_id=? AND status=?
        AND EXISTS(SELECT 1 FROM projects WHERE id=? AND owner_id=?)`
          )
          .run(
            to,
            output.answer ?? null,
            output.citations ? JSON.stringify(output.citations) : null,
            output.sources ? JSON.stringify(output.sources) : null,
            output.coverage ? JSON.stringify(output.coverage) : null,
            output.error ?? null,
            new Date().toISOString(),
            id,
            projectId,
            ownerId,
            from,
            projectId,
            ownerId
          ).changes
      ) === 1
    );
  }
  /** Look up a verified checkpoint in the retry lineage with the exact current input. */
  batch(
    projectId: string,
    ownerId: string,
    runId: string,
    ordinal: number,
    hash: string
  ): { notes: string } | null {
    const row = this.sqlite
      .prepare(
        `WITH RECURSIVE lineage(id, retry_of) AS (
         SELECT r.id, r.retry_of FROM document_answer_runs r
         JOIN projects p ON p.id=r.project_id AND p.owner_id=r.owner_id
         WHERE r.id=? AND r.project_id=? AND r.owner_id=?
         UNION
         SELECT r.id, r.retry_of FROM document_answer_runs r
         JOIN lineage l ON r.id=l.retry_of
         WHERE r.project_id=? AND r.owner_id=?
       )
       SELECT b.notes_json FROM lineage l JOIN document_answer_batches b ON b.run_id=l.id
       WHERE b.ordinal=? AND b.input_hash=? AND b.verified=1 LIMIT 1`
      )
      .get(runId, projectId, ownerId, projectId, ownerId, ordinal, hash);
    return row ? { notes: String(row.notes_json) } : null;
  }

  saveBatch(
    run: Pick<DocumentAnswer, "id" | "project_id" | "owner_id">,
    ordinal: number,
    hash: string,
    notes: string,
    coverage: DocumentAnalysisCoverage,
    verified = true
  ): boolean {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const updated = this.transition(run.project_id, run.owner_id, run.id, "running", "running", {
        coverage
      });
      if (updated) {
        this.sqlite
          .prepare(
            "INSERT INTO document_answer_batches (run_id, ordinal, input_hash, notes_json, verified) VALUES (?,?,?,?,?)"
          )
          .run(run.id, ordinal, hash, notes, verified ? 1 : 0);
      }
      this.sqlite.exec("COMMIT");
      return updated;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  *batches(run: Pick<DocumentAnswer, "id" | "project_id" | "owner_id">): Iterable<{
    ordinal: number;
    input_hash: string;
    notes: string;
    verified: boolean;
  }> {
    // Keyset pages release the SQLite cursor before waiting for a synthesis provider.
    let after = -1;
    for (;;) {
      const rows = this.sqlite
        .prepare(
          `SELECT b.ordinal, b.input_hash, b.notes_json, b.verified FROM document_answer_batches b
         JOIN document_answer_runs r ON r.id=b.run_id
         JOIN projects p ON p.id=r.project_id AND p.owner_id=r.owner_id
         WHERE r.id=? AND r.project_id=? AND r.owner_id=? AND b.ordinal>?
         ORDER BY b.ordinal LIMIT 8`
        )
        .all(run.id, run.project_id, run.owner_id, after);
      if (!rows.length) return;
      for (const row of rows) {
        after = Number(row.ordinal);
        yield {
          ordinal: after,
          input_hash: String(row.input_hash),
          notes: String(row.notes_json),
          verified: row.verified === 1
        };
      }
    }
  }

  /** Find the exact server-side task created by a retry attempt, scoped to owner
   * and project. The client's id is stable across a lost response and reload. */
  findByRetryRequest(projectId: string, ownerId: string, requestId: string): DocumentAnswer | null {
    const row = this.sqlite
      .prepare(
        "SELECT * FROM document_answer_runs WHERE project_id=? AND owner_id=? AND retry_request_id=? ORDER BY created_at DESC LIMIT 1"
      )
      .get(projectId, ownerId, requestId) as Record<string, unknown> | undefined;
    return row ? asAnswer(row) : null;
  }
  cancel(
    projectId: string,
    ownerId: string,
    id: string,
    reason: "CANCELLED" | "PAUSED" = "CANCELLED"
  ): boolean {
    return (
      Number(
        this.sqlite
          .prepare(
            `UPDATE document_answer_runs SET status='cancelled',error_code=?,updated_at=?
      WHERE id=? AND project_id=? AND owner_id=? AND status IN ('queued','running')`
          )
          .run(reason, new Date().toISOString(), id, projectId, ownerId).changes
      ) === 1
    );
  }
  /** Never automatically re-dispatch an in-flight request after a process crash. Holds belong to canonical ledger. */
  recoverInterrupted(): number {
    return Number(
      this.sqlite
        .prepare(
          `UPDATE document_answer_runs SET status='failed',
      error_code=CASE WHEN status='running' THEN 'INTERRUPTED_UNCERTAIN' ELSE 'INTERRUPTED_BEFORE_DISPATCH' END,
      updated_at=? WHERE status IN ('running','queued')`
        )
        .run(new Date().toISOString()).changes
    );
  }
  exportOwner(ownerId: string): {
    manifest: Array<Record<string, unknown>>;
    files: Array<Record<string, unknown>>;
    chunks: Array<Record<string, unknown>>;
    answers: DocumentAnswer[];
    analysis_batches: Array<Record<string, unknown>>;
  } {
    const originals = this.sqlite
      .prepare(
        `SELECT f.id,f.project_id,f.name,f.media_type,f.bytes,f.original
      FROM document_library_files f JOIN projects p ON p.id=f.project_id
      WHERE f.owner_id=? AND p.owner_id=? ORDER BY f.project_id,f.id`
      )
      .iterate(ownerId, ownerId);
    const manifest: Array<Record<string, unknown>> = [];
    for (const original of originals)
      manifest.push({
        id: original.id,
        project_id: original.project_id,
        name: original.name,
        media_type: original.media_type,
        bytes: original.bytes,
        sha256: createHash("sha256")
          .update(original.original as Uint8Array)
          .digest("hex"),
        // Link must be fetched while authenticated, before destructive deletion.
        authenticated_url: `/api/v1/projects/${encodeURIComponent(String(original.project_id))}/document-library/${encodeURIComponent(String(original.id))}/download`
      });
    const answers = (
      this.sqlite
        .prepare("SELECT * FROM document_answer_runs WHERE owner_id=? ORDER BY created_at")
        .all(ownerId) as Record<string, unknown>[]
    ).map(asAnswer);
    const files = this.sqlite
      .prepare(
        `SELECT f.id,f.project_id,f.owner_id,f.name,f.format,
      f.media_type,f.bytes,f.status,f.error_code,f.characters,f.chunks,f.pdf_pages,f.created_at,f.updated_at
      FROM document_library_files f JOIN projects p ON p.id=f.project_id
      WHERE f.owner_id=? AND p.owner_id=? ORDER BY f.project_id,f.id`
      )
      .all(ownerId, ownerId);
    const chunks = this.sqlite
      .prepare(
        `SELECT c.file_id,c.ordinal,c.page,c.line_start,c.line_end,c.content
      FROM document_library_chunks c JOIN document_library_files f ON f.id=c.file_id
      JOIN projects p ON p.id=f.project_id
      WHERE f.owner_id=? AND p.owner_id=? ORDER BY c.file_id,c.ordinal`
      )
      .all(ownerId, ownerId);
    const analysis_batches = this.sqlite
      .prepare(
        `SELECT b.run_id, b.ordinal, b.input_hash, b.notes_json, b.verified
       FROM document_answer_batches b JOIN document_answer_runs r ON r.id=b.run_id
       JOIN projects p ON p.id=r.project_id AND p.owner_id=r.owner_id
       WHERE r.owner_id=? ORDER BY b.run_id,b.ordinal`
      )
      .all(ownerId);
    return { manifest, files, chunks, answers, analysis_batches };
  }
  deleteOwner(ownerId: string): { originals: number; answers: number } {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const answers = this.sqlite
        .prepare(
          "DELETE FROM document_answer_runs WHERE owner_id=? AND project_id IN (SELECT id FROM projects WHERE owner_id=?)"
        )
        .run(ownerId, ownerId);
      const originals = this.sqlite
        .prepare(
          "DELETE FROM document_library_files WHERE owner_id=? AND project_id IN (SELECT id FROM projects WHERE owner_id=?)"
        )
        .run(ownerId, ownerId);
      this.sqlite.exec("COMMIT");
      return { originals: Number(originals.changes), answers: Number(answers.changes) };
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}
