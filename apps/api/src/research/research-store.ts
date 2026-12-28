import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ResearchRun, ResearchSearchMode, ResearchStatus, ResearchScope } from "@cosmora/core";

/** Tables must already be installed through managed migration 0028. No runtime DDL. */
export class ResearchStore {
  // Every secondary consumer must re-check the current project policy before copying a report.
  private exportGuard: (run: ResearchRun) => boolean = (run) => !run.project_documents?.length;
  setExportGuard(check: (run: ResearchRun) => boolean): void {
    this.exportGuard = check;
  }
  canExport(run: ResearchRun): boolean {
    return this.exportGuard(run);
  }
  hasExcludedPage(run: ResearchRun, excluded: ReadonlySet<string>): boolean {
    const blocked = (url: string) => excluded.has(createHash("sha256").update(url).digest("hex"));
    return (
      run.sources.some(
        (source) =>
          blocked(source.url) ||
          (!!source.project_source_id && excluded.has(source.project_source_id))
      ) || run.candidates.some((item) => blocked(item.url))
    );
  }
  /** Privacy export runs after the active-owner API has fenced all project reads. No document text is persisted. */
  privacyList(owner: string): ResearchRun[] {
    if (!this.isFenced(owner)) throw Error("RESEARCH_QUIESCE_REQUIRED");
    const runs = this.list(owner);
    if (!runs.some((run) => run.sources.length || run.candidates.length)) return runs;
    const rows = this.sqlite
      .prepare(
        "SELECT project_id, source_id FROM project_source_exclusions WHERE owner_id=? AND source_kind='research_page'"
      )
      .all(owner) as { project_id: string; source_id: string }[];
    return runs.map((run) => {
      const excluded = new Set(
        rows.filter((row) => row.project_id === run.project_id).map((row) => row.source_id)
      );
      if (!excluded.size || !this.hasExcludedPage(run, excluded)) return run;
      const redacted = {
        ...run,
        stage: "Материалы исключены владельцем",
        sources: [],
        candidates: [],
        answer: null,
        receipts: []
      };
      return redacted;
    });
  }
  exportList(owner: string): ResearchRun[] {
    return this.list(owner).filter((run) => this.canExport(run));
  }
  private readonly fencedOwners = new Set<string>();
  fence(ownerId: string): void {
    this.fencedOwners.add(ownerId);
  }
  unfence(ownerId: string): void {
    this.fencedOwners.delete(ownerId);
  }
  isFenced(ownerId: string): boolean {
    return this.fencedOwners.has(ownerId);
  }
  constructor(private readonly sqlite: DatabaseSync) {
    // Never silently restart external network work after a process crash.
    const interrupted = sqlite
      .prepare(
        "SELECT id, payload_json FROM research_v1_runs WHERE status IN ('searching', 'reading', 'queued', 'synthesizing')"
      )
      .all() as unknown as Array<{ id: string; payload_json: string }>;
    for (const item of interrupted) {
      const run = JSON.parse(item.payload_json) as ResearchRun;
      // If synthesis may have reached provider, do not re-dispatch after crash.
      if (run.model?.phase === "dispatching" && run.model.usage_state === "committed") {
        run.model.phase = "failed";
        run.error_code = "SYNTHESIS_INTERRUPTED_AFTER_SETTLEMENT";
        run.status = "failed";
        run.stage =
          "Учёт модели подтверждён, но отчёт не был сохранён; повтор только по запросу владельца.";
      } else if (run.model?.phase === "dispatching") {
        run.model.phase = "uncertain";
        run.model.usage_state = "uncertain";
        run.error_code = "MODEL_USAGE_UNCERTAIN";
        run.status = "failed";
        run.stage = "Модель прервана при перезапуске; резерв расхода удержан. Автоповтор запрещён.";
      } else {
        run.status = "paused";
        run.stage = "Остановлено при перезапуске сервера. Можно продолжить.";
      }
      this.#write(run);
    }
  }
  #write(run: ResearchRun): void {
    // History and export use updated_at as a revision, including writes in the same millisecond.
    run.updated_at = new Date(Math.max(Date.now(), Date.parse(run.updated_at) + 1)).toISOString();
    this.sqlite
      .prepare(
        "UPDATE research_v1_runs SET status = ?, payload_json = ?, updated_at = ? WHERE id = ?"
      )
      .run(run.status, JSON.stringify(run), run.updated_at, run.id);
  }
  create(
    ownerId: string,
    actorId: string,
    projectId: string,
    question: string,
    id: string = randomUUID(),
    modelRequested?: boolean,
    parentRunId?: string,
    reuseParentEvidence = false,
    searchMode?: ResearchSearchMode,
    plannedQueries?: string[],
    scope?: ResearchScope,
    documents?: ResearchRun["project_documents"]
  ): ResearchRun {
    if (this.isFenced(ownerId)) throw Error("RESEARCH_OWNER_QUIESCED");
    const count = this.sqlite
      .prepare("SELECT count(*) as total FROM research_v1_runs WHERE owner_id = ?")
      .get(ownerId) as { total: number };
    if (count.total >= 25) throw new Error("RESEARCH_QUOTA");
    const timestamp = new Date().toISOString();
    const run: ResearchRun = {
      id,
      owner_id: ownerId,
      actor_id: actorId,
      project_id: projectId,
      question,
      ...(searchMode ? { search_mode: searchMode, search_queries: [] } : {}),
      ...(plannedQueries ? { planned_queries: [...plannedQueries] } : {}),
      ...(scope ? { scope: structuredClone(scope) } : {}),
      ...(documents?.length ? { project_documents: documents } : {}),
      ...(parentRunId ? { parent_run_id: parentRunId } : {}),
      ...(reuseParentEvidence ? { reuse_parent_evidence: true } : {}),
      activity: { searches: 0, read_attempts: 0, reused: 0, model_dispatches: 0 },
      status: "queued",
      stage: "В очереди",
      candidates: [],
      next_index: 0,
      sources: [],
      attempts: 0,
      error_code: null,
      ...(modelRequested !== undefined
        ? { model_requested: modelRequested, initial_model_requested: modelRequested }
        : {}),
      answer: null,
      model: { phase: "pending", run_id: null, usage_state: "none", error_code: null, revision: 0 },
      created_at: timestamp,
      updated_at: timestamp
    };
    this.sqlite
      .prepare(
        "INSERT INTO research_v1_runs (id, owner_id, project_id, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .run(run.id, ownerId, projectId, run.status, JSON.stringify(run), timestamp, timestamp);
    return run;
  }
  delete(id: string, ownerId: string): boolean {
    return (
      this.sqlite
        .prepare(
          "DELETE FROM research_v1_runs WHERE id = ? AND owner_id = ? AND status IN ('completed', 'failed', 'cancelled', 'paused')"
        )
        .run(id, ownerId).changes === 1
    );
  }
  get(id: string, ownerId: string): ResearchRun | null {
    const row = this.sqlite
      .prepare("SELECT payload_json FROM research_v1_runs WHERE id = ? AND owner_id = ?")
      .get(id, ownerId) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as ResearchRun) : null;
  }
  list(ownerId: string): ResearchRun[] {
    return (
      this.sqlite
        .prepare(
          "SELECT payload_json FROM research_v1_runs WHERE owner_id = ? ORDER BY created_at DESC LIMIT 25"
        )
        .all(ownerId) as unknown as Array<{ payload_json: string }>
    ).map((row) => JSON.parse(row.payload_json) as ResearchRun);
  }
  /** Owner privacy deletion excludes usage ledger, provider accounting and system audit. */
  deleteOwner(ownerId: string): number {
    if (!this.isFenced(ownerId)) throw Error("RESEARCH_QUIESCE_REQUIRED");
    return Number(
      this.sqlite.prepare("DELETE FROM research_v1_runs WHERE owner_id = ?").run(ownerId).changes
    );
  }
  /** Changes are serialized on the synchronous SQLite connection; abort wins over late results. */
  update(
    id: string,
    ownerId: string,
    statuses: ResearchStatus[],
    change: (run: ResearchRun) => void
  ): ResearchRun | null {
    if (this.isFenced(ownerId)) return null;
    const run = this.get(id, ownerId);
    if (!run || !statuses.includes(run.status)) return null;
    change(run);
    this.#write(run);
    return run;
  }
}
