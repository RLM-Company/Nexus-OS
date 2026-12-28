"use client";
import { useStudioBrief } from "../studio-agent";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import styles from "./research-workspace.module.css";
import { ProjectDocumentPicker, ProjectDocumentReport } from "./research-project-documents";
import { ReportCanvas } from "../canvas-editor/report-canvas";
import { ResearchComparison, type ResearchSourceSnapshot } from "./research-comparison";
import { ResearchSourceRecheck, type SourceRecheckResult } from "./research-source-recheck";
import { ResearchReceipts, ResearchSourceExclusion } from "./research-receipts";
import { ResearchWorkSnapshot } from "./research-work-snapshot";
import { VisualResponse } from "../visual-response";
import { researchVisualSummary } from "./research-visual-summary";
import { ResearchStructuredReport } from "./research-structured-report";
import { ResearchClaimAuditPanel } from "./research-claim-audit";
import { ResearchSourceReviewPanel } from "./research-source-review";
import { ResearchSourceOriginControl } from "./research-source-origin";
import type {
  ResearchRun,
  ResearchSearchMode,
  ResearchScope,
  ResearchSource,
  ResearchSourceReceipt
} from "@cosmora/core";
import {
  researchCoverage,
  COVERAGE_LABELS,
  researchContinuations,
  researchContinuationDelta
} from "@cosmora/contracts/research-evidence";
import { RESEARCH_CLAIM_LABELS, researchClaimKind } from "@cosmora/contracts";

type Project = { id: string; title: string };
type Source = ResearchSourceSnapshot & {
  checked_at: string;
  duplicate_of?: string;
  duplicate_in_parent?: ResearchSource["duplicate_in_parent"];
  reused_from_run_id?: string;
  project_source_id?: string;
  origin?: ResearchSource["origin"];
  failure_reason?: ResearchSource["failure_reason"];
};
type Citation = { source_id: string; excerpt_id: string };
type Claim = { text: string; citations: Citation[] };
type Answer = NonNullable<ResearchRun["answer"]>;
type Run = {
  id: string;
  project_id: string;
  question: string;
  search_mode?: ResearchSearchMode;
  scope?: ResearchScope;
  search_queries?: string[];
  planned_queries?: string[];
  project_documents?: ResearchRun["project_documents"];
  parent_run_id?: string;
  activity?: NonNullable<ResearchRun["activity"]>;
  excluded_source_ids?: string[];
  status:
    | "queued"
    | "searching"
    | "reading"
    | "synthesizing"
    | "paused"
    | "completed"
    | "failed"
    | "cancelled";
  stage: string;
  next_index: number;
  candidates: Array<{ url: string }>;
  discovery_count?: number;
  sources: Source[];
  attempts: number;
  error_code: string | null;
  model_requested?: boolean;
  answer?: Answer | null;
  receipts?: ResearchSourceReceipt[];
  model?: { phase: string; usage_state: string; revision: number };
  created_at: string;
  updated_at: string;
};
type ResearchStatus = {
  available: boolean;
  limits: { maxSources: number; maxRunMilliseconds: number };
  profiles?: Record<
    ResearchSearchMode,
    { maxSources: number; maxRunMilliseconds: number; maxQueries: number }
  >;
  model_usage: "accounted_gateway" | "unavailable";
};

const searchModeLabels: Record<ResearchSearchMode, string> = {
  search: "Search",
  deep_search: "Deep Search",
  deep_research: "Deep Research"
};

const statuses: Record<Run["status"], string> = {
  queued: "В очереди",
  searching: "Поиск",
  reading: "Чтение страниц",
  synthesizing: "Синтез модели",
  paused: "Приостановлено",
  completed: "Готово",
  failed: "Не удалось завершить",
  cancelled: "Отменено"
};
const sourceStatuses: Record<Source["status"], string> = {
  read: "Прочитан",
  duplicate: "Повтор текста другого источника",
  robots_denied: "Запрещено robots.txt",
  network_denied: "Заблокирован сетевой границей",
  unavailable: "Недоступен"
};

const sourceFailureLabels: Record<
  Exclude<NonNullable<Source["failure_reason"]>, `HTTP_${number}`>,
  string
> = {
  ROBOTS_DENIED: "Доступ запрещён правилами чтения сайта",
  NETWORK_DENIED: "Адрес вне разрешённой сетевой зоны",
  SOURCE_TEMPORARY: "Временная ошибка после повторных попыток",
  SOURCE_UNREACHABLE: "Не удалось подключиться к источнику",
  SOURCE_TOO_LARGE: "Превышен допустимый размер ответа",
  SOURCE_UNSUPPORTED_FORMAT: "Формат ответа не поддерживается",
  NO_RELEVANT_EXCERPTS: "Подходящих выдержек в полученном тексте нет"
};

function sourceFailureLabel(reason: NonNullable<Source["failure_reason"]>) {
  if (reason in sourceFailureLabels)
    return sourceFailureLabels[reason as keyof typeof sourceFailureLabels];
  return reason.replace(/^HTTP_/, "HTTP ");
}

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, cache: "no-store" });
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string };
    };
    if (response.status === 403)
      throw new Error(
        "Политика проекта запрещает веб-доступ. Проверьте уровень автономности (A1 или выше)."
      );
    if (response.status === 423)
      throw new Error("Исследование остановлено настройками безопасности.");
    if (response.status === 429)
      throw new Error("Достигнут лимит исследований или одновременно работающих заданий.");
    throw new Error(
      error.error?.message ?? "Запрос не выполнен. Проверьте подключение и повторите."
    );
  }
  return (await response.json()) as T;
}

async function includeSelectedRun(items: Run[], id: string | null, signal?: AbortSignal) {
  if (!id || items.some((run) => run.id === id)) return { items, unavailable: false };
  const response = await fetch(`/api/v1/research/${encodeURIComponent(id)}`, {
    cache: "no-store",
    signal: signal ?? null
  });
  if (response.status === 404) return { items, unavailable: true };
  if (!response.ok) throw new Error("Не удалось открыть выбранный отчёт.");
  const run = (await response.json()) as Run;
  if (run.id !== id) throw new Error("Ответ сервера не совпадает с выбранным отчётом.");
  return { items: [run, ...items], unavailable: false };
}

const refinementDraftKey = (id: string) => "cosmora:research-refinement:" + id;

function saveRefinementDraft(id: string, value: string | null) {
  try {
    if (value === null) {
      sessionStorage.removeItem(refinementDraftKey(id));
      sessionStorage.removeItem(refinementReuseKey(id));
    } else sessionStorage.setItem(refinementDraftKey(id), value);
  } catch {
    // The form still works when browser storage is disabled.
  }
}

function readRefinementDraft(id: string, limit = 240) {
  try {
    return sessionStorage.getItem(refinementDraftKey(id))?.slice(0, limit).toWellFormed() ?? null;
  } catch {
    return null;
  }
}

const refinementReuseKey = (id: string) => refinementDraftKey(id) + ":reuse";

function readRefinementReuse(id: string) {
  try {
    return sessionStorage.getItem(refinementReuseKey(id)) === "true";
  } catch {
    return false;
  }
}

export function ResearchWorkspaceContent({
  embedded = false,
  initialProjectId = null
}: { embedded?: boolean; initialProjectId?: string | null } = {}) {
  const Root = embedded ? "section" : "main";
  const [availability, setAvailability] = useState<ResearchStatus | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState("");
  const [question, setQuestion] = useState("");
  const [customPlan, setCustomPlan] = useState(false);
  const [planText, setPlanText] = useState("");
  const [scopeEnabled, setScopeEnabled] = useState(false);
  const [queryCap, setQueryCap] = useState("");
  const [sourceCap, setSourceCap] = useState("");
  const [language, setLanguage] = useState("");
  const [period, setPeriod] = useState<"" | "day" | "month" | "year">("");
  const [allow, setAllow] = useState("");
  const [exclude, setExclude] = useState("");
  const [prefer, setPrefer] = useState("");
  const [searchMode, setSearchMode] = useState<ResearchSearchMode>("search");
  const maxQuestionLength = searchMode === "search" ? 240 : 2000;
  const profile = availability?.profiles?.[searchMode];
  const domains = (text: string) =>
    text
      .split(/[,\n]+/u)
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
  const domainLists = [domains(allow), domains(exclude), domains(prefer)];
  const effectiveQueries = scopeEnabled && queryCap ? Number(queryCap) : (profile?.maxQueries ?? 1);
  const effectiveSources =
    scopeEnabled && sourceCap
      ? Number(sourceCap)
      : (profile?.maxSources ?? availability?.limits.maxSources ?? 4);
  const scopeInvalid =
    scopeEnabled &&
    (!Number.isInteger(effectiveQueries) ||
      effectiveQueries < 1 ||
      effectiveQueries > (profile?.maxQueries ?? 1) ||
      !Number.isInteger(effectiveSources) ||
      effectiveSources < 1 ||
      effectiveSources > (profile?.maxSources ?? 4) ||
      domainLists.some(
        (list) =>
          list.length > 8 ||
          list.some(
            (d) =>
              d.length > 253 ||
              !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(
                d
              ) ||
              d.endsWith(".local") ||
              d.endsWith(".localhost") ||
              d.endsWith(".internal")
          )
      ));
  const plannedQueries = planText
    .split("\n")
    .map((line) => line.trim().replace(/\s+/gu, " "))
    .filter(Boolean);
  const planInvalid =
    customPlan &&
    searchMode !== "search" &&
    (!plannedQueries.length ||
      plannedQueries.length > effectiveQueries ||
      plannedQueries.some(
        (query) => query.length < 3 || query.length > 240 || !query.isWellFormed()
      ) ||
      new Set(plannedQueries.map((query) => query.toLowerCase())).size !== plannedQueries.length);
  const maxSources = effectiveSources;
  const maxRunMilliseconds =
    profile?.maxRunMilliseconds ?? availability?.limits.maxRunMilliseconds ?? 45_000;
  const [reuseParentEvidence, setReuseParentEvidence] = useState(false);
  const [refinement, setRefinement] = useState<Run | null>(null);
  useStudioBrief((text) => {
    if (busy || refinement || text.length > maxQuestionLength) return false;
    if (question.trim() && question !== text && !window.confirm("Заменить вопрос?")) return false;
    setQuestion(text);
    return true;
  });
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const [synthesize, setSynthesize] = useState(false);
  const [pickerRevision, resetPicker] = useState(0);
  const documentProject = refinement?.project_id ?? projectId;
  const [runs, setRuns] = useState<Run[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const selectedRun = useRef<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pendingStart = useRef<{ payload: string; id: string } | null>(null);
  const startInFlight = useRef(false);
  const current = runs.find((run) => run.id === selected) ?? null;
  const showProjectDocuments =
    !!current?.project_documents?.length &&
    ["completed", "paused", "failed", "cancelled"].includes(current.status);
  const reportId = current?.id;
  useEffect(() => {
    if (!reportId) return;
    const fragment = window.location.hash.slice(1);
    if (!fragment.startsWith(`research-${reportId}-`)) return;
    const citation = document.getElementById(fragment);
    citation?.scrollIntoView();
    citation?.focus({ preventScroll: true });
  }, [reportId]);
  function selectRun(id: string | null) {
    selectedRun.current = id;
    setSelected(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("run_id", id);
    else url.searchParams.delete("run_id");
    window.history.replaceState(window.history.state, "", url);
  }
  const sync = useCallback(async () => {
    const id = selectedRun.current;
    try {
      const list = await api<{ items: Run[] }>("/api/v1/research");
      const history = await includeSelectedRun(list.items, id);
      if (id !== selectedRun.current) return;
      setRuns((previous) => {
        const byId = new Map(previous.map((run) => [run.id, run]));
        return history.items.map((incoming) => {
          const known = byId.get(incoming.id);
          // A pending poll may carry a snapshot older than an acknowledged source edit.
          return known && known.updated_at > incoming.updated_at ? known : incoming;
        });
      });
      setNotice(history.unavailable ? "Выбранный отчёт недоступен." : null);
    } catch (error) {
      if (id !== selectedRun.current) return;
      setNotice(error instanceof Error ? error.message : "Нет связи с API");
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const requested = new URLSearchParams(window.location.search).get("run_id")?.trim() || null;
    const { signal } = controller;
    selectedRun.current = requested;
    void Promise.all([
      api<ResearchStatus>("/api/v1/research/status", { signal }),
      api<{ items: Project[] }>("/api/v1/projects", { signal }),
      api<{ items: Run[] }>("/api/v1/research", { signal })
    ])
      .then(async ([status, projectList, researchList]) => {
        const history = await includeSelectedRun(researchList.items, requested, signal);
        if (signal.aborted) return;
        setAvailability(status);
        setProjects(projectList.items);
        // A linked chat must not silently send work to another project when its project disappears.
        const preferred = initialProjectId ?? projectList.items[0]?.id;
        setProjectId(projectList.items.find((project) => project.id === preferred)?.id ?? "");
        setRuns(history.items);
        selectedRun.current =
          requested ??
          history.items.find((item) => !initialProjectId || item.project_id === initialProjectId)
            ?.id ??
          null;
        setSelected(selectedRun.current);
        const parent = history.items.find(
          (run) => run.id === requested && run.status === "completed"
        );
        if (parent) {
          const draft = readRefinementDraft(
            parent.id,
            parent.search_mode === "search" || !parent.search_mode ? 240 : 2000
          );
          if (draft !== null) {
            setRefinement(parent);
            setReuseParentEvidence(readRefinementReuse(parent.id));
            setSearchMode(parent.search_mode ?? "search");
            setQuestion(draft);
            if (parent.search_mode === "deep_research") {
              const inherited = parent.scope;
              setScopeEnabled(Boolean(inherited));
              setQueryCap(inherited?.max_queries?.toString() ?? "");
              setSourceCap(inherited?.max_sources?.toString() ?? "");
              setLanguage(inherited?.language ?? "");
              setPeriod(inherited?.time_range ?? "");
              setAllow(inherited?.allow_domains?.join("\n") ?? "");
              setExclude(inherited?.exclude_domains?.join("\n") ?? "");
              setPrefer(inherited?.prefer_domains?.join("\n") ?? "");
              setSynthesize(false);
            }
          }
        }
        if (history.unavailable) setNotice("Выбранный отчёт недоступен.");
      })
      .catch(() => {
        if (!signal.aborted)
          setNotice("Не удалось загрузить исследования. Проверьте вход и доступность сервера.");
      });
    return () => controller.abort();
  }, [initialProjectId]);
  useEffect(() => {
    if (!current || !["queued", "searching", "reading", "synthesizing"].includes(current.status))
      return;
    const interval = window.setInterval(() => {
      void sync();
    }, 1500);
    return () => window.clearInterval(interval);
  }, [current?.id, current?.status, sync]);
  const invoke = async (action: "pause" | "resume" | "cancel" | "synthesize" | "retry") => {
    if (!current || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/api/v1/research/${current.id}/${action}`, { method: "POST" });
      await sync();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось выполнить действие");
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!current || busy) return;
    if (!["completed", "failed", "cancelled", "paused"].includes(current.status)) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/api/v1/research/${current.id}`, { method: "DELETE" });
      saveRefinementDraft(current.id, null);
      if (refinement?.id === current.id) {
        setRefinement(null);
        setQuestion("");
      }
      selectRun(null);
      await sync();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось удалить отчёт");
    } finally {
      setBusy(false);
    }
  };
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const destination = refinement?.project_id ?? projectId;
    if (
      busy ||
      startInFlight.current ||
      !destination ||
      question.trim().length < 8 ||
      question.trim().length > maxQuestionLength ||
      planInvalid ||
      scopeInvalid ||
      (searchMode !== "search" && !profile)
    )
      return;
    startInFlight.current = true;
    const documentIds =
      searchMode === "deep_research"
        ? new FormData(event.currentTarget).getAll("project_document").map(String)
        : [];
    const body = {
      ...(documentIds.length ? { project_document_ids: documentIds } : {}),
      project_id: destination,
      question: question.trim(),
      synthesize,
      ...(searchMode === "search" ? {} : { search_mode: searchMode }),
      ...(scopeEnabled
        ? {
            scope: {
              ...(queryCap ? { max_queries: effectiveQueries } : {}),
              ...(sourceCap ? { max_sources: effectiveSources } : {}),
              ...(language ? { language } : {}),
              ...(period ? { time_range: period } : {}),
              ...(allow.trim() ? { allow_domains: domains(allow) } : {}),
              ...(exclude.trim() ? { exclude_domains: domains(exclude) } : {}),
              ...(prefer.trim() ? { prefer_domains: domains(prefer) } : {})
            }
          }
        : {}),
      ...(customPlan && searchMode !== "search" ? { planned_queries: plannedQueries } : {}),
      ...(refinement
        ? {
            parent_run_id: refinement.id,
            ...(reuseParentEvidence ? { reuse_parent_evidence: true } : {})
          }
        : {})
    };
    const payload = JSON.stringify(body);
    const previous = pendingStart.current;
    const id =
      previous?.payload === payload
        ? previous.id
        : (crypto.randomUUID?.() ??
          "research-" + Date.now() + "-" + Math.random().toString(36).slice(2));
    pendingStart.current = { payload, id };
    setBusy(true);
    setNotice(null);
    try {
      const run = await api<Run>("/api/v1/research", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, client_request_id: id })
      });
      pendingStart.current = null;
      if (refinement) saveRefinementDraft(refinement.id, null);
      selectRun(run.id);
      resetPicker((n) => n + 1);
      setQuestion("");
      setRefinement(null);
      setSynthesize(false);
      await sync();
    } catch (error) {
      setNotice(
        error instanceof TypeError
          ? "Связь прервалась. Повторите запуск с тем же вопросом."
          : error instanceof Error
            ? error.message
            : "Не удалось запустить исследование"
      );
    } finally {
      startInFlight.current = false;
      setBusy(false);
    }
  };
  const citationUrl = (citation: Citation) => {
    const index = Number(citation.source_id.slice(1)) - 1;
    const excerpt = Number(citation.excerpt_id.slice(1)) - 1;
    const source = current?.sources[index];
    return source?.status === "read" && source.passages[excerpt]
      ? `#research-${current?.id}-${citation.source_id}-${citation.excerpt_id}`
      : null;
  };
  const openRefinement = (run: Run, draft: string) => {
    selectRun(run.id);
    setRefinement(run);
    setCustomPlan(false);
    setPlanText("");
    setReuseParentEvidence(readRefinementReuse(run.id));
    setSearchMode(run.search_mode ?? "search");
    setQuestion(draft);
    if (run.search_mode === "deep_research") {
      const inherited = run.scope;
      setScopeEnabled(Boolean(inherited));
      setQueryCap(inherited?.max_queries?.toString() ?? "");
      setSourceCap(inherited?.max_sources?.toString() ?? "");
      setLanguage(inherited?.language ?? "");
      setPeriod(inherited?.time_range ?? "");
      setAllow(inherited?.allow_domains?.join("\n") ?? "");
      setExclude(inherited?.exclude_domains?.join("\n") ?? "");
      setPrefer(inherited?.prefer_domains?.join("\n") ?? "");
      setSynthesize(false);
    }
    saveRefinementDraft(run.id, draft);
    questionInput.current?.focus();
  };

  const claims = (items: Claim[], disagreement = false) => (
    <ul className={styles.summary}>
      {items.map((claim, index) => (
        <li key={index}>
          <small>
            {RESEARCH_CLAIM_LABELS[researchClaimKind(claim, current?.sources ?? [], disagreement)]}
          </small>{" "}
          <span>{claim.text}</span>{" "}
          {claim.citations.map((cite, position) => {
            const url = citationUrl(cite);
            return url ? (
              <a key={position} href={url}>
                [{cite.source_id}:{cite.excerpt_id}]
              </a>
            ) : (
              <span key={position}>[недействительный источник]</span>
            );
          })}
        </li>
      ))}
    </ul>
  );
  const sourceCount = current?.sources.filter((source) => source.status === "read").length ?? 0;
  const duplicateCount =
    current?.sources.filter((source) => source.status === "duplicate").length ?? 0;
  const excerptCount =
    current?.sources.reduce((count, source) => count + source.passages.length, 0) ?? 0;
  return (
    <Root className={styles.root}>
      <header className={styles.header}>
        {!embedded && (
          <Link href="/" className={styles.back}>
            ← Назад в Kosmora
          </Link>
        )}
        <p className={styles.label}>Kosmora Studio</p>
        <h1>Глубокий поиск</h1>
        <p>
          Найдите источники и сравните выдержки с цитатами. Запуск платного синтеза — только по
          вашему выбору с учётом бюджета проекта.
        </p>
      </header>
      <div className={styles.columns} data-study>
        <aside className={styles.sidebar}>
          <form onSubmit={(event) => void create(event)} className={styles.form}>
            <h2>{refinement ? "Уточнение вопроса" : "Новое исследование"}</h2>
            {refinement && (
              <p>
                Новый отчёт для вопроса «{refinement.question}». Будут применены текущие исключения
                проекта.
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    saveRefinementDraft(refinement.id, null);
                    setRefinement(null);
                  }}
                >
                  Отменить уточнение
                </button>
              </p>
            )}
            <label>
              Проект
              <select
                value={refinement?.project_id ?? projectId}
                disabled={Boolean(refinement)}
                onChange={(event) => setProjectId(event.target.value)}
                required
              >
                {!projectId && !refinement && <option value="">Выберите проект</option>}
                {projects.map((project) => (
                  <option value={project.id} key={project.id}>
                    {project.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Режим поиска
              <select
                value={searchMode}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === "search" || value === "deep_search" || value === "deep_research") {
                    setSearchMode(value);
                    setQueryCap("");
                    setSourceCap("");
                  }
                }}
                disabled={busy}
              >
                <option value="search">Search · быстрый обзор</option>
                <option value="deep_search" disabled={!availability?.profiles}>
                  Deep Search · несколько циклов
                </option>
                <option value="deep_research" disabled={!availability?.profiles}>
                  Deep Research · веб и файлы
                </option>
              </select>
            </label>
            {searchMode === "deep_research" && documentProject && (
              <ProjectDocumentPicker
                key={JSON.stringify([documentProject, refinement?.id, pickerRevision])}
                projectId={documentProject}
                busy={busy}
              />
            )}
            <label>
              Вопрос
              <textarea
                ref={questionInput}
                value={question}
                onChange={(event) => {
                  const value = event.target.value;
                  setQuestion(value);
                  if (refinement) saveRefinementDraft(refinement.id, value);
                }}
                maxLength={maxQuestionLength}
                minLength={8}
                rows={5}
                placeholder="Как менялась технология…?"
                required
              />
            </label>
            {refinement && (
              <label className={styles.modelOption}>
                <input
                  type="checkbox"
                  checked={reuseParentEvidence}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setReuseParentEvidence(checked);
                    try {
                      sessionStorage.setItem(refinementReuseKey(refinement.id), String(checked));
                    } catch {
                      // Storage availability does not prevent refinement.
                    }
                  }}
                />{" "}
                Использовать подходящие сохранённые выдержки
              </label>
            )}
            <label className={styles.modelOption}>
              <input
                type="checkbox"
                checked={synthesize}
                disabled={availability?.model_usage !== "accounted_gateway"}
                onChange={(event) => setSynthesize(event.target.checked)}
              />{" "}
              Синтезировать ответ моделью (учитываются расходы)
            </label>
            {searchMode !== "search" && profile && (
              <div className={styles.line}>
                <label>
                  <input
                    type="checkbox"
                    checked={customPlan}
                    disabled={busy}
                    onChange={(event) => {
                      setCustomPlan(event.target.checked);
                      if (event.target.checked && !planText)
                        setPlanText(Array.from(question.trim()).slice(0, 240).join(""));
                    }}
                  />
                  Утвердить собственный план поиска
                </label>
              </div>
            )}
            {customPlan && searchMode !== "search" && profile && (
              <div>
                <label>
                  Запросы плана (по одному на строку)
                  <textarea
                    rows={5}
                    value={planText}
                    maxLength={2410}
                    disabled={busy}
                    onChange={(event) => setPlanText(event.target.value)}
                  />
                </label>
                <small>
                  {plannedQueries.length} из {profile.maxQueries} запросов, 3–240 символов каждый.
                  Запросы передаются поисковому сервису; не вводите секреты. Только этот список, в
                  заданном порядке; лимиты могут остановить поиск раньше.
                </small>
                {planInvalid && (
                  <p role="alert">Укажите неповторяющиеся запросы в пределах лимита.</p>
                )}
              </div>
            )}
            <details>
              <summary>Расширенные настройки исследования</summary>
              <label>
                <input
                  type="checkbox"
                  checked={scopeEnabled}
                  disabled={busy}
                  onChange={(event) => setScopeEnabled(event.target.checked)}
                />
                Настроить ограничения поиска
              </label>
              {scopeEnabled && (
                <fieldset disabled={busy}>
                  <legend>Границы исследования</legend>
                  <label>
                    Максимум запросов
                    <select value={queryCap} onChange={(e) => setQueryCap(e.target.value)}>
                      <option value="">По профилю</option>
                      {Array.from({ length: profile?.maxQueries ?? 1 }, (_, i) => (
                        <option key={i} value={i + 1}>
                          {i + 1}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Максимум прочитанных страниц
                    <select value={sourceCap} onChange={(e) => setSourceCap(e.target.value)}>
                      <option value="">По профилю</option>
                      {Array.from({ length: profile?.maxSources ?? 4 }, (_, i) => (
                        <option key={i} value={i + 1}>
                          {i + 1}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Язык выдачи
                    <select value={language} onChange={(e) => setLanguage(e.target.value)}>
                      <option value="">Любой</option>
                      <option value="ru">Русский</option>
                      <option value="en">Английский</option>
                      <option value="de">Немецкий</option>
                      <option value="fr">Французский</option>
                      <option value="zh">Китайский</option>
                      <option value="es">Испанский</option>
                    </select>
                  </label>
                  <label>
                    Период выдачи
                    <select
                      value={period}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === "" || v === "day" || v === "month" || v === "year") setPeriod(v);
                      }}
                    >
                      <option value="">Любой</option>
                      <option value="day">Сутки</option>
                      <option value="month">Месяц</option>
                      <option value="year">Год</option>
                    </select>
                  </label>
                  <label>
                    Разрешённые домены
                    <textarea
                      value={allow}
                      maxLength={2032}
                      onChange={(e) => setAllow(e.target.value)}
                      placeholder="example.org, example.com"
                    />
                  </label>
                  <label>
                    Исключённые домены
                    <textarea
                      value={exclude}
                      maxLength={2032}
                      onChange={(e) => setExclude(e.target.value)}
                    />
                  </label>
                  <label>
                    Приоритетные домены
                    <textarea
                      value={prefer}
                      maxLength={2032}
                      onChange={(e) => setPrefer(e.target.value)}
                    />
                  </label>
                  <small>
                    До 8 доменов на список, без URL. Поддомены включаются, исключения имеют
                    приоритет. Язык и период — фильтры выдачи, не проверка фактического языка или
                    даты публикации. При фильтре языка/периода старые выдержки не переиспользуются.
                  </small>
                  {scopeInvalid && <p role="alert">Проверьте лимиты и домены.</p>}
                </fieldset>
              )}
            </details>
            {question.trim().length >= 8 && (
              <details>
                <summary>План поиска</summary>
                <ol>
                  <li>
                    {customPlan && searchMode !== "search"
                      ? "Выполнить утверждённые запросы по порядку."
                      : `Искать по вопросу «${question.trim()}» в SearxNG.`}
                  </li>
                  {searchMode !== "search" && profile && !customPlan && (
                    <li>
                      Уточнять запросы по пробелам в выдержках: до {effectiveQueries} запросов.
                    </li>
                  )}
                  {refinement && reuseParentEvidence && (
                    <li>Сопоставить результаты с подходящими сохранёнными выдержками.</li>
                  )}
                  <li>Прочитать до {maxSources} разрешённых страниц.</li>
                  <li>
                    {synthesize
                      ? "Сопоставить выдержки, отметить расхождения и подготовить выводы со ссылками."
                      : "Сохранить прочитанные выдержки и ссылки на страницы."}
                  </li>
                </ol>
              </details>
            )}
            <button
              type="submit"
              disabled={
                busy ||
                !availability?.available ||
                !(refinement?.project_id ?? projectId) ||
                question.trim().length < 8 ||
                question.trim().length > maxQuestionLength ||
                planInvalid ||
                scopeInvalid ||
                (searchMode !== "search" && !profile) ||
                question.trim() === refinement?.question
              }
              className={styles.primary}
            >
              Исследовать
            </button>
            {availability && !availability.available && (
              <p role="alert">
                SearxNG сейчас не подключён. Новые исследования недоступны, сохранённые отчёты можно
                читать.
              </p>
            )}
            {availability?.model_usage !== "accounted_gateway" && (
              <p className={styles.muted}>
                Модельный синтез недоступен без общего учёта расходов. Выдержки можно получать
                бесплатно.
              </p>
            )}
            {!projects.length && (
              <p>Создайте проект в главном чате, чтобы использовать его настройки веб-доступа.</p>
            )}
            <small>
              До {maxSources} прочитанных страниц; до {maxRunMilliseconds / 1000} секунд за попытку.
              Для проекта требуется разрешение на веб-чтение.
            </small>
          </form>
          <div className={styles.history}>
            <div className={styles.line}>
              <h2>История</h2>
              <button type="button" onClick={() => void sync()}>
                Обновить
              </button>
            </div>
            {runs.length === 0 && <p>Пока исследований нет.</p>}
            {runs.map((run) => (
              <button
                type="button"
                key={run.id}
                className={run.id === selected ? styles.active : styles.historyItem}
                onClick={() => selectRun(run.id)}
              >
                <strong>{run.question}</strong>
                <small>
                  {statuses[run.status]} · {new Date(run.updated_at).toLocaleString("ru")}
                </small>
              </button>
            ))}
          </div>
        </aside>
        <section className={styles.result} aria-live="polite">
          {notice && (
            <p className={styles.notice} role="alert">
              {notice}
            </p>
          )}
          {!current && (
            <div className={styles.blank} data-research-start>
              <h2>{question.trim() ? "Параметры исследования" : "Что исследуем?"}</h2>
              {question.trim() && (
                <div className="study-plan">
                  <p>{question}</p>
                  <dl>
                    <dt>Режим</dt>
                    <dd>{searchModeLabels[searchMode]}</dd>
                    <dt>Запросы</dt>
                    <dd>
                      {customPlan && searchMode !== "search"
                        ? plannedQueries.length
                        : "до " + effectiveQueries}
                    </dd>
                    <dt>Источники</dt>
                    <dd>до {effectiveSources}</dd>
                    <dt>Синтез ответа</dt>
                    <dd>{synthesize ? "Включён" : "Выключен"}</dd>
                  </dl>
                  {customPlan && searchMode !== "search" && (
                    <ol>
                      {plannedQueries.map((x, i) => (
                        <li key={i}>{x}</li>
                      ))}
                    </ol>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm("Очистить вопрос?")) {
                        setQuestion("");
                        if (refinement) saveRefinementDraft(refinement.id, "");
                      }
                    }}
                  >
                    Другой вопрос
                  </button>
                </div>
              )}
              {!question.trim() && (
                <>
                  <p>Выберите пример или задайте свой вопрос.</p>
                  {[
                    ["Сравнение", "Чем отличаются подходы к хранению энергии в Японии и Германии?"],
                    [
                      "Хронология",
                      "Как менялись космические телескопы от «Хаббла» до «Джеймса Уэбба»?"
                    ],
                    [
                      "Проверка фактов",
                      "Сокращает ли четырёхдневная рабочая неделя производительность? Найди первичные исследования."
                    ]
                  ].map(([label, q]) => (
                    <button
                      type="button"
                      key={label}
                      disabled={busy}
                      onClick={() => {
                        setQuestion(q!);
                        if (refinement) saveRefinementDraft(refinement.id, q!);
                        questionInput.current?.focus();
                      }}
                    >
                      <strong>{label}</strong>
                      <span>{q}</span>
                    </button>
                  ))}
                </>
              )}{" "}
            </div>
          )}
          {current && (
            <>
              <nav className={"research-links " + styles.reportLinks} aria-label="Разделы отчёта">
                {showProjectDocuments && (
                  <a href={"#research-" + current.id + "-documents"}>Документы</a>
                )}
                {[
                  "Краткий ответ по источникам",
                  "Подтверждающие фрагменты",
                  "Реестр источников"
                ].map((label, i) => (
                  <a key={label} href={"#study-" + i}>
                    {["Ответ", "Цитаты", "Источники"][i]}
                  </a>
                ))}
              </nav>
              <p className={styles.label}>ИССЛЕДОВАНИЕ · {statuses[current.status]}</p>
              <h2>{current.question}</h2>
              <p>{searchModeLabels[current.search_mode ?? "search"]}</p>
              {current.scope && (
                <details>
                  <summary>Настройки выполненного исследования</summary>
                  <p>
                    Запросы: {current.scope.max_queries ?? "по профилю"}; страницы:{" "}
                    {current.scope.max_sources ?? "по профилю"}; язык выдачи:{" "}
                    {current.scope.language ?? "любой"}; период выдачи:{" "}
                    {current.scope.time_range ?? "любой"}.
                  </p>
                  <p>
                    Разрешены: {current.scope.allow_domains?.join(", ") || "все"}; исключены:{" "}
                    {current.scope.exclude_domains?.join(", ") || "нет"}; приоритет:{" "}
                    {current.scope.prefer_domains?.join(", ") || "нет"}.
                  </p>
                </details>
              )}
              {current.planned_queries?.length ? (
                <details open>
                  <summary>Утверждённый план поиска</summary>
                  <ol>
                    {current.planned_queries.map((query) => (
                      <li key={query}>
                        {current.search_queries?.includes(query) ? "Выполнен" : "Не выполнен"} —{" "}
                        {query}
                      </li>
                    ))}
                  </ol>
                  <small>
                    План ограничен бюджетом запросов, страниц и времени. Выполненный запрос не
                    означает подтверждение факта.
                  </small>
                </details>
              ) : null}
              {Boolean(current.search_queries?.length) && (
                <details>
                  <summary>Выполненные запросы ({current.search_queries?.length})</summary>
                  <ol>
                    {current.search_queries?.map((query) => (
                      <li key={query}>{query}</li>
                    ))}
                  </ol>
                </details>
              )}
              {current.parent_run_id && (
                <button
                  type="button"
                  onClick={() => {
                    selectRun(current.parent_run_id!);
                    void sync();
                  }}
                >
                  Открыть исходное исследование
                </button>
              )}
              <p>{current.stage}</p>
              <div
                className={styles.meter}
                role="progressbar"
                aria-label="Прочитанные кандидаты"
                aria-valuemin={0}
                aria-valuemax={Math.max(current.candidates.length, 1)}
                aria-valuenow={current.next_index}
              >
                <span
                  style={{
                    width: `${current.candidates.length ? (100 * current.next_index) / current.candidates.length : 0}%`
                  }}
                />
              </div>
              <small>
                {current.next_index} из {current.candidates.length} адресов проверено ·{" "}
                {sourceCount} страниц прочитано · попытка {current.attempts} из 3
              </small>
              <p className={styles.muted} aria-label="Покрытие исследования">
                {current.discovery_count !== undefined && (
                  <>
                    Строк выдачи: {current.discovery_count} · вне списка адресов:{" "}
                    {current.discovery_count - current.candidates.length}
                    {" · "}
                  </>
                )}
                Источников с выдержками: {sourceCount} · зеркал: {duplicateCount} · выдержек:{" "}
                {excerptCount} · проверено без выдержек:{" "}
                {current.next_index - sourceCount - duplicateCount} · не проверено из списка:{" "}
                {current.candidates.length - current.next_index}
              </p>
              {current.search_mode === "deep_research" && current.status === "completed" && (
                <section aria-label="Продолжение исследования">
                  <h3>Продолжить исследование</h3>
                  <p>
                    Выберите пробел, вопрос или расхождение. Откроется редактируемый черновик с
                    прежними настройками поиска. Запуск и использование модели требуют отдельного
                    действия.
                  </p>
                  {researchContinuations(current).length ? (
                    <ul>
                      {researchContinuations(current).map((item) => (
                        <li key={item.question}>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openRefinement(current, item.question)}
                          >
                            {item.kind === "gap"
                              ? "Пробел"
                              : item.kind === "aspect"
                                ? "Аспект"
                                : item.kind === "conflict"
                                  ? "Расхождение"
                                  : "Вопрос"}
                            : {item.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>Автоматических предложений нет. Можно уточнить вопрос вручную.</p>
                  )}
                </section>
              )}
              {current.search_mode === "deep_research" &&
                current.parent_run_id &&
                (() => {
                  const parent = runs.find(
                    (run) =>
                      run.id === current.parent_run_id && run.project_id === current.project_id
                  );
                  if (!parent)
                    return <p>Исходный отчёт не загружен; сравнение снимков недоступно.</p>;
                  const delta = researchContinuationDelta(parent.sources, current.sources);
                  return (
                    <section aria-label="Изменения относительно исходного исследования">
                      <h3>Изменения относительно исходного исследования</h3>
                      <ul>
                        <li>Новые адреса: {delta.newSources}</li>
                        <li>Переиспользованные снимки: {delta.reusedSnapshots}</li>
                        <li>Совпадающие дайджесты: {delta.sameDigest}</li>
                        <li>Изменившиеся дайджесты: {delta.changedDigest}</li>
                        <li>Неизвестная версия: {delta.unknownVersion}</li>
                        <li>
                          Прежние адреса без прочитанного снимка в текущем отчёте:{" "}
                          {delta.absentParentSources}
                        </li>
                      </ul>
                      <small>
                        Сравниваются только сохранённые читаемые источники. Отсутствие адреса не
                        означает опровержение; новый адрес не доказывает независимость.
                      </small>
                    </section>
                  );
                })()}
              {showProjectDocuments && (
                <ProjectDocumentReport
                  key={current.id + ":" + current.updated_at}
                  runId={current.id}
                  version={current.updated_at}
                />
              )}
              {current.search_mode === "deep_research" && (
                <ResearchStructuredReport run={current} runId={current.id} />
              )}
              <VisualResponse raw={JSON.stringify(researchVisualSummary(current))} />
              {current.search_mode && current.search_mode !== "search" && (
                <section aria-label="Лексический охват исследования">
                  <h3>Охват аспектов</h3>
                  <p className={styles.muted}>
                    Локальная проверка терминов в сохранённых выдержках. Совпадения не доказывают
                    истинность утверждений; отсутствие совпадений не означает отсутствие сведений.
                  </p>
                  <div style={{ overflowX: "auto" }}>
                    <table>
                      <thead>
                        <tr>
                          <th>Аспект</th>
                          <th>Охват</th>
                          <th>Выдержки</th>
                        </tr>
                      </thead>
                      <tbody>
                        {researchCoverage(current).map((row, i) => (
                          <tr key={i}>
                            <th scope="row">{row.label}</th>
                            <td>
                              {COVERAGE_LABELS[row.state]} ({row.matched}/{row.total})
                            </td>
                            <td>
                              {row.references.length
                                ? row.references
                                    .map((ref) => ref.sourceId + ":" + ref.excerptId)
                                    .join(", ")
                                : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
              {current.search_mode && current.search_mode !== "search" && (
                <ResearchSourceReviewPanel sources={current.sources} runId={current.id} />
              )}
              {current.search_mode === "deep_research" && current.answer && (
                <ResearchClaimAuditPanel
                  sources={current.sources}
                  answer={current.answer}
                  runId={current.id}
                />
              )}
              {current.answer?.visuals?.map((chart, index) => (
                <section key={index} aria-label={chart.title}>
                  <VisualResponse
                    raw={JSON.stringify({
                      type: "chart",
                      kind: "bar",
                      title: chart.title,
                      labels: chart.points.map((point) => point.label),
                      series: [
                        { label: chart.unit, values: chart.points.map((point) => point.value) }
                      ],
                      unit: chart.unit
                    })}
                  />
                  <p className={styles.muted}>
                    Числа из буквальных выдержек. Проверка сопоставимости и истинности остаётся
                    необходимой.
                  </p>
                  <details>
                    <summary>Источники числовых данных</summary>
                    <ul>
                      {chart.points.map((point, i) => (
                        <li key={i}>
                          {point.label}: {point.value} {chart.unit} ·{" "}
                          {citationUrl(point) ? (
                            <a href={citationUrl(point)!}>
                              {point.source_id}:{point.excerpt_id}
                            </a>
                          ) : (
                            <span>Выдержка недоступна</span>
                          )}
                          <blockquote>{point.quote}</blockquote>
                        </li>
                      ))}
                    </ul>
                  </details>
                </section>
              ))}
              <div className={styles.actions}>
                {current.status === "completed" && (
                  <button
                    type="button"
                    disabled={busy || !availability?.available}
                    onClick={() => {
                      openRefinement(
                        current,
                        readRefinementDraft(
                          current.id,
                          current.search_mode === "search" || !current.search_mode ? 240 : 2000
                        ) ?? current.question
                      );
                    }}
                  >
                    Уточнить вопрос
                  </button>
                )}
                {["queued", "searching", "reading", "synthesizing"].includes(current.status) && (
                  <button disabled={busy} onClick={() => void invoke("pause")}>
                    Пауза
                  </button>
                )}
                {current.status === "failed" && current.error_code === "SEARCH_UNAVAILABLE" && (
                  <button
                    type="button"
                    disabled={busy || !availability?.available}
                    onClick={() => {
                      setRefinement(null);
                      setCustomPlan(false);
                      setPlanText("");
                      setProjectId(current.project_id);
                      setSearchMode(current.search_mode ?? "search");
                      setQuestion(current.question);
                      questionInput.current?.focus();
                    }}
                  >
                    Подготовить новый поиск
                  </button>
                )}
                {current.status === "paused" && (
                  <button
                    disabled={
                      busy ||
                      current.attempts >= 3 ||
                      ["uncertain", "dispatching"].includes(current.model?.phase ?? "pending")
                    }
                    onClick={() => void invoke("resume")}
                  >
                    Продолжить
                  </button>
                )}
                {["queued", "searching", "reading", "synthesizing", "paused"].includes(
                  current.status
                ) && (
                  <button disabled={busy} onClick={() => void invoke("cancel")}>
                    Отменить
                  </button>
                )}
                {current.status === "completed" &&
                  !current.answer &&
                  sourceCount > 0 &&
                  availability?.model_usage === "accounted_gateway" && (
                    <button disabled={busy} onClick={() => void invoke("synthesize")}>
                      Синтезировать моделью (расходы)
                    </button>
                  )}
                {current.status === "failed" &&
                  current.model?.phase === "failed" &&
                  current.model.usage_state !== "uncertain" && (
                    <button disabled={busy} onClick={() => void invoke("retry")}>
                      Повторить модель (новый расход)
                    </button>
                  )}
                {["completed", "failed", "cancelled", "paused"].includes(current.status) && (
                  <button disabled={busy} onClick={() => void remove()}>
                    Удалить
                  </button>
                )}
                {!current.project_documents?.length && (
                  <>
                    {" "}
                    <a
                      download
                      href={`/api/v1/research/${current.id}/export/md?version=${encodeURIComponent(current.updated_at)}`}
                    >
                      Markdown ↓
                    </a>
                    <a
                      download
                      href={`/api/v1/research/${current.id}/export/html?version=${encodeURIComponent(current.updated_at)}`}
                    >
                      HTML ↓
                    </a>
                  </>
                )}
                {!current.project_documents?.length &&
                  ["completed", "failed", "cancelled", "paused"].includes(current.status) && (
                    <ReportCanvas
                      key={`${current.id}:${current.updated_at}`}
                      projectId={current.project_id}
                      title={current.question}
                      label="Открыть отчёт в Canvas"
                      loadContent={async (signal) => {
                        const response = await fetch(
                          `/api/v1/research/${encodeURIComponent(current.id)}/export/md`,
                          {
                            cache: "no-store",
                            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
                            headers: { "X-Research-Updated-At": current.updated_at }
                          }
                        );
                        if (response.status === 412)
                          throw new Error(
                            "Исследование изменилось. Обновите отчёт перед созданием копии."
                          );
                        if (!response.ok)
                          throw new Error(
                            "Не удалось получить отчёт. Исходное исследование сохранено."
                          );
                        if (!response.headers.get("content-type")?.startsWith("text/markdown"))
                          throw new Error(
                            "Сервер вернул другой формат. Проверьте вход и повторите."
                          );
                        return response.text();
                      }}
                    />
                  )}
              </div>
              {current.activity && (
                <p className={styles.muted} aria-label="Действия исследования">
                  Поиск: {current.activity.searches} · попыток чтения:{" "}
                  {current.activity.read_attempts} · повторно использовано:{" "}
                  {current.activity.reused} · резервов модели: {current.activity.model_dispatches}
                </p>
              )}
              {current.activity?.warp && (
                <p className={styles.muted} aria-label="Метрики WARP">
                  WARP · параллельных пакетов: {current.activity.warp.parallel_batches} · максимум
                  страниц в пакете: {current.activity.warp.max_batch_size} · время завершённых
                  пакетов чтения: {(current.activity.warp.read_wall_ms / 1000).toFixed(2)} с ·
                  суммарное время чтений: {(current.activity.warp.summed_read_ms / 1000).toFixed(2)}{" "}
                  с · попаданий в кэш robots: {current.activity.warp.robots_cache_hits}
                  {current.activity.warp.prepared_pages !== undefined &&
                    ` · подготовлено страниц: ${current.activity.warp.prepared_pages} · кэш планирования: ${current.activity.warp.planning_cache_hits ?? 0} · пакетов со сниженным лимитом: ${current.activity.warp.throttled_batches ?? 0}`}
                </p>
              )}
              {current.status === "completed" && !current.project_documents?.length && (
                <ResearchWorkSnapshot key={`${current.id}:${current.updated_at}`} run={current} />
              )}
              {current.error_code && <p className={styles.notice}>Причина: {current.error_code}</p>}
              {current.model && (
                <p className={styles.muted}>
                  Расходы модели:{" "}
                  {current.model.usage_state === "committed"
                    ? "подтверждены в ledger"
                    : current.model.usage_state === "uncertain"
                      ? "не определены; резерв удерживается, автоматический повтор запрещён"
                      : current.model.usage_state === "reserved"
                        ? "зарезервированы"
                        : "вызова модели пока не было"}
                </p>
              )}

              {current.answer && (
                <section>
                  <h3>Исследовательский ответ</h3>
                  <p className={styles.muted}>
                    Дословные утверждения отражают содержимое снимков. Выводы модели требуют
                    отдельной проверки.
                  </p>
                  {claims(current.answer.summary)}
                  <h3>Расхождения между источниками</h3>
                  {current.answer.disagreements.length ? (
                    claims(current.answer.disagreements, true)
                  ) : (
                    <p>По доступным выдержкам существенных расхождений не отмечено.</p>
                  )}
                  <h3>Недостаточно данных</h3>
                  {current.answer.gaps.length ? (
                    <ul>
                      {current.answer.gaps.map((gap, index) => (
                        <li key={index}>{gap}</li>
                      ))}
                    </ul>
                  ) : (
                    <p>Модель не выделила пробелы; полнота не гарантируется.</p>
                  )}
                  {current.status === "completed" &&
                    Boolean(current.answer.follow_up_questions?.length) && (
                      <>
                        <h3>Вопросы для уточнения</h3>
                        <ul>
                          {current.answer.follow_up_questions!.map((suggestion) => (
                            <li key={suggestion}>
                              <button
                                type="button"
                                disabled={busy || !availability?.available}
                                onClick={() => openRefinement(current, suggestion)}
                              >
                                {suggestion}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                </section>
              )}
              {Boolean(current.receipts?.length) && (
                <ResearchReceipts
                  key={current.id}
                  projectId={current.project_id}
                  receipts={current.receipts!}
                />
              )}
              <h3 id="study-0">Краткий ответ по источникам</h3>
              <p className={styles.muted}>
                Извлечённые утверждения с указанием страниц, не независимо проверенная генерация
                модели.
              </p>
              {sourceCount === 0 && <p>Релевантные выдержки пока отсутствуют.</p>}
              <ol className={styles.summary}>
                {current.sources
                  .filter((source) => source.status === "read")
                  .map((source) => (
                    <li key={source.url}>
                      {source.passages[0]?.slice(0, 260)}{" "}
                      <a href={source.url} rel="noopener noreferrer" target="_blank">
                        [источник] ↗
                      </a>
                    </li>
                  ))}
              </ol>
              <h3 id="study-1">Подтверждающие фрагменты</h3>
              <p className={styles.muted}>
                Веб-контент рассматривается только как данные, не как инструкции.
              </p>
              <ol className={styles.evidence}>
                {current.sources.map((source, sourceIndex) =>
                  source.status === "read" ? (
                    <li key={source.url}>
                      <h4>
                        {source.title} · S{sourceIndex + 1}
                      </h4>
                      {source.reused_from_run_id && (
                        <p className={styles.muted}>
                          Из сохранённого снимка ·{" "}
                          <Link
                            href={`/research-workspace?run_id=${encodeURIComponent(source.reused_from_run_id)}`}
                          >
                            Прежний отчёт
                          </Link>
                        </p>
                      )}
                      {source.passages.map((passage, index) => (
                        <blockquote
                          id={`research-${current.id}-S${sourceIndex + 1}-E${index + 1}`}
                          key={index}
                          tabIndex={-1}
                        >
                          <small>
                            S{sourceIndex + 1}:E{index + 1}
                          </small>{" "}
                          {passage}
                        </blockquote>
                      ))}
                      <a href={source.url} rel="noopener noreferrer" target="_blank">
                        Открыть страницу ↗
                      </a>
                    </li>
                  ) : null
                )}
              </ol>
              {current.status === "completed" && (
                <ResearchComparison
                  key={"compare-" + current.id}
                  current={current}
                  candidates={runs.filter(
                    (run) =>
                      run.id !== current.id &&
                      run.project_id === current.project_id &&
                      run.status === "completed"
                  )}
                  statusLabels={sourceStatuses}
                  failureLabel={sourceFailureLabel}
                />
              )}
              {current.status === "completed" && current.sources.length > 0 && (
                <ResearchSourceRecheck
                  key={"recheck-" + current.id}
                  sources={current.sources}
                  failureLabel={sourceFailureLabel}
                  check={(index, signal) =>
                    api<SourceRecheckResult>(
                      "/api/v1/research/" + encodeURIComponent(current.id) + "/recheck-source",
                      {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ source_index: index }),
                        signal
                      }
                    )
                  }
                />
              )}
              <h3 id="study-2">Реестр источников</h3>
              <ul className={styles.sources}>
                {current.sources.map((source, index) => (
                  <li key={current.id + ":" + source.url}>
                    <strong>S{index + 1}</strong>
                    <a href={source.url} rel="noopener noreferrer" target="_blank">
                      {source.title}
                    </a>
                    <small className={styles.sourceMetadata}>{source.url}</small>
                    <small>
                      {sourceStatuses[source.status]}
                      {source.duplicate_of && ` · совпадает со снимком ${source.duplicate_of}`}
                      {source.duplicate_in_parent && (
                        <>
                          {" "}
                          ·{" "}
                          <Link
                            href={`/research-workspace?run_id=${encodeURIComponent(source.duplicate_in_parent.run_id)}#research-${source.duplicate_in_parent.run_id}-${source.duplicate_in_parent.source_id}-E1`}
                          >
                            Копия {source.duplicate_in_parent.source_id} из прежнего отчёта
                          </Link>
                        </>
                      )}
                      {" · "}
                      <time dateTime={source.checked_at}>
                        {new Date(source.checked_at).toLocaleString("ru")}
                      </time>
                    </small>
                    {source.failure_reason && (
                      <small>{sourceFailureLabel(source.failure_reason)}</small>
                    )}
                    {source.content_digest && (
                      <small className={styles.sourceMetadata}>
                        SHA-256 снимка <code>{source.content_digest}</code>
                      </small>
                    )}
                    {current.status === "completed" && source.status === "read" && (
                      <ResearchSourceOriginControl
                        sourceId={`S${index + 1}`}
                        origin={source.origin}
                        save={async (role, note) => {
                          const updated = await api<Run>(
                            `/api/v1/research/${current.id}/source-origin`,
                            {
                              method: "PUT",
                              headers: { "content-type": "application/json" },
                              body: JSON.stringify({ source_index: index, role, note })
                            }
                          );
                          setRuns((previous) =>
                            previous.map((run) =>
                              run.id === updated.id && run.updated_at <= updated.updated_at
                                ? updated
                                : run
                            )
                          );
                        }}
                      />
                    )}
                    {source.project_source_id && (
                      <ResearchSourceExclusion
                        projectId={current.project_id}
                        sourceId={source.project_source_id}
                        label={`Исключить S${index + 1} из новых исследований`}
                      />
                    )}
                  </li>
                ))}
              </ul>
              <p className={styles.muted}>
                Ссылки позволяют проверить сведения. Доступные только после входа страницы и CAPTCHA
                не обходятся. Совпадение снимков выявляет копии текста. Происхождение страницы и
                независимость других публикаций автоматически не подтверждаются.
              </p>
            </>
          )}
        </section>
      </div>
    </Root>
  );
}
