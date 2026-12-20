"use client";

import type { ManagerWork } from "@cosmora/contracts";
import { useEffect, useState, useRef } from "react";
import { useExecutionGate, executionGateLabels } from "./use-execution-gate";
import { supplierWorkUrl } from "./supplier-work-handoff";
import { startVisibleReadPolling } from "./visible-read-poller";
import { WorkManagerProgress } from "./work-manager-progress";

const labels: Record<ManagerWork["status"], string> = {
  queued: "В очереди",
  running: "В работе",
  paused: "На паузе",
  awaiting_approval: "Ожидает подтверждения плана",
  blocked: "Ожидает решения",
  completed: "Результат готов",
  failed: "Работа остановлена с ошибкой",
  cancelled: "Задача отменена"
};

const limits: Record<string, string> = {
  TASK_TIME_BUDGET: "Достигнут лимит времени. Последний сохранённый этап доступен.",
  EXECUTION_BUDGET_EXCEEDED: "Достигнут предел запросов или токенов. Сохранённые этапы доступны."
};

function linkedWork(chatId: string) {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const message = params.get("message");
  const project = params.get("work_project");
  const work = params.get("work");
  if (params.get("chat") !== chatId || !message || !project || !work) return null;
  return { message, project, work };
}

export function ChatWorkProgress({
  chatId,
  inline,
  disabled = false
}: {
  chatId: string;
  inline?: { project: string; work: string; message: string };
  disabled?: boolean;
}) {
  const gate = useExecutionGate(inline?.project);
  disabled = disabled || gate !== "clear";
  const [refresh, reload] = useState(0);
  const [notice, tell] = useState("");
  const [busy, lock] = useState(false);
  const [confirm, ask] = useState(false);
  const pending = useRef(false);
  const [expanded, show] = useState(true);
  const [link] = useState(() => inline ?? linkedWork(chatId));
  const [snapshot, setSnapshot] = useState<ManagerWork | null>(null);
  const [problem, setProblem] = useState<"unavailable" | "stale" | null>(null);

  useEffect(() => {
    if (!link) return;
    let delay = 1500;
    return startVisibleReadPolling(
      async (signal) => {
        const response = await fetch(
          `/api/v1/projects/${encodeURIComponent(link.project)}/work/${encodeURIComponent(link.work)}`,
          {
            cache: "no-store",
            signal: AbortSignal.any([signal, AbortSignal.timeout(6000)])
          }
        );
        if (signal.aborted) return;
        if ([401, 403, 404, 410].includes(response.status)) {
          setSnapshot(null);
          setProblem("unavailable");
          delay = 15000;
          return;
        }
        if (!response.ok) throw new Error("Состояние поручения не получено.");
        const found = (await response.json()) as ManagerWork;
        if (signal.aborted) return;
        if (
          found.id !== link.work ||
          found.project_id !== link.project ||
          (inline ? found.chat_source : found.supplier_handoff)?.chat_id !== chatId ||
          (inline ? found.chat_source : found.supplier_handoff)?.message_id !== link.message ||
          !Number.isSafeInteger(found.version) ||
          found.version < 1
        ) {
          setSnapshot(null);
          setProblem("unavailable");
          delay = 15000;
          return;
        }
        setSnapshot((previous) =>
          previous && previous.version >= found.version ? previous : found
        );
        setProblem(null);
        delay = ["completed", "failed", "cancelled"].includes(found.status) ? 15000 : 1500;
      },
      {
        intervalMs: 1500,
        nextIntervalMs: () => delay,
        onError: () => {
          setProblem("stale");
          delay = 3000;
        }
      }
    );
  }, [chatId, link, inline, refresh]);

  if (!link) return null;

  const command = async (action: "approve" | "pause" | "resume" | "cancel") => {
    if (
      !snapshot ||
      pending.current ||
      problem ||
      ((action === "approve" || action === "resume") && disabled)
    )
      return;
    pending.current = true;
    lock(true);
    tell("");
    ask(false);
    try {
      const response = await fetch(
        "/api/v1/projects/" +
          encodeURIComponent(link.project) +
          "/work/" +
          encodeURIComponent(link.work) +
          "/control",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: snapshot.version, action }),
          signal: AbortSignal.timeout(12000)
        }
      );
      if (!response.ok) throw Error();
      const next = (await response.json()) as ManagerWork;
      if (
        next.id !== link.work ||
        next.project_id !== link.project ||
        next.chat_source?.chat_id !== chatId ||
        next.chat_source?.message_id !== link.message ||
        !Number.isSafeInteger(next.version) ||
        next.version <= snapshot.version
      )
        throw Error();
      setSnapshot((prev) => (prev && prev.version > next.version ? prev : next));
    } catch {
      tell("Команда не подтверждена. Сверьте состояние перед повтором.");
      setProblem("stale");
    } finally {
      pending.current = false;
      lock(false);
      reload((n) => n + 1);
    }
  };
  if (inline) {
    const status = snapshot?.status;
    const active = status && !["completed", "failed", "cancelled"].includes(status);
    return (
      <section className="work-inline" aria-label="Поручение Koswork">
        <button className="wi-top" aria-expanded={expanded} onClick={() => show(!expanded)}>
          <span data-state={status}>
            <i />
            Koswork
          </span>
          <span role="status">
            {problem === "unavailable"
              ? "Нет доступа"
              : problem
                ? "Связь прервана"
                : snapshot?.pause_requested && status === "running"
                  ? "Ожидается пауза"
                  : status
                    ? labels[status]
                    : "Загружаю задачу…"}
          </span>
          <span aria-hidden="true">⌄</span>
        </button>
        {expanded && (
          <div className="wi-body">
            {problem && (
              <p role="alert">
                {problem === "unavailable"
                  ? "Поручение недоступно."
                  : "Показаны последние доступные данные."}{" "}
                <button onClick={() => reload((v) => v + 1)}>Обновить</button>
              </p>
            )}
            {notice && <p role="alert">{notice}</p>}
            {snapshot && (
              <>
                {snapshot.plan && (
                  <details open={status === "awaiting_approval"}>
                    <summary>{snapshot.plan.summary || "План задачи"}</summary>
                    <p>{snapshot.plan.instructions}</p>
                  </details>
                )}
                {snapshot.error_code && (
                  <p>{limits[snapshot.error_code] ?? "Подробности доступны в проекте."}</p>
                )}
                <WorkManagerProgress
                  compact
                  projectId={inline.project}
                  workId={inline.work}
                  version={snapshot.version}
                />
                {gate !== "clear" && active && <p role="status">{executionGateLabels[gate]}</p>}
                <div className="wi-actions">
                  {active &&
                    !problem &&
                    (confirm ? (
                      <>
                        <strong>Остановить задачу?</strong>
                        <button disabled={busy} onClick={() => void command("cancel")}>
                          Да, остановить
                        </button>
                        <button onClick={() => ask(false)}>Назад</button>
                      </>
                    ) : (
                      <>
                        {status === "awaiting_approval" && snapshot.plan && (
                          <button
                            className="wi-primary"
                            disabled={disabled || busy}
                            onClick={() => void command("approve")}
                          >
                            Подтвердить план
                          </button>
                        )}
                        {(status === "running" || status === "queued") && (
                          <button
                            disabled={busy || snapshot.pause_requested}
                            onClick={() => void command("pause")}
                          >
                            Пауза
                          </button>
                        )}
                        {(status === "paused" ||
                          (status === "blocked" &&
                            snapshot.error_code !== "SUPPLIER_ANSWER_REQUIRED")) && (
                          <button
                            className="wi-primary"
                            disabled={busy || disabled}
                            onClick={() => void command("resume")}
                          >
                            Продолжить
                          </button>
                        )}
                        <button disabled={busy} onClick={() => ask(true)}>
                          Остановить
                        </button>
                      </>
                    ))}
                  <a href={supplierWorkUrl(link.project, link.work)}>К проекту ↗</a>
                </div>
              </>
            )}
          </div>
        )}
      </section>
    );
  }
  const question =
    snapshot?.status === "blocked" && snapshot.error_code === "SUPPLIER_ANSWER_REQUIRED"
      ? snapshot.supplier_clarification?.question
      : null;
  return (
    <section className="project-proposal" aria-label="Поручение из этого сообщения">
      <div>
        {problem === "unavailable" ? (
          <p role="status">Поручение по этой ссылке недоступно.</p>
        ) : (
          <>
            {problem === "stale" && (
              <p role="alert">
                {snapshot
                  ? "Связь прервана. Показано последнее подтверждённое состояние."
                  : "Связь прервана. Проверим состояние при переподключении."}
              </p>
            )}
            {snapshot ? (
              <>
                <p role="status" data-work-id={snapshot.id} data-work-version={snapshot.version}>
                  {question ? "Нужно уточнение" : labels[snapshot.status]} · версия{" "}
                  {snapshot.version}
                </p>
                {snapshot.result_accepted_at && <p>Результат принят владельцем</p>}
                {question && <p>{question}</p>}
                {snapshot.error_code && !question && (
                  <p>
                    {limits[snapshot.error_code] ??
                      "Причина остановки сохранена в задаче. Откройте её, чтобы увидеть доступные действия."}
                  </p>
                )}
                {snapshot.output_checkpoint?.text &&
                  ["failed", "cancelled", "paused"].includes(snapshot.status) && (
                    <details>
                      <summary>Сохранённый фрагмент для проверки</summary>
                      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                        {snapshot.output_checkpoint.text}
                      </pre>
                    </details>
                  )}
                <a href={supplierWorkUrl(link.project, link.work)}>
                  {question ? "Ответить в Koswork" : "Открыть задачу в Koswork"}
                </a>
                <WorkManagerProgress
                  key={snapshot.id}
                  projectId={link.project}
                  workId={snapshot.id}
                  version={snapshot.version}
                  goal={snapshot.supplier_handoff?.message}
                />
              </>
            ) : (
              <p role="status">Проверяем поручение…</p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
