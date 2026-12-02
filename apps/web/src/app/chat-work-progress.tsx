"use client";

import type { ManagerWork } from "@cosmora/contracts";
import { useEffect, useState } from "react";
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

export function ChatWorkProgress({ chatId }: { chatId: string }) {
  const [link] = useState(() => linkedWork(chatId));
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
          found.supplier_handoff?.chat_id !== chatId ||
          found.supplier_handoff.message_id !== link.message ||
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
  }, [chatId, link]);

  if (!link) return null;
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
