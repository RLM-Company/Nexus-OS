import {
  createResearchPassageSelector,
  deduplicateCandidates,
  RESEARCH_LIMITS,
  researchProfile,
  researchRunProfile,
  prioritizeResearchDomains,
  researchDomainAllowed,
  researchPassages,
  researchSourceReceipts,
  type ResearchRun,
  type ResearchStatus,
  type ResearchSource
} from "@cosmora/core";
import { createEvidenceSelector } from "@cosmora/contracts/research-evidence";
import type { WebSearch } from "../web-search.js";
import { ResearchNetworkError, ResearchPageReader, ResearchRobotsCache } from "./page-reader.js";
import {
  adaptiveWarpConcurrency,
  planWarpBatch,
  prepareWarpPage,
  readWarpBatch,
  WarpSourceIdentityCache,
  type PreparedWarpPage,
  type ReadOutcome
} from "./warp-read.js";
import type { ResearchStore } from "./research-store.js";
import type { ResearchSynthesis } from "./research-synthesis.js";
import { nextResearchQuery, rankResearchCandidates } from "./search-planner.js";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export interface ResearchStopGate {
  getProcessStop(): unknown;
  getProjectStop(projectId: string, ownerId: string): unknown;
}

export class ResearchCoordinator {
  private readonly active = new Map<string, AbortController>();
  private readonly tasks = new Set<Promise<unknown>>();
  constructor(
    private readonly store: ResearchStore,
    private readonly search: Pick<WebSearch, "search" | "configured">,
    private readonly reader = new ResearchPageReader(),
    private readonly stopGate?: ResearchStopGate,
    private readonly clock: () => number = () => performance.now(),
    private readonly policyAllows: (run: ResearchRun) => boolean = () => false,
    private readonly synthesis?: ResearchSynthesis,
    private readonly excludedSourceIds: (run: ResearchRun) => ReadonlySet<string> = () => new Set()
  ) {}
  private allowed(run: ResearchRun): boolean {
    return (
      this.policyAllows(run) &&
      !this.stopGate?.getProcessStop() &&
      !this.stopGate?.getProjectStop(run.project_id, run.owner_id)
    );
  }
  launch(run: ResearchRun): boolean {
    if (
      (!this.search.configured && !run.candidates.length && !run.sources.length) ||
      this.store.isFenced(run.owner_id) ||
      this.active.has(run.id) ||
      this.active.size >= 2 ||
      !this.allowed(run)
    )
      return false;
    if (
      run.attempts >= RESEARCH_LIMITS.maxAttempts ||
      !["queued", "paused"].includes(run.status) ||
      ["dispatching", "uncertain"].includes(run.model?.phase ?? "pending")
    )
      return false;
    const controller = new AbortController();
    this.active.set(run.id, controller);
    const task = this.work(run.id, run.owner_id, controller.signal)
      .catch(() => {
        this.store.update(
          run.id,
          run.owner_id,
          ["queued", "searching", "reading", "synthesizing"],
          (state) => {
            state.status = "failed";
            state.error_code = "RESEARCH_UNAVAILABLE";
            state.stage = "Исследование не завершено";
          }
        );
      })
      .finally(() => {
        if (this.active.get(run.id) === controller) this.active.delete(run.id);
        this.tasks.delete(task);
      });
    this.tasks.add(task);
    return true;
  }
  async recheckSource(run: ResearchRun, source: ResearchSource) {
    if (this.store.isFenced(run.owner_id) || !this.allowed(run))
      return { status: "blocked" } as const;
    if (this.active.has(run.id) || this.active.size >= 2) return { status: "busy" } as const;
    const controller = new AbortController();
    this.active.set(run.id, controller);
    const task = (async () => {
      let text = "";
      let failureReason: ResearchSource["failure_reason"];
      try {
        text = await this.reader.read(
          source.url,
          AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(RESEARCH_LIMITS.maxRunMilliseconds)
          ])
        );
      } catch (error) {
        failureReason = error instanceof ResearchNetworkError ? error.code : "SOURCE_UNREACHABLE";
      }
      if (
        controller.signal.aborted ||
        this.store.isFenced(run.owner_id) ||
        !this.store.get(run.id, run.owner_id) ||
        !this.allowed(run)
      )
        return { status: "blocked" } as const;
      const snapshot = {
        checked_at: new Date().toISOString(),
        previous_digest: source.content_digest ?? null
      };
      if (!text.trim())
        return {
          status: "unavailable",
          ...snapshot,
          failure_reason: failureReason ?? "NO_RELEVANT_EXCERPTS"
        } as const;
      const content_digest = createHash("sha256").update(text).digest("hex");
      const status = !source.content_digest
        ? "no_baseline"
        : content_digest === source.content_digest
          ? "unchanged"
          : "changed";
      return {
        status,
        ...snapshot,
        content_digest,
        missing_excerpts: source.passages.flatMap((passage, index) =>
          text.includes(passage) ? [] : [`E${index + 1}`]
        ),
        new_passages:
          run.search_mode && run.search_mode !== "search"
            ? createEvidenceSelector(run.question, run.planned_queries)(text)
            : researchPassages(text, run.question)
      };
    })();
    this.tasks.add(task);
    try {
      return await task;
    } finally {
      this.active.delete(run.id);
      this.tasks.delete(task);
    }
  }

  pause(id: string, ownerId: string): ResearchRun | null {
    const run = this.store.update(
      id,
      ownerId,
      ["queued", "searching", "reading", "synthesizing"],
      (state) => {
        if (state.status === "synthesizing" && state.model?.phase === "dispatching") {
          state.model.phase = "uncertain";
          state.model.usage_state = "uncertain";
        }
        state.status = "paused";
        state.stage = "Приостановлено владельцем";
      }
    );
    if (run) this.active.get(id)?.abort();
    return run;
  }
  cancel(id: string, ownerId: string): ResearchRun | null {
    const run = this.store.update(
      id,
      ownerId,
      ["queued", "paused", "searching", "reading", "synthesizing"],
      (state) => {
        if (state.status === "synthesizing" && state.model?.phase === "dispatching") {
          state.model.phase = "uncertain";
          state.model.usage_state = "uncertain";
        }
        state.status = "cancelled";
        state.stage = "Отменено владельцем";
      }
    );
    if (run) this.active.get(id)?.abort();
    return run;
  }
  /** Durable owner fence. No late worker may recreate data or write after delete. */
  async quiesce(ownerId: string): Promise<void> {
    for (const run of this.store.list(ownerId)) {
      this.pause(run.id, ownerId);
    }
    this.store.fence(ownerId);
    for (const run of this.store.list(ownerId)) this.active.get(run.id)?.abort();
    await Promise.allSettled([...this.tasks]);
  }
  async stop(): Promise<void> {
    for (const controller of this.active.values()) controller.abort();
    await Promise.allSettled([...this.tasks]);
  }
  private activeUpdate(
    id: string,
    owner: string,
    statuses: ResearchStatus[],
    cb: (run: ResearchRun) => void
  ): ResearchRun | null {
    return this.store.update(id, owner, statuses, (run) => {
      if (!this.allowed(run)) {
        run.status = "paused";
        run.stage = "Приостановлено системой безопасности";
      } else cb(run);
    });
  }
  private parentReport(run: ResearchRun): ResearchRun | undefined {
    if (!run.parent_run_id) return;
    const parent = this.store.get(run.parent_run_id, run.owner_id);
    if (parent?.project_id === run.project_id && parent.status === "completed") return parent;
  }
  private reusableSource(run: ResearchRun, url: string): ResearchSource | undefined {
    if (
      !run.reuse_parent_evidence ||
      !researchDomainAllowed(url, run.scope) ||
      run.scope?.time_range ||
      run.scope?.language
    )
      return;
    const parent = this.parentReport(run);
    if (!parent) return;
    const saved = parent.sources.find((source) => source.url === url && source.status === "read");
    if (!saved?.content_digest) return;
    const oldNumbers = new Set(parent.question.match(/\p{N}+/gu) ?? []);
    const addedNumbers = (run.question.match(/\p{N}+/gu) ?? []).filter(
      (value) => !oldNumbers.has(value)
    );
    const passages = researchPassages(saved.passages.join("\n"), run.question).filter((quote) => {
      const numbers: string[] = quote.match(/\p{N}+/gu) ?? [];
      return addedNumbers.every((value) => numbers.includes(value));
    });
    if (!passages.length) return;
    return { ...saved, passages, reused_from_run_id: parent.id };
  }
  private async work(id: string, owner: string, outer: AbortSignal): Promise<void> {
    const initial = this.store.get(id, owner);
    if (!initial) return;
    const profile = researchRunProfile(initial);
    const deep = researchProfile(initial.search_mode).maxQueries > 1;
    const robotsCache = deep ? new ResearchRobotsCache() : undefined;
    const identities = new WarpSourceIdentityCache();
    const selectPassages = deep
      ? createEvidenceSelector(initial.question, initial.planned_queries)
      : createResearchPassageSelector(initial.question);
    let readOutcomes = new Map<string, ReadOutcome<PreparedWarpPage>>();
    const deadline = this.clock() + profile.maxRunMilliseconds;
    const timed = AbortSignal.any([outer, AbortSignal.timeout(profile.maxRunMilliseconds)]);
    let run = this.activeUpdate(id, owner, ["queued", "paused"], (state) => {
      state.attempts++;
      state.error_code = null;
      state.status = state.candidates.length || state.sources.length ? "reading" : "searching";
      state.stage =
        state.status === "reading" ? "Продолжаем проверку источников" : "Поиск через SearxNG";
    });
    if (!run || run.status === "paused") return;
    for (;;) {
      if (run.status === "searching") {
        const query = deep
          ? (run.search_queries?.length ?? 0) < profile.maxQueries
            ? nextResearchQuery(run)
            : undefined
          : run.question;
        if (!query) {
          run = this.activeUpdate(id, owner, ["searching"], (state) => {
            state.status = "reading";
          });
        } else {
          try {
            const searching = this.activeUpdate(id, owner, ["searching"], (state) => {
              if (state.activity) state.activity.searches++;
              state.stage = `Поиск: ${query}`;
            });
            if (searching?.status !== "searching") return;
            const scoped = searching.scope;
            const result =
              deep || scoped
                ? await this.search.search(query, timed, undefined, {
                    limit:
                      scoped?.allow_domains?.length ||
                      scoped?.exclude_domains?.length ||
                      scoped?.prefer_domains?.length
                        ? 20
                        : deep
                          ? 6
                          : 5,
                    ...(scoped?.language ? { language: scoped.language } : {}),
                    ...(scoped?.time_range ? { timeRange: scoped.time_range } : {})
                  })
                : await this.search.search(query, timed);
            if (timed.aborted || this.clock() >= deadline) throw new Error("TIME_BUDGET");
            const excluded = this.excludedSourceIds(searching);
            run = this.activeUpdate(id, owner, ["searching"], (state) => {
              const count = result.result_count ?? result.items.length;
              state.discovery_count = deep ? (state.discovery_count ?? 0) + count : count;
              if (excluded.size) state.excluded_source_ids = [...excluded].sort();
              const known = new Set(state.candidates.map((candidate) => candidate.url));
              const fresh = deduplicateCandidates(
                prioritizeResearchDomains(result.items, state.scope),
                profile.maxCandidates
              ).filter(({ url }) => !known.has(url) && !excluded.has(identities.get(url)));
              if (deep) {
                state.candidates.push(
                  ...prioritizeResearchDomains(
                    rankResearchCandidates(fresh, query, state.candidates),
                    state.scope
                  ).slice(0, profile.maxCandidates - state.candidates.length)
                );
              } else {
                state.candidates = fresh;
              }
              if (state.search_mode)
                state.search_queries = [...(state.search_queries ?? []), query];
              state.status = "reading";
              state.stage = `Найдено ${state.candidates.length} адресов`;
            });
          } catch {
            if (!outer.aborted)
              this.activeUpdate(id, owner, ["searching"], (state) => {
                const attemptsRemaining = state.attempts < RESEARCH_LIMITS.maxAttempts;
                state.status = attemptsRemaining ? "paused" : "failed";
                state.error_code = "SEARCH_UNAVAILABLE";
                state.stage = attemptsRemaining
                  ? "Поисковая служба недоступна. Можно повторить попытку"
                  : "Поисковая служба недоступна. Попытки этого исследования исчерпаны";
              });
            return;
          }
        }
      }
      if (!run || run.status !== "reading") return;
      while (
        run.next_index < run.candidates.length &&
        run.sources.filter((s) => s.status === "read").length < profile.maxSources
      ) {
        if (timed.aborted || this.clock() >= deadline) {
          this.activeUpdate(id, owner, ["reading"], (state) => {
            state.status = "paused";
            state.stage = "Лимит времени. Можно продолжить";
          });
          return;
        }
        if (!this.allowed(run)) {
          this.pause(id, owner);
          return;
        }
        const candidate = run.candidates[run.next_index]!;
        const sourceId = identities.get(candidate.url);
        if (this.excludedSourceIds(run).has(sourceId)) {
          readOutcomes.delete(candidate.url);
          run = this.activeUpdate(id, owner, ["reading"], (state) => {
            state.excluded_source_ids = [
              ...new Set([...(state.excluded_source_ids ?? []), sourceId])
            ];
            state.next_index++;
          });
          if (run?.status !== "reading") return;
          continue;
        }
        const reused = this.reusableSource(run, candidate.url);
        if (reused) {
          readOutcomes.delete(candidate.url);
          const duplicateIndex = run.sources.findIndex(
            (source) => source.status === "read" && source.content_digest === reused.content_digest
          );
          run = this.activeUpdate(id, owner, ["reading"], (state) => {
            state.sources.push(
              duplicateIndex >= 0
                ? {
                    ...reused,
                    status: "duplicate",
                    passages: [],
                    duplicate_of: `S${duplicateIndex + 1}`
                  }
                : reused
            );
            state.next_index++;
            if (state.activity) state.activity.reused++;
          });
          if (run?.status !== "reading") return;
          continue;
        }
        if (!readOutcomes.has(candidate.url)) {
          const excluded = this.excludedSourceIds(run);
          const remaining =
            profile.maxSources - run.sources.filter((s) => s.status === "read").length;
          const current = run;
          const previousIdentityHits = identities.hitCount;
          const concurrency = adaptiveWarpConcurrency(
            deep,
            this.active.size,
            deadline - this.clock(),
            RESEARCH_LIMITS.maxRequestMilliseconds,
            run.attempts
          );
          const batch = planWarpBatch(
            run.candidates,
            run.next_index,
            remaining,
            (item) =>
              !excluded.has(identities.get(item.url)) && !this.reusableSource(current, item.url),
            concurrency
          );
          // Never mark an unverified candidate excluded. Re-enter the actual
          // exclusion check, or retain the serial path for an eligible item.
          if (!batch.length) {
            if (this.excludedSourceIds(run).has(sourceId)) continue;
            batch.push(candidate);
          }
          const started = this.activeUpdate(id, owner, ["reading"], (state) => {
            state.stage =
              batch.length > 1
                ? `Параллельное чтение ${batch.length} источников`
                : `Чтение ${state.next_index + 1} из ${state.candidates.length}`;
            if (state.activity) state.activity.read_attempts += batch.length;
          });
          if (started?.status !== "reading") return;
          if (timed.aborted) {
            if (!outer.aborted)
              this.activeUpdate(id, owner, ["reading"], (state) => {
                state.status = "paused";
                state.stage = "Лимит времени. Можно продолжить";
              });
            return;
          }
          const previousHits = robotsCache?.hitCount ?? 0;
          const measured = await readWarpBatch(
            batch,
            async (item) => {
              const text = await this.reader.read(item.url, timed, robotsCache);
              timed.throwIfAborted();
              return prepareWarpPage(text);
            },
            timed
          );
          readOutcomes = measured.outcomes;
          if (timed.aborted || this.clock() >= deadline) {
            if (!outer.aborted)
              this.activeUpdate(id, owner, ["reading"], (state) => {
                state.status = "paused";
                state.stage = "Лимит времени. Можно продолжить";
              });
            return;
          }
          const latest = this.store.get(id, owner);
          if (!latest || latest.status !== "reading" || this.store.isFenced(owner)) return;
          if (!this.allowed(latest)) {
            this.pause(id, owner);
            return;
          }
          run = latest;
          if (deep && run.activity) {
            run = this.activeUpdate(id, owner, ["reading"], (state) => {
              if (!state.activity) return;
              const warp = state.activity.warp ?? {
                completed_batches: 0,
                parallel_batches: 0,
                max_batch_size: 0,
                read_wall_ms: 0,
                summed_read_ms: 0,
                robots_cache_hits: 0,
                planning_cache_hits: 0,
                prepared_pages: 0,
                throttled_batches: 0
              };
              warp.completed_batches++;
              warp.parallel_batches += Number(batch.length > 1);
              warp.max_batch_size = Math.max(warp.max_batch_size, batch.length);
              warp.read_wall_ms += measured.wall_ms;
              warp.summed_read_ms += measured.sum_read_ms;
              warp.robots_cache_hits += (robotsCache?.hitCount ?? 0) - previousHits;
              warp.planning_cache_hits =
                (warp.planning_cache_hits ?? 0) + identities.hitCount - previousIdentityHits;
              warp.prepared_pages =
                (warp.prepared_pages ?? 0) +
                [...measured.outcomes.values()].filter((item) => item.status === "fulfilled")
                  .length;
              warp.throttled_batches = (warp.throttled_batches ?? 0) + Number(concurrency < 3);
              state.activity.warp = warp;
            });
            if (run?.status !== "reading") return;
          }
          // Recheck the exclusion list after network I/O before accepting any result.
          if (this.excludedSourceIds(run).has(sourceId)) continue;
        }
        const outcome = readOutcomes.get(candidate.url);
        readOutcomes.delete(candidate.url);
        let status: ResearchSource["status"] = "unavailable";
        let passages: string[] = [];
        let contentDigest: string | undefined;
        let duplicateOf: string | undefined;
        let duplicateInParent: ResearchSource["duplicate_in_parent"];
        let failureReason: ResearchSource["failure_reason"];
        try {
          if (!outcome) throw Error("WARP_MISSING_READ");
          if (outcome.status === "rejected")
            throw outcome.reason instanceof Error ? outcome.reason : Error("SOURCE_UNREACHABLE");
          const { text, digest } = outcome.value;
          if (timed.aborted) throw new Error("ABORTED");
          // Digest covers the exact bounded text, not the selected excerpts.
          const originalIndex = run.sources.findIndex(
            (source) => source.status === "read" && source.content_digest === digest
          );
          const parent = this.parentReport(run);
          const historical = parent?.sources.find(
            (source) =>
              source.url === candidate.url &&
              source.status === "duplicate" &&
              source.content_digest === digest
          );
          if (originalIndex >= 0) {
            status = "duplicate";
            contentDigest = digest;
            duplicateOf = `S${originalIndex + 1}`;
          } else if (parent && (historical?.duplicate_of || historical?.duplicate_in_parent)) {
            status = "duplicate";
            contentDigest = digest;
            duplicateInParent = historical.duplicate_in_parent ?? {
              run_id: parent.id,
              source_id: historical.duplicate_of!
            };
          } else {
            passages = selectPassages(text);
            if (passages.length) {
              status = "read";
            } else {
              failureReason = "NO_RELEVANT_EXCERPTS";
            }
            if (text.trim()) contentDigest = digest;
          }
        } catch (error) {
          if (timed.aborted) {
            if (!outer.aborted)
              this.activeUpdate(id, owner, ["reading"], (state) => {
                state.status = "paused";
                state.stage = "Лимит времени. Можно продолжить";
              });
            return;
          }
          failureReason = error instanceof ResearchNetworkError ? error.code : "SOURCE_UNREACHABLE";
          if (error instanceof ResearchNetworkError) {
            if (error.code === "SOURCE_TEMPORARY" && run.attempts < RESEARCH_LIMITS.maxAttempts) {
              this.activeUpdate(id, owner, ["reading"], (state) => {
                state.status = "paused";
                state.error_code = "SOURCE_TEMPORARY";
                state.stage = `Источник ${state.next_index + 1} временно недоступен. Можно продолжить с него.`;
              });
              return;
            }
            status =
              error.code === "ROBOTS_DENIED"
                ? "robots_denied"
                : error.code === "NETWORK_DENIED"
                  ? "network_denied"
                  : "unavailable";
          }
        }
        run = this.activeUpdate(id, owner, ["reading"], (state) => {
          state.sources.push({
            ...candidate,
            project_source_id: sourceId,
            status,
            passages,
            checked_at: new Date().toISOString(),
            ...(contentDigest ? { content_digest: contentDigest } : {}),
            ...(failureReason ? { failure_reason: failureReason } : {}),
            ...(duplicateOf ? { duplicate_of: duplicateOf } : {}),
            ...(duplicateInParent ? { duplicate_in_parent: duplicateInParent } : {})
          });
          state.next_index++;
        });
        if (!run || run.status !== "reading") return;
      }
      if (
        !deep ||
        run.sources.filter((source) => source.status === "read").length >= profile.maxSources ||
        run.candidates.length >= profile.maxCandidates ||
        (run.search_queries?.length ?? 0) >= profile.maxQueries ||
        !nextResearchQuery(run)
      )
        break;
      if (timed.aborted || this.clock() >= deadline) {
        this.activeUpdate(id, owner, ["reading"], (state) => {
          state.status = "paused";
          state.stage = "Лимит времени. Можно продолжить";
        });
        return;
      }
      run = this.activeUpdate(id, owner, ["reading"], (state) => {
        state.status = "searching";
        state.stage = "Дополнительный поиск по оставшимся аспектам вопроса";
      });
      if (!run || run.status !== "searching") return;
    }
    run = this.activeUpdate(id, owner, ["reading"], (state) => {
      if (!state.sources.some((source) => source.status === "read")) {
        state.status = "failed";
        state.error_code = "NO_READABLE_SOURCES";
        state.stage = "Доступных страниц с подходящими фрагментами не найдено";
      } else if (!state.model_requested) {
        state.status = "completed";
        state.stage = "Выдержки готовы. Для модельного ответа запустите синтез";
      } else {
        state.status = "synthesizing";
        state.stage = "Подготовка модельного синтеза";
      }
    });
    if (!run || run.status !== "synthesizing" || outer.aborted) return;
    if (!this.synthesis) {
      this.activeUpdate(id, owner, ["synthesizing"], (state) => {
        state.status = "paused";
        state.error_code = "MODEL_UNAVAILABLE";
        state.stage = "Модель или общий учёт расходов не подключены. Вызова не было";
      });
      return;
    }
    const modelRunId = randomUUID();
    run = this.activeUpdate(id, owner, ["synthesizing"], (state) => {
      state.model = {
        phase: "dispatching",
        run_id: modelRunId,
        usage_state: "none",
        error_code: null,
        revision: (state.model?.revision ?? 0) + 1
      };
      state.stage = "Проверка маршрута и резерва расхода";
    });
    if (!run || run.status !== "synthesizing" || outer.aborted) return;
    try {
      const excluded = this.excludedSourceIds(run);
      // Keep the historical report and source indices intact. Synthesis and citation
      // validation use the same filtered projection, including on resume and retry.
      const modelInput = {
        ...run,
        sources: run.sources.map((source) =>
          excluded.has(
            source.project_source_id ?? createHash("sha256").update(source.url).digest("hex")
          )
            ? { ...source, passages: [] }
            : source
        )
      };
      const result = await this.synthesis.run(modelInput, modelRunId, timed, (stage, usage) => {
        const state = this.activeUpdate(id, owner, ["synthesizing"], (value) => {
          value.stage = stage;
          if (usage === "reserved" && value.activity) value.activity.model_dispatches++;
          if (value.model) value.model.usage_state = usage;
        });
        if (!state || state.status !== "synthesizing") this.active.get(id)?.abort();
      });
      if (timed.aborted) return;
      this.activeUpdate(id, owner, ["synthesizing"], (state) => {
        if (state.model?.run_id !== modelRunId) return;
        if (excluded.size) state.excluded_source_ids = [...excluded].sort();
        state.answer = result.answer;
        // Attach receipts to the user-visible run at the same moment as the
        // answer. No join is required downstream; unverified citations yield
        // no receipt by construction.
        state.receipts = researchSourceReceipts(modelInput, result.answer);
        state.status = "completed";
        state.stage =
          result.usage === "uncertain"
            ? "Ответ сохранён; расход удерживается до сверки"
            : "Отчёт готов: цитаты сверены с источниками";
        state.error_code = null;
        state.model.phase = result.usage === "uncertain" ? "uncertain" : "settled";
        state.model.usage_state = result.usage;
      });
    } catch (error) {
      this.activeUpdate(id, owner, ["synthesizing"], (state) => {
        state.status = "failed";
        const code =
          error instanceof Error &&
          /^(SYNTHESIS_|NO_READABLE_|OWNER_BUDGET_|PROJECT_|RESEARCH_)/.test(error.message)
            ? error.message
            : "MODEL_UNAVAILABLE";
        state.error_code = code;
        state.stage = `Модельный ответ не сохранён (${code}). Источники доступны`;
        if (state.model) {
          state.model.phase =
            state.model.usage_state === "reserved" || state.model.usage_state === "uncertain"
              ? "uncertain"
              : "failed";
          state.model.error_code = code;
          if (state.model.phase === "uncertain") state.model.usage_state = "uncertain";
        }
      });
    }
  }
}
