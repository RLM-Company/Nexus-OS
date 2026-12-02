"use client";
import { PersonalSkillSettings } from "./chat-skill-settings";
import { AcceptedSkillView } from "./accepted-skill-view";
import { CodeFiles } from "./ui/code-files";

import Link from "next/link";
import { ResearchWorkEvidence } from "./research-workspace/research-work-snapshot";
import { WorkResultSources } from "./work-result-sources";
import { WorkServiceActions } from "./service-write-journal";
import { SupplierWorkResult } from "./supplier-work-result";
import { WorkManagerDag } from "./work-manager-dag";
import { WorkClarificationForm } from "./clarification-card";
import { WorkManagerProgress } from "./work-manager-progress";
import { WorkManagerMemory } from "./work-manager-memory";
import { DesktopComputerButton } from "./desktop-computer-button";
import { useEffect, useRef, useState } from "react";
import {
  MANAGER_WORK_CONTROL_EVENTS,
  type CreateManagerWork,
  type DriveWorkSource,
  type DriveWorkSourceRef,
  type ManagerWork,
  type WorkDag
} from "@cosmora/contracts";
import { startVisibleReadPolling } from "./visible-read-poller";
import { executionGateLabels, useExecutionGate } from "./use-execution-gate";
import { aiWorkChainGoal, aiWorkChainSource, requestsAiWorkChain } from "./ai-work-chain";

function WorkPlanEdit({
  current,
  version,
  busy,
  save
}: {
  current: string;
  version: number;
  busy: boolean;
  save: (instructions: string, version: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{ text: string; version: number } | null>(null);
  return (
    <details>
      <summary>Уточнить план</summary>
      <label className="manager-work-field">
        Условия выполнения
        <textarea
          aria-label="Условия выполнения"
          value={draft?.text ?? current}
          maxLength={6000}
          disabled={busy}
          onChange={(event) =>
            setDraft({ text: event.target.value, version: draft?.version ?? version })
          }
        />
      </label>
      <button
        type="button"
        className="manager-work-action"
        disabled={busy || !draft?.text.trim() || draft.text.trim() === current}
        onClick={() => {
          if (draft)
            void save(draft.text.trim(), draft.version).then((ok) => {
              if (ok) setDraft(null);
            });
        }}
      >
        Сохранить план
      </button>
      {draft && draft.version !== version && (
        <p role="status">
          План изменён в другом окне.{" "}
          <button type="button" onClick={() => setDraft(null)}>
            Открыть сохранённый план
          </button>
        </p>
      )}
    </details>
  );
}

function WorkRevisionForm({
  work,
  busy,
  revise
}: {
  work: Work;
  busy: boolean;
  revise: (feedback: string, version: number) => Promise<boolean>;
}) {
  const [feedback, setFeedback] = useState("");
  const [version, setVersion] = useState(work.version);
  return (
    <details>
      <summary>Доработать результат</summary>
      <label className="manager-work-field">
        Замечания к результату
        <textarea
          aria-label="Замечания к результату"
          value={feedback}
          disabled={busy}
          maxLength={2000}
          onChange={(event) => {
            if (!feedback) setVersion(work.version);
            setFeedback(event.target.value);
          }}
        />
      </label>
      <button
        type="button"
        className="manager-work-action"
        disabled={busy || !feedback.trim()}
        onClick={() => void revise(feedback.trim(), version)}
      >
        Создать доработку
      </button>
      {feedback && version !== work.version && (
        <p role="status">
          Версия результата изменилась.{" "}
          <button type="button" onClick={() => setVersion(work.version)}>
            Использовать текущую версию
          </button>
        </p>
      )}
    </details>
  );
}

type Work = {
  id: string;
  request?: Pick<CreateManagerWork, "goal" | "output_contract">;
  chat_source?: ManagerWork["chat_source"];
  revision_source?: ManagerWork["revision_source"];
  supplier_handoff?: ManagerWork["supplier_handoff"];
  supplier_clarification?: ManagerWork["supplier_clarification"];
  materials?: ManagerWork["materials"];
  result_sources?: ManagerWork["result_sources"];
  version: number;
  status: string;
  stage: string;
  pause_requested: boolean;
  model_requests: number;
  error_code: string | null;
  confirmation_id: string | null;
  plan: { summary: string; instructions: string; complexity: string; needs_critic: boolean } | null;
  draft: { files: { name: string; content: string }[] } | null;
  review: { verdict: string; reason: string } | null;
  result_accepted_at?: string | null;
  events: { sequence: number; message: string; at: string }[];
};
const businessLabels = {
  supplier_comparison: "Сравнить поставщиков",
  pdf_field_register: "Извлечь поля из PDF",
  version_change_report: "Сравнить версии данных"
} as const;

type BusinessKind = keyof typeof businessLabels;

function businessKind(request?: Work["request"]): BusinessKind | "" {
  const kind = request?.output_contract?.kind;
  return kind === "supplier_comparison" ||
    kind === "pdf_field_register" ||
    kind === "version_change_report"
    ? kind
    : "";
}

function requestInput(request: CreateManagerWork): string {
  const output = request.output_contract;
  return output && "input" in output ? output.input : request.goal;
}

const supplierExample = {
  requirements: [{ itemId: "item-1", label: "Крепёж", quantity: 10, unit: "шт" }],
  offers: [
    {
      supplier: "Поставщик А",
      currency: "RUB",
      deliveryDays: 3,
      additionalCosts: [],
      lines: [{ itemId: "item-1", quantity: 10, unit: "шт", unitPrice: 25 }]
    },
    {
      supplier: "Поставщик Б",
      currency: "RUB",
      deliveryDays: 5,
      lines: [{ itemId: "item-1", quantity: 8, unit: "шт", unitPrice: 22 }]
    }
  ]
};

const isActive = (item: Work) => !["completed", "failed", "cancelled"].includes(item.status);
const labels: Record<string, string> = {
  queued: "В очереди",
  running: "Выполняется",
  paused: "На паузе",
  awaiting_approval: "Нужно подтверждение плана",
  blocked: "Нужно разрешение",
  completed: "Готово",
  failed: "Остановлено с ошибкой",
  cancelled: "Отменено"
};
function workStatusLabel(work: Work): string {
  return work.status === "blocked" && work.error_code === "SUPPLIER_ANSWER_REQUIRED"
    ? "Нужно уточнение"
    : (labels[work.status] ?? "Состояние неизвестно");
}
const errors: Record<string, string> = {
  WORK_RESULT_NOT_REVISABLE: "Доработка доступна для сохранённого результата задачи из чата.",
  WORK_REVISION_GOAL_LIMIT: "Цель и замечания превышают допустимый объём. Сократите замечания.",
  WORK_CHAT_MATERIAL_CONFLICT:
    "Имена исходных файлов и результата совпадают. Проверьте вложения задачи.",
  WORK_CHAT_MATERIAL_LIMIT: "Предыдущий результат и входные файлы превышают допустимый объём.",
  WORK_PLAN_NOT_EDITABLE: "Изменить можно только план, ожидающий подтверждения.",
  DRIVE_AUTH_REQUIRED: "Доступ к Google Drive отозван или не подключён.",
  DRIVE_CONNECTION_CHANGED: "Подключение Google Drive сменилось. Выберите новый снимок.",
  WORK_DRIVE_SOURCE_CHANGED: "Снимок Drive изменился. Выберите и проверьте версию снова.",
  INVALID_SUPPLIER_ANSWER: "Добавьте недостающие данные в JSON. Исходные позиции сохраняются.",
  INVALID_BUSINESS_INPUT: "Проверьте исходные данные выбранного отчёта и запустите задачу снова.",
  BUSINESS_REPORT_TOO_LARGE:
    "Отчёт слишком большой. Сократите число позиций и запустите сравнение снова.",
  INVALID_MODEL_OUTPUT:
    "Модель вернула результат неподходящего формата. Автоматического платного повтора не будет.",
  TASK_TIME_BUDGET: "Достигнут лимит времени. Сохранённые этапы доступны.",
  EXECUTION_BUDGET_EXCEEDED: "Достигнут заданный предел запросов или токенов.",
  PROJECT_TOKEN_LIMIT_EXCEEDED: "Достигнут лимит токенов проекта.",
  USAGE_LIMIT_EXCEEDED: "Достигнут личный лимит токенов. Проверьте расходы и лимиты аккаунта.",
  PROJECT_COST_LIMIT_EXCEEDED: "Достигнут денежный лимит проекта.",
  PROJECT_USAGE_EVIDENCE_MISSING:
    "Не хватает подтверждённых данных о расходах. Новый запрос не отправлен.",
  CRITIC_REJECTED: "Критик не принял черновик. Файлы не опубликованы.",
  RECOVERY_REQUIRED:
    "Запрос был прерван. Чтобы не списать токены повторно, он не отправлен заново.",
  GRAPH_UNAVAILABLE:
    "Подключённый граф не вернул допустимый контекст. Запрос к модели не отправлен.",
  INVALID_PRESENTATION_RESULT:
    "Слайды не прошли локальную проверку формата, количества или размера текста. Автоматического платного повтора нет.",
  INVALID_ARTIFACT_CONTENT: "Файл JSON не прошёл проверку формата. Сохранение остановлено.",
  ARTIFACT_INTEGRITY_MISMATCH: "Не удалось подтвердить целостность файлов. Результат не принят.",
  WORK_RESULT_NOT_READY: "Работа ещё не завершена. Принять результат пока нельзя.",
  UNSUPPORTED_ACTION: "План требует недоступных действий. Сейчас поддерживается создание файлов.",
  ROUTE_UNAVAILABLE: "Настроенная модель недоступна для этой роли или задачи.",
  EMERGENCY_STOP: "Работа прервана аварийной остановкой. Проверьте состояние в Центре управления.",
  DENIED: "Профиль проекта запрещает сохранение файлов.",
  WAITING_CONFIRMATION: "Подтвердите сохранение в центре управления, затем продолжите работу."
};

class WorkHttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

async function json<T>(url: string, init?: RequestInit, onMissing?: () => T): Promise<T> {
  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    signal: init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000)
  });
  if (response.status === 404 && onMissing) return onMissing();
  if (!response.ok) {
    let code: unknown;
    try {
      code = ((await response.json()) as { error?: unknown }).error;
    } catch {
      // Only known error codes are shown; arbitrary server text stays private.
    }
    const message =
      typeof code === "string" && Object.hasOwn(errors, code) ? errors[code] : undefined;
    throw new WorkHttpError(
      message ??
        (response.status === 409
          ? "Состояние уже изменилось. Обновите его и повторите действие."
          : "Не удалось выполнить запрос. Проверьте соединение."),
      response.status
    );
  }
  return response.json() as Promise<T>;
}

function readPendingWork(key: string): CreateManagerWork | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw || raw.length > 1_500_000) return null;
    const draft = JSON.parse(raw) as Partial<CreateManagerWork> | null;
    const source = draft?.drive_source;
    const fieldCount = Object.keys(draft ?? {}).length - Number(Boolean(source));
    if (
      !draft ||
      (source &&
        (typeof source !== "object" ||
          Object.keys(source).length !== 4 ||
          !/^[a-f0-9-]{36}$/.test(source.id) ||
          !/^[a-f0-9-]{36}$/.test(source.connection_id) ||
          !Number.isSafeInteger(source.source_version) ||
          source.source_version < 1 ||
          !/^[a-f0-9]{64}$/.test(source.sha256))) ||
      ![4, 5, 7].includes(fieldCount) ||
      (fieldCount === 5 && !businessKind(draft as CreateManagerWork)) ||
      (draft.output_contract &&
        "input" in draft.output_contract &&
        (typeof draft.output_contract.input !== "string" ||
          draft.output_contract.input.length > 240_000)) ||
      typeof draft.client_request_id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(draft.client_request_id) ||
      typeof draft.goal !== "string" ||
      !draft.goal.trim() ||
      draft.goal.length > 8000 ||
      (draft.worker_role !== "analyst" && draft.worker_role !== "architect") ||
      typeof draft.require_critic !== "boolean" ||
      (fieldCount === 7 &&
        (draft.max_model_requests !== 3 ||
          typeof draft.max_input_tokens !== "number" ||
          !Number.isInteger(draft.max_input_tokens) ||
          draft.max_input_tokens < 1000 ||
          draft.max_input_tokens > 3_000_000 ||
          typeof draft.max_output_tokens !== "number" ||
          !Number.isInteger(draft.max_output_tokens) ||
          draft.max_output_tokens < 256 ||
          draft.max_output_tokens > 300_000))
    )
      return null;
    return draft as CreateManagerWork;
  } catch {
    return null;
  }
}

function readWorkSelection(key: string): string | null {
  try {
    const id = window.sessionStorage.getItem(key);
    return id && /^[a-f0-9-]{36}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function savePendingWork(key: string, request: CreateManagerWork | null) {
  try {
    if (request) window.sessionStorage.setItem(key, JSON.stringify(request));
    else window.sessionStorage.removeItem(key);
  } catch {
    // The in-memory request remains available for a retry in the open panel.
  }
}

function saveWorkSelection(key: string, id: string | null) {
  try {
    if (id) window.sessionStorage.setItem(key, id);
    else window.sessionStorage.removeItem(key);
  } catch {
    // The current selection still works when browser storage is unavailable.
  }
}

function workFromUrl(projectId: string): string | null {
  const params = new URLSearchParams(window.location.search);
  return params.get("project") === projectId ? params.get("work") : null;
}

function replaceSelectedWork(projectId: string, work: Work) {
  const url = new URL(window.location.href);
  if (work.supplier_handoff || workFromUrl(projectId)) {
    url.searchParams.set("work", work.id);
    window.history.replaceState(window.history.state, "", url);
  }
}

export function ManagerWorkPanel({
  projectId,
  initialGoal,
  onPlanSnapshot
}: {
  projectId: string;
  initialGoal: string;
  onPlanSnapshot: (graph: WorkDag) => void;
}) {
  const [driveSelection, setDriveSelection] = useState<{
    projectId: string;
    ref: DriveWorkSourceRef;
  }>();
  const [driveCatalog, setDriveCatalog] = useState<{
    projectId: string;
    items: DriveWorkSource[];
  }>();
  const [drivePreview, setDrivePreview] = useState<{
    projectId: string;
    ref: DriveWorkSourceRef;
    content: string;
    bytes: number;
  }>();
  const [drivePreviewLoading, setDrivePreviewLoading] = useState(false);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveError, setDriveError] = useState("");
  const [goal, setGoal] = useState(initialGoal);
  const [reportKind, setReportKind] = useState<BusinessKind | "">("");
  const supplierComparison = reportKind === "supplier_comparison";
  const [pdfFields, setPdfFields] = useState("");
  const [pdfStatus, setPdfStatus] = useState("");
  const [beforeFile, setBeforeFile] = useState<File | null>(null);
  const [afterFile, setAfterFile] = useState<File | null>(null);
  const [beforeKey, setBeforeKey] = useState("1");
  const [afterKey, setAfterKey] = useState("1");
  const extraction = useRef<AbortController | null>(null);
  const [role, setRole] = useState<CreateManagerWork["worker_role"]>("analyst");
  const [critic, setCritic] = useState(true);
  const [work, setWork] = useState<Work | null>(null);
  const [works, setWorks] = useState<Work[]>([]);
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [runtime, setRuntime] = useState<{
    mode: string;
    model: string;
    context_window_tokens?: number;
    max_output_tokens?: number;
  } | null>(null);
  const executionGate = useExecutionGate(projectId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const lock = useRef(false);
  const mutationEpoch = useRef(0);
  const pending = useRef<CreateManagerWork | null>(null);
  const base = "/api/v1/projects/" + encodeURIComponent(projectId) + "/work";
  const pendingKey = "kosmora:manager-work-pending:v1:" + projectId;
  const selectionKey = "kosmora:manager-work-selection:v1:" + projectId;
  const driveSource =
    !reportKind && driveSelection?.projectId === projectId ? driveSelection.ref : undefined;
  const driveFiles = driveCatalog?.projectId === projectId ? driveCatalog.items : [];
  const loadDriveFiles = async () => {
    setDriveLoading(true);
    setDriveError("");
    try {
      const { items } = await json<{ items: DriveWorkSource[] }>(base + "/drive-materials");
      setDriveCatalog({ projectId, items });
      if (
        driveSource &&
        !items.some(
          (item) =>
            item.id === driveSource.id &&
            item.connection_id === driveSource.connection_id &&
            item.source_version === driveSource.source_version &&
            item.sha256 === driveSource.sha256
        )
      )
        setDrivePreview(undefined);
    } catch (cause) {
      setDriveError(
        cause instanceof Error ? cause.message : "Не удалось получить материалы Drive."
      );
    } finally {
      setDriveLoading(false);
    }
  };
  const previewedDrive =
    drivePreview?.projectId === projectId && drivePreview.ref === driveSource
      ? drivePreview
      : undefined;
  const previewDriveFile = async () => {
    if (!driveSource) return;
    setDrivePreviewLoading(true);
    setDrivePreview(undefined);
    setDriveError("");
    setError("");
    try {
      const snapshot = await json<{ content: string; bytes: number }>(
        base + "/drive-materials/preview",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(driveSource)
        }
      );
      setDrivePreview({
        projectId,
        ref: driveSource,
        content: snapshot.content,
        bytes: snapshot.bytes
      });
    } catch (cause) {
      setDriveError(cause instanceof Error ? cause.message : "Не удалось прочитать снимок Drive.");
    } finally {
      setDrivePreviewLoading(false);
    }
  };
  const draft = pending.current;
  const chainGoal = aiWorkChainGoal(goal);
  const pendingRequest =
    draft &&
    (requestInput(draft) === goal || (!reportKind && draft.goal === chainGoal)) &&
    JSON.stringify(draft.drive_source) === JSON.stringify(driveSource) &&
    draft.worker_role === role &&
    Boolean(draft.require_critic) === critic &&
    businessKind(draft) === reportKind
      ? draft
      : null;
  const chainRequested =
    !reportKind && (requestsAiWorkChain(goal) || pendingRequest?.goal === chainGoal);
  const creationBlocked =
    busy ||
    Boolean(pdfStatus) ||
    !goal.trim() ||
    Boolean(driveSource && !previewedDrive && !pendingRequest) ||
    drivePreviewLoading ||
    !runtime ||
    !historyLoaded ||
    executionGate !== "clear";
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const saved = readPendingWork(pendingKey);
      pending.current = saved;
      if (!saved) return;
      setGoal(
        businessKind(saved) ? requestInput(saved) : (aiWorkChainSource(saved.goal) ?? saved.goal)
      );
      setRole(saved.worker_role);
      if (saved.drive_source) setDriveSelection({ projectId, ref: saved.drive_source });
      setReportKind(businessKind(saved));
      setCritic(Boolean(saved.require_critic));
      setError("Подтверждение предыдущего запуска потеряно. Повтор отправит тот же запрос.");
    });
    return () => {
      active = false;
    };
  }, [pendingKey, projectId]);
  useEffect(() => {
    return startVisibleReadPolling(
      async (signal) => {
        const epoch = mutationEpoch.current;
        const [list, model] = await Promise.all([
          json<{ items: Work[] }>(base, { signal }),
          json<{ mode: string; model: string }>("/api/v1/model-runtime", {
            signal
          })
        ]);
        // History is bounded. Its window moving is not a change of selection.
        const linked = workFromUrl(projectId);
        const wanted = linked ?? selectedWorkId ?? readWorkSelection(selectionKey);
        const selected = wanted
          ? (list.items.find((item) => item.id === wanted) ??
            (await json<Work | null>(
              base + "/" + encodeURIComponent(wanted),
              { signal },
              () => null
            )))
          : null;
        if (selected && selected.id !== wanted) throw Error("Unexpected work selection");
        const items =
          selected && !list.items.some((item) => item.id === selected.id)
            ? [...list.items, selected]
            : list.items;
        if (!signal.aborted && epoch === mutationEpoch.current && !lock.current) {
          if (wanted && !selected) saveWorkSelection(selectionKey, null);
          setSelectedWorkId(selected?.id ?? null);
          const latest = selected ?? (linked ? null : (items[0] ?? null));
          setWorks((current) =>
            items.map((item) => {
              const previous = current.find((candidate) => candidate.id === item.id);
              return previous && previous.version > item.version ? previous : item;
            })
          );
          setWork((previous) =>
            previous && latest && previous.id === latest.id && previous.version > latest.version
              ? previous
              : latest
          );
          setRuntime(model);
          setHistoryLoaded(true);
          setReadError(linked && !selected ? "Задача по этой ссылке недоступна." : "");
        }
      },
      {
        intervalMs: 750,
        onError: () => setReadError("Состояние временно недоступно. Работа сохраняется на сервере.")
      }
    );
  }, [base, projectId, selectedWorkId, selectionKey]);
  const recordMutation = (updated: Work, epoch: number) => {
    setWorks((current) =>
      current.some((item) => item.id === updated.id)
        ? current.map((item) =>
            item.id === updated.id && item.version <= updated.version ? updated : item
          )
        : [updated, ...current].slice(0, 80)
    );
    // A later history selection is the current intent. A late command response
    // updates its own history row without switching the selected task back.
    if (epoch === mutationEpoch.current) {
      saveWorkSelection(selectionKey, updated.id);
      replaceSelectedWork(projectId, updated);
      setSelectedWorkId(updated.id);
      setWork((previous) =>
        previous?.id === updated.id && previous.version > updated.version ? previous : updated
      );
    }
  };
  useEffect(() => () => extraction.current?.abort(), []);
  const importPdf = async (files: File[]) => {
    if (!files.length || extraction.current) return;
    const fields = pdfFields
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => ({ label: line.replace(/^!\s*/, ""), critical: line.startsWith("!") }));
    if (
      !fields.length ||
      fields.length > 24 ||
      fields.some(({ label }) => !label || label.length > 80)
    ) {
      setError("Укажите от 1 до 24 названий полей длиной до 80 символов.");
      return;
    }
    const controller = new AbortController();
    extraction.current = controller;
    setPdfStatus("Читаем PDF…");
    setGoal("");
    setError("");
    try {
      const { extractLibraryPages } = await import("./studio-files-library-client");
      const pages = [];
      for (const file of files) {
        if (!/\.pdf$/i.test(file.name)) throw Error("Выберите PDF, в том числе PDF со сканами.");
        for (const page of await extractLibraryPages(file, controller.signal, setPdfStatus)) {
          if (page.page !== null)
            pages.push({
              file_name: file.name,
              page: page.page,
              text: page.text,
              source: page.source
            });
        }
      }
      controller.signal.throwIfAborted();
      const input = JSON.stringify({ fields, pages });
      if (input.length > 240_000 || pages.length > 250)
        throw Error(
          "В реестр помещается до 250 страниц и 240 000 символов входных данных. Выберите меньший пакет."
        );
      setGoal(input);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Не удалось прочитать PDF.");
    } finally {
      extraction.current = null;
      if (!controller.signal.aborted) setPdfStatus("");
    }
  };
  const prepareVersions = async () => {
    if (!beforeFile || !afterFile || busy || extraction.current) return;
    const columns = (value: string) => value.split(",").map((part) => Number(part.trim()));
    const beforeColumns = columns(beforeKey);
    const afterColumns = columns(afterKey);
    if (
      beforeColumns.length !== afterColumns.length ||
      [...beforeColumns, ...afterColumns].some((value) => !Number.isSafeInteger(value) || value < 1)
    ) {
      setError("Укажите одинаковое число номеров колонок для обеих версий.");
      return;
    }
    if (beforeFile.size + afterFile.size > 240_000) {
      setError("Выберите экспорты Studio Data общим размером до 240 КБ.");
      return;
    }
    const controller = new AbortController();
    extraction.current = controller;
    setPdfStatus("Читаем версии…");
    setError("");
    setGoal("");
    try {
      const [before, after] = await Promise.all([beforeFile.text(), afterFile.text()]);
      controller.signal.throwIfAborted();
      const input = JSON.stringify({
        before: { label: beforeFile.name, source: before },
        after: { label: afterFile.name, source: after },
        key: { before_columns: beforeColumns, after_columns: afterColumns }
      });
      if (input.length > 240_000)
        throw Error("Размер данных для сравнения превышает 240 000 символов.");
      setGoal(input);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Не удалось прочитать данные.");
    } finally {
      extraction.current = null;
      if (!controller.signal.aborted) setPdfStatus("");
    }
  };
  const act = async (action?: keyof typeof MANAGER_WORK_CONTROL_EVENTS, plan = false) => {
    if ((!action || action === "resume" || action === "approve") && executionGate !== "clear")
      return;
    if (lock.current || (action && !work) || (!action && creationBlocked)) return;
    const controlled = action && work ? work : null;
    const epoch = ++mutationEpoch.current;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      let url = base,
        body: unknown;
      if (action && work) {
        url += "/" + encodeURIComponent(work.id) + "/control";
        body = { version: work.version, action };
      } else {
        const requestedGoal = plan ? chainGoal : goal;
        if (!pendingRequest || requestInput(pendingRequest) !== requestedGoal)
          pending.current = {
            client_request_id: crypto.randomUUID(),
            goal: reportKind && !supplierComparison ? businessLabels[reportKind] : requestedGoal,
            worker_role: role,
            require_critic: critic,
            ...(driveSource ? { drive_source: driveSource } : {}),
            ...(reportKind === "supplier_comparison"
              ? { output_contract: { kind: reportKind } }
              : reportKind
                ? { output_contract: { kind: reportKind, input: requestedGoal } }
                : {})
          };
        body = pending.current;
        savePendingWork(pendingKey, pending.current);
      }
      const updated = await json<Work>(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      recordMutation(updated, epoch);
      if (!action) {
        pending.current = null;
        setDriveSelection(undefined);
        savePendingWork(pendingKey, null);
      }
    } catch (cause) {
      if (action && controlled && !(cause instanceof WorkHttpError && cause.status < 500)) {
        const path = base + "/" + encodeURIComponent(controlled.id);
        const current = await json<Work>(path).catch(() => null);
        const lastSequence = controlled.events.at(-1)?.sequence ?? 0;
        if (
          current?.id === controlled.id &&
          current.version > controlled.version &&
          current.events.some(
            (event) =>
              event.sequence > lastSequence && event.message === MANAGER_WORK_CONTROL_EVENTS[action]
          )
        ) {
          recordMutation(current, epoch);
          return;
        }
        if (epoch === mutationEpoch.current)
          setError("Ответ на команду потерян. Проверьте историю задачи перед повтором.");
        return;
      }
      if (
        !action &&
        driveSource &&
        cause instanceof WorkHttpError &&
        (cause.status === 404 || cause.status === 409)
      ) {
        pending.current = null;
        savePendingWork(pendingKey, null);
        setDrivePreview(undefined);
      }
      if (epoch === mutationEpoch.current)
        setError(
          cause instanceof Error && cause.name === "TimeoutError"
            ? "Ответ задерживается. Проверьте задачи проекта: сервер мог уже принять действие."
            : cause instanceof Error
              ? cause.message
              : "Не удалось выполнить действие"
        );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const acceptResult = async () => {
    if (!work || lock.current || executionGate !== "clear") return;
    const epoch = ++mutationEpoch.current;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const path = base + "/" + encodeURIComponent(work.id);
      let updated: Work;
      try {
        updated = await json<Work>(path + "/result/accept", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expected_version: work.version })
        });
      } catch (cause) {
        // The server may have committed acceptance before the response was lost.
        // Read back the original task once; never send an automatic second POST.
        try {
          const current = await json<Work>(path);
          if (
            current.id !== work.id ||
            current.status !== "completed" ||
            current.stage !== "done" ||
            typeof current.result_accepted_at !== "string" ||
            !Number.isFinite(Date.parse(current.result_accepted_at))
          )
            throw cause;
          updated = current;
        } catch {
          throw cause;
        }
      }
      recordMutation(updated, epoch);
    } catch (cause) {
      if (epoch === mutationEpoch.current)
        setError(cause instanceof Error ? cause.message : "Не удалось принять результат");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const answerSupplierQuestion = async (questionWork: Work, answer: string) => {
    if (lock.current || executionGate !== "clear") return false;
    const epoch = ++mutationEpoch.current;
    lock.current = true;
    setBusy(true);
    setError("");
    const url = base + "/" + encodeURIComponent(questionWork.id);
    try {
      const updated = await json<Work>(url + "/supplier-answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_version: questionWork.version, answer })
      });
      if (
        updated.id !== questionWork.id ||
        updated.version < questionWork.version ||
        updated.supplier_clarification?.answer !== answer
      )
        throw Error("Ответ не подтверждён сервером.");
      recordMutation(updated, epoch);
      return true;
    } catch (cause) {
      if (!(cause instanceof WorkHttpError && cause.status < 500 && cause.status !== 409)) {
        const current = await json<Work>(url).catch(() => null);
        if (current?.id === questionWork.id && current.version >= questionWork.version) {
          recordMutation(current, epoch);
          if (current.supplier_clarification?.answer === answer) return true;
        }
      }
      if (epoch === mutationEpoch.current)
        setError(cause instanceof Error ? cause.message : "Не удалось сохранить уточнение.");
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const savePlan = async (target: Work, instructions: string) => {
    if (lock.current || executionGate !== "clear") return false;
    lock.current = true;
    const epoch = mutationEpoch.current;
    setBusy(true);
    setError("");
    const url = `${base}/${encodeURIComponent(target.id)}`;
    try {
      const updated = await json<Work>(`${url}/plan`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version: target.version, instructions })
      });
      recordMutation(updated, epoch);
      return true;
    } catch (cause) {
      const current = await json<Work>(url).catch(() => null);
      if (current?.id === target.id) {
        recordMutation(current, epoch);
        if (current.plan?.instructions === instructions) return true;
      }
      if (mutationEpoch.current === epoch)
        setError(cause instanceof Error ? cause.message : "Не удалось сохранить план.");
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const reviseResult = async (target: Work, feedback: string, version: number) => {
    if (lock.current || executionGate !== "clear") return false;
    lock.current = true;
    const epoch = mutationEpoch.current;
    setBusy(true);
    setError("");
    try {
      const updated = await json<Work>(`${base}/${encodeURIComponent(target.id)}/result/revise`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version, feedback })
      });
      recordMutation(updated, epoch);
      return true;
    } catch (cause) {
      if (epoch === mutationEpoch.current)
        setError(cause instanceof Error ? cause.message : "Не удалось подтвердить доработку.");
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const resultControls =
    work?.status === "completed" ? (
      <>
        {work.draft && (
          <WorkServiceActions
            key={projectId + ":" + work.id}
            project={projectId}
            workResult={{ id: work.id, version: work.version }}
          />
        )}
        <ul className="manager-work-files" aria-label="Готовые файлы">
          {work.draft?.files.map((file) => (
            <li key={file.name}>
              <a
                download
                href={
                  base +
                  "/" +
                  encodeURIComponent(work.id) +
                  "/files/" +
                  encodeURIComponent(file.name)
                }
              >
                {file.name}
              </a>
            </li>
          ))}
        </ul>
        {work.chat_source && !work.materials?.drive_source && (
          <WorkRevisionForm
            key={work.id}
            work={work}
            busy={busy || executionGate !== "clear"}
            revise={(feedback, version) => reviseResult(work, feedback, version)}
          />
        )}
        {work.result_accepted_at ? (
          <p className="manager-work-accepted" role="status">
            {work.events.some((event) => event.message === "Результат принят участником проекта")
              ? "Результат принят участником проекта"
              : "Результат принят владельцем"}{" "}
            {new Date(work.result_accepted_at).toLocaleString("ru-RU")}.
          </p>
        ) : (
          <button
            className="manager-work-action primary"
            disabled={busy || executionGate !== "clear"}
            onClick={() => void acceptResult()}
          >
            Принять результат
          </button>
        )}
      </>
    ) : null;
  const workIsSupplier = businessKind(work?.request) === "supplier_comparison";
  const sourcePanel =
    work?.status === "completed" ? (
      <WorkResultSources
        key={work.id}
        projectId={projectId}
        runIds={[
          ...(workIsSupplier ? [work.id] : []),
          ...(work.result_sources ?? []).map((source) => source.run_id)
        ]}
      />
    ) : null;
  const acceptedDriveSource = work?.materials?.drive_source;
  const active = work && isActive(work);
  const projectHasActiveWork = Boolean(active) || works.some(isActive);
  return (
    <section className="manager-demo manager-work-panel" aria-label="Выполнение задачи Manager">
      <header className="manager-work-header">
        <div>
          <small className="manager-work-kicker">Выполнение в рамках проекта</small>
          <strong>Создать результат с Manager</strong>
        </div>
        <span className={`manager-work-status ${work?.status ?? "new"}`} role="status">
          {work ? workStatusLabel(work) : "Новая задача"}
        </span>
      </header>
      {acceptedDriveSource && (
        <p>
          Google Drive · {acceptedDriveSource.name} · версия {acceptedDriveSource.source_version} ·
          SHA-256 <code>{acceptedDriveSource.sha256}</code>
        </p>
      )}
      <p className="manager-work-runtime">
        {runtime?.mode === "mock"
          ? "Демонстрационный режим: модели не вызываются, файлы помечены mock."
          : runtime
            ? "Модель: " + runtime.model
            : "Проверка подключения…"}
      </p>
      <p className="manager-work-boundary">
        Manager → выбранный исполнитель → Критик по риску. Роли используют настроенную модель.
        Результат — файлы для скачивания; запуск кода и публикация пока недоступны.
      </p>
      {executionGate !== "clear" && (
        <p className="manager-work-boundary" data-testid="manager-execution-gate">
          {executionGateLabels[executionGate]} Сохранённые результаты остаются доступны.{" "}
          <Link href={"/control-center?project=" + encodeURIComponent(projectId)}>
            Центр управления
          </Link>
        </p>
      )}
      <details>
        <summary>Skills Work</summary>
        <PersonalSkillSettings
          key={projectId}
          path={`/api/v1/projects/${encodeURIComponent(projectId)}/work-skills`}
          disabled={busy}
          label="Skills Work проекта"
          description="До трёх инструкций для новых задач и планов. Применяется сохранённый выбор. Принятые задачи, шаги сохранённых планов и их повторы используют исходный снимок. Новые версии подключаются явно."
          emptyMessage="Создайте личный Skill, чтобы использовать его в Work."
        />
      </details>
      <label className="manager-work-field">
        Тип задачи
        <select
          value={reportKind}
          onChange={(event) => {
            const value = event.target.value as BusinessKind | "";
            setReportKind(value);
            if (value) setCritic(false);
            if (reportKind) setGoal("");
          }}
          disabled={busy || Boolean(pdfStatus) || !historyLoaded}
        >
          <option value="">Обычная задача</option>
          {Object.entries(businessLabels).map(([kind, label]) => (
            <option value={kind} key={kind}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {reportKind === "pdf_field_register" && (
        <>
          <label className="manager-work-field">
            Названия полей по одному на строку. Начните с ! для критичного поля
            <textarea
              value={pdfFields}
              onChange={(event) => setPdfFields(event.target.value)}
              rows={3}
              disabled={busy || Boolean(pdfStatus)}
            />
          </label>
          <label className="manager-work-field">
            PDF и сканы в PDF
            <input
              type="file"
              accept=".pdf"
              multiple
              disabled={busy || Boolean(pdfStatus) || !historyLoaded}
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                void importPdf(files);
              }}
            />
          </label>
          <p>Значения извлекаются из строк вида «Название: значение».</p>
        </>
      )}
      {reportKind === "version_change_report" && (
        <>
          <label className="manager-work-field">
            Прежняя версия Studio Data
            <input
              type="file"
              accept=".json"
              disabled={busy || Boolean(pdfStatus)}
              onChange={(event) => {
                setBeforeFile(event.target.files?.[0] ?? null);
                setGoal("");
              }}
            />
          </label>
          <label className="manager-work-field">
            Новая версия Studio Data
            <input
              type="file"
              accept=".json"
              disabled={busy || Boolean(pdfStatus)}
              onChange={(event) => {
                setAfterFile(event.target.files?.[0] ?? null);
                setGoal("");
              }}
            />
          </label>
          <label className="manager-work-field">
            Колонки ключа в прежней версии, через запятую
            <input
              value={beforeKey}
              disabled={busy || Boolean(pdfStatus)}
              onChange={(event) => {
                setBeforeKey(event.target.value);
                setGoal("");
              }}
            />
          </label>
          <label className="manager-work-field">
            Колонки ключа в новой версии, через запятую
            <input
              value={afterKey}
              disabled={busy || Boolean(pdfStatus)}
              onChange={(event) => {
                setAfterKey(event.target.value);
                setGoal("");
              }}
            />
          </label>
          <button
            type="button"
            disabled={busy || Boolean(pdfStatus) || !beforeFile || !afterFile}
            onClick={() => void prepareVersions()}
          >
            Подготовить версии
          </button>
        </>
      )}
      {!reportKind && (
        <details
          onToggle={(event) => {
            if (event.currentTarget.open) void loadDriveFiles();
          }}
        >
          <summary>Материал из Google Drive</summary>
          {driveLoading && <p role="status">Загружаем доступные версии…</p>}
          {driveError && <p role="alert">{driveError}</p>}
          {driveCatalog?.projectId === projectId && !driveFiles.length && !driveLoading && (
            <p>Доступных восстановленных текстовых файлов пока нет.</p>
          )}
          <label className="manager-work-field">
            Версия файла
            <select
              disabled={busy || driveLoading || drivePreviewLoading}
              value={driveSource?.id ?? ""}
              onChange={(event) => {
                setDrivePreview(undefined);
                setDriveError("");
                const file = driveFiles.find(({ id }) => id === event.target.value);
                if (!file) return setDriveSelection(undefined);
                const { id, connection_id, source_version, sha256 } = file;
                setDriveSelection({
                  projectId,
                  ref: { id, connection_id, source_version, sha256 }
                });
              }}
            >
              <option value="">Без материала Drive</option>
              {driveSource && !driveFiles.some(({ id }) => id === driveSource.id) && (
                <option value={driveSource.id}>
                  Выбранная версия {driveSource.source_version}
                </option>
              )}
              {driveFiles.map(({ id, name, source_version, source_project }) => (
                <option key={id} value={id}>
                  {name} · версия {source_version} · {source_project}
                </option>
              ))}
            </select>
          </label>
          {driveSource && (
            <>
              <p>
                Версия {driveSource.source_version} · SHA-256 <code>{driveSource.sha256}</code>
              </p>
              <button
                type="button"
                disabled={busy || driveLoading || drivePreviewLoading}
                onClick={() => void previewDriveFile()}
              >
                {drivePreviewLoading ? "Читаем снимок Drive…" : "Проверить и открыть снимок Drive"}
              </button>
              {previewedDrive && (
                <div>
                  <p>Проверено в Drive · {previewedDrive.bytes} байт</p>
                  <pre
                    aria-label="Содержимое снимка Drive"
                    className="whitespace-pre-wrap break-words"
                  >
                    {previewedDrive.content}
                  </pre>
                </div>
              )}
            </>
          )}
        </details>
      )}
      {pdfStatus && <p role="status">{pdfStatus}</p>}
      <label className="manager-work-field">
        {reportKind ? "Данные отчёта (JSON)" : "Задача"}
        <textarea
          aria-label={reportKind ? "Данные отчёта (JSON)" : "Задача для выполнения"}
          placeholder={supplierComparison ? '{"requirements":[…],"offers":[…]}' : undefined}
          value={goal}
          maxLength={reportKind && !supplierComparison ? 240_000 : 8000}
          rows={4}
          onChange={(e) => setGoal(e.target.value)}
          disabled={busy || Boolean(pdfStatus) || !historyLoaded}
        />
      </label>
      {supplierComparison && !goal.trim() && (
        <button
          type="button"
          disabled={busy || !historyLoaded}
          onClick={() => setGoal(JSON.stringify(supplierExample, null, 2))}
        >
          Вставить пример предложений
        </button>
      )}
      <label className="manager-work-field">
        Исполнитель{" "}
        <select
          aria-label="Исполнитель задачи"
          value={role}
          onChange={(e) => {
            const value = e.target.value;
            if (value === "analyst" || value === "architect") setRole(value);
          }}
          disabled={busy || !historyLoaded}
        >
          <option value="analyst">Аналитик</option>
          <option value="architect">Архитектор</option>
        </select>
      </label>
      <label className="manager-work-field">
        <input
          type="checkbox"
          checked={critic}
          disabled={busy || !historyLoaded}
          onChange={(e) => setCritic(e.target.checked)}
        />
        Проверить готовые файлы Критиком
      </label>
      <button
        type="button"
        className="manager-work-submit"
        disabled={creationBlocked || (chainRequested && chainGoal.length > 8000)}
        onClick={() => void act(undefined, chainRequested)}
      >
        {reportKind
          ? businessLabels[reportKind]
          : chainRequested
            ? "Построить цепочку с ИИ"
            : "Создать файлы"}
      </button>
      {!chainRequested && !reportKind && (
        <button
          type="button"
          disabled={creationBlocked || chainGoal.length > 8000 || Boolean(pendingRequest)}
          onClick={() => void act(undefined, true)}
        >
          Построить цепочку с ИИ
        </button>
      )}
      <DesktopComputerButton
        projectId={projectId}
        goal={goal}
        disabled={busy || executionGate !== "clear"}
      />
      {!historyLoaded && <p className="manager-work-usage">Загружаем задачи проекта…</p>}
      {(error || readError) && <p role="alert">{error || readError}</p>}
      {works.length > 0 && (
        <div className="manager-work-history">
          <strong>Задачи проекта</strong>
          <div
            className="manager-work-history-list"
            role="group"
            aria-label="История задач Manager"
          >
            {works.map((item, index) => (
              <button
                type="button"
                key={item.id}
                aria-pressed={item.id === (selectedWorkId ?? works[0]?.id)}
                onClick={() => {
                  mutationEpoch.current++;
                  saveWorkSelection(selectionKey, item.id);
                  replaceSelectedWork(projectId, item);
                  setSelectedWorkId(item.id);
                  setWork(item);
                  setError("");
                }}
              >
                <span>
                  {businessKind(item.request)
                    ? businessLabels[businessKind(item.request) as BusinessKind]
                    : item.request?.goal
                      ? (aiWorkChainSource(item.request.goal) ?? item.request.goal)
                      : `Задача ${index + 1}`}
                </span>
                <small>{workStatusLabel(item)}</small>
              </button>
            ))}
          </div>
          {projectHasActiveWork && !active && (
            <p>Другая задача ещё выполняется. Откройте её в списке, чтобы увидеть шаги.</p>
          )}
        </div>
      )}
      <WorkManagerDag
        key={"dag:" + projectId}
        projectId={projectId}
        onPlanSnapshot={onPlanSnapshot}
        aiPlanWorkId={
          work?.status === "completed" &&
          work.stage === "done" &&
          work.request?.goal &&
          aiWorkChainSource(work.request.goal)
            ? work.id
            : null
        }
      />
      <WorkManagerMemory key={projectId} projectId={projectId} />
      {work && (
        <>
          <WorkManagerProgress
            projectId={projectId}
            workId={work.id}
            version={work.version}
            goal={work.request?.goal}
          />
          <AcceptedSkillView
            key={work.id}
            path={base + "/" + encodeURIComponent(work.id) + "/skills"}
            label="Skills этой задачи"
          />
          <p className="manager-work-usage">Обращений к модели: {work.model_requests} / 3</p>
          {work.chat_source && (
            <Link
              href={`/?${new URLSearchParams({ chat: work.chat_source.chat_id, message: work.chat_source.message_id })}`}
            >
              Исходное поручение из чата
            </Link>
          )}
          {work.revision_source && (
            <Link
              href={`/?${new URLSearchParams({ project: projectId, view: "plan", work: work.revision_source.work_id })}`}
            >
              Предыдущий результат, версия {work.revision_source.version}
            </Link>
          )}
          {work.plan && (
            <div className="manager-work-plan">
              <strong>{work.plan.summary}</strong>
              <p>{work.plan.instructions}</p>
              <p>
                {work.plan.complexity === "complex" ? "Сложная задача" : "Простая задача"} ·{" "}
                {work.plan.needs_critic ? "С проверкой Критика" : "С проверкой структуры файлов"}
              </p>
            </div>
          )}
          {work.draft && <CodeFiles files={work.draft.files} />}
          <ol
            className="manager-work-events"
            aria-label="Шаги выполнения"
            aria-live="polite"
            aria-relevant="additions"
          >
            {work.events.map((e) => (
              <li key={e.sequence}>{e.message}</li>
            ))}
          </ol>
          {work.review && (
            <p className={`manager-work-review ${work.review.verdict.toLowerCase()}`}>
              Критик: {work.review.verdict}. {work.review.reason}
            </p>
          )}
          {work.error_code && work.error_code !== "SUPPLIER_ANSWER_REQUIRED" && (
            <p className="manager-work-error" role="alert">
              {errors[work.error_code] ??
                "Работа остановлена. Сохранённые этапы доступны; автоматического повтора нет."}
            </p>
          )}
          {work.status === "awaiting_approval" && work.chat_source && work.plan && (
            <WorkPlanEdit
              key={work.id}
              current={work.plan.instructions}
              version={work.version}
              busy={busy || executionGate !== "clear"}
              save={(instructions, version) => savePlan({ ...work, version }, instructions)}
            />
          )}
          {work.status === "awaiting_approval" && (
            <button
              className="manager-work-action primary"
              disabled={busy || executionGate !== "clear"}
              onClick={() => void act("approve")}
            >
              Подтвердить план
            </button>
          )}
          {["running", "queued"].includes(work.status) && (
            <button
              className="manager-work-action"
              disabled={busy || work.pause_requested}
              onClick={() => void act("pause")}
            >
              {work.pause_requested ? "Ожидается пауза" : "Пауза"}
            </button>
          )}
          {["paused", "blocked"].includes(work.status) &&
            work.error_code !== "SUPPLIER_ANSWER_REQUIRED" && (
              <button
                className="manager-work-action primary"
                disabled={busy || executionGate !== "clear"}
                onClick={() => void act("resume")}
              >
                Продолжить
              </button>
            )}
          {active && (
            <button
              className="manager-work-action"
              disabled={busy}
              onClick={() => void act("cancel")}
            >
              Остановить задачу
            </button>
          )}
          {work.status === "blocked" && work.error_code !== "SUPPLIER_ANSWER_REQUIRED" && (
            <Link
              className="manager-work-permissions"
              href={"/control-center?project=" + encodeURIComponent(projectId)}
            >
              Разрешения проекта
            </Link>
          )}
          {work.status === "blocked" &&
            work.error_code === "SUPPLIER_ANSWER_REQUIRED" &&
            work.supplier_clarification && (
              <WorkClarificationForm
                key={work.id + ":" + work.supplier_clarification.question}
                question={work.supplier_clarification.question}
                workId={work.id}
                busy={busy || executionGate !== "clear"}
                submit={(answer) => answerSupplierQuestion(work, answer)}
              />
            )}
          <ResearchWorkEvidence attachments={work.materials?.attachments} />
          {workIsSupplier ? (
            <SupplierWorkResult
              projectId={projectId}
              workId={work.id}
              source={work.supplier_handoff}
              instructions={work.materials?.instructions ?? ""}
              evidence={
                work.status === "completed"
                  ? work.draft?.files.find((file) => file.name === "supplier-evidence.json")
                      ?.content
                  : undefined
              }
            >
              {sourcePanel}
              {resultControls}
            </SupplierWorkResult>
          ) : (
            <>
              {sourcePanel}
              {resultControls}
            </>
          )}
        </>
      )}
    </section>
  );
}
