"use client";
import type {
  WorkArtifactVersion,
  WorkCheckpointRecord,
  WorkRuntimeProgress
} from "@cosmora/contracts";
import { formatDuration } from "./chat-task-plan";
import { computeWorkEvidence } from "./task-runtime-evidence";
import { useEffect, useState } from "react";
import styles from "./work-manager.module.css";
import { AgentPipeline, SystemMessage } from "./ui/kosmora-controls";

type Detail = {
  version?: number;
  progress: WorkRuntimeProgress;
  checkpoints: WorkCheckpointRecord[];
  artifacts: WorkArtifactVersion[];
  memory: { included: number; omitted: number };
};
const stageLabels: Record<string, string> = {
  plan: "План",
  draft: "Создание файлов",
  review: "Проверка",
  publish: "Сохранение",
  done: "Завершено"
};
const workStatusLabels: Record<string, string> = {
  queued: "В очереди",
  running: "Выполняется",
  paused: "На паузе",
  awaiting_approval: "Ожидает подтверждения",
  blocked: "Нужно разрешение",
  completed: "Готово",
  failed: "Ошибка",
  cancelled: "Отменено"
};
const decisions = {
  plan: "Подтвердите план ниже, чтобы начать создание файлов.",
  permission: "Сохранение результата ожидает разрешения проекта.",
  clarification: "Сравнение ожидает недостающие материалы.",
  resume: "Сохранён checkpoint. Продолжите работу ниже.",
  recovery:
    "Последний запрос имеет неопределённый результат. Автоматического повтора нет; сохранённые этапы доступны."
};

const phases = {
  queue: "Очередь",
  model: "Вызов модели",
  review: "Проверка",
  save: "Сохранение",
  wait: "Ожидание решения",
  pause: "Пауза"
};
export function WorkManagerProgress({
  projectId,
  workId,
  version,
  goal,
  compact = false
}: {
  projectId: string;
  workId: string;
  version: number;
  goal?: string | undefined;
  compact?: boolean;
}) {
  const [state, setState] = useState<{ key: string; revision: number; detail: Detail } | null>(
    null
  );
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const key = projectId + "/" + workId;
  const base = "/api/v1/projects/" + encodeURIComponent(projectId);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let retryDelay = 2000;
    const visible = () => document.visibilityState !== "hidden";
    const refresh = async () => {
      if (reading || controller.signal.aborted || !visible()) return;
      clearTimeout(timer);
      reading = true;
      let retry = false;
      try {
        const response = await fetch(base + "/work/" + encodeURIComponent(workId) + "/runtime", {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
        });
        if ([401, 403, 404, 410].includes(response.status) && !controller.signal.aborted) {
          setState((current) => (current?.key === key ? null : current));
          setError({ key, text: "Состояние задачи недоступно." });
          return;
        }
        if (!response.ok) throw new Error("Состояние этапов временно недоступно");
        const detail = (await response.json()) as Detail;
        if (controller.signal.aborted) return;
        const evidence = computeWorkEvidence(workId, detail.checkpoints);
        const revision = detail.version ?? evidence?.latest.version ?? version;
        if (
          detail.progress.work_id !== workId ||
          !Number.isSafeInteger(revision) ||
          revision < version ||
          detail.checkpoints.some((point) => point.work_id !== workId)
        )
          throw new Error("Несовпадение версии задачи");
        setState((current) =>
          current?.key === key && current.revision > revision ? current : { key, revision, detail }
        );
        setError(null);
        retryDelay = 2000;
      } catch {
        if (!controller.signal.aborted) {
          setError({
            key,
            text: "Не удалось обновить этапы. Сохранённые данные могут быть устаревшими."
          });
          retry = true;
        }
      } finally {
        reading = false;
        if (retry && !controller.signal.aborted && visible()) {
          timer = setTimeout(() => void refresh(), retryDelay);
          retryDelay = Math.min(30000, retryDelay * 2);
        }
      }
    };
    // Accepted versions drive successful reads through the parent. Resume a
    // visible view immediately, and retry failures without polling stable data.
    const wake = () => {
      if (!visible()) clearTimeout(timer);
      else void refresh();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("online", wake);
    };
  }, [base, key, workId, version]);
  const detail = state?.key === key ? state.detail : null;
  const evidence = detail && computeWorkEvidence(workId, detail.checkpoints);
  return (
    <section className={styles.panel} aria-label="Прогресс Work">
      <h3>План и результат</h3>
      {goal && (
        <details>
          <summary>Текущая цель</summary>
          <p>{goal}</p>
        </details>
      )}
      {error?.key === key && <SystemMessage>{error.text}</SystemMessage>}
      {!detail ? (
        <p>Загружаем этапы…</p>
      ) : (
        <>
          <p role="status">
            Завершено этапов: {detail.progress.completed} / {detail.progress.total}
          </p>
          <progress
            aria-label="Выполнение этапов"
            value={detail.progress.completed}
            max={detail.progress.total}
          />
          {detail.progress.waiting_decision && <p>{decisions[detail.progress.waiting_decision]}</p>}
          <AgentPipeline
            steps={detail.progress.tasks.map((task) => ({
              id: task.task_id,
              title: task.title,
              status: task.status,
              detail: task.depends_on.length
                ? "После: " +
                  task.depends_on
                    .map((id) => detail.progress.tasks.find((t) => t.task_id === id)?.title ?? id)
                    .join(", ")
                : undefined
            }))}
          />
          {detail.artifacts.length > 0 && (
            <>
              <strong>Версии результата</strong>
              <ul className={styles.artifacts}>
                {detail.artifacts.map((a) => (
                  <li key={a.id}>
                    {a.published && detail.progress.completed === detail.progress.total ? (
                      <a
                        download
                        href={base + "/work-artifacts/" + encodeURIComponent(a.id) + "/download"}
                      >
                        {a.name} · версия {a.version}
                      </a>
                    ) : (
                      <span>
                        {a.name} · версия {a.version} · черновик
                      </span>
                    )}
                    <small className={styles.checkpoint}>
                      {" "}
                      · {a.bytes} байт · SHA-256 {a.sha256.slice(0, 12)}
                    </small>
                  </li>
                ))}
              </ul>
            </>
          )}
          <details open={compact ? undefined : true}>
            <summary>История и параметры выполнения</summary>{" "}
            {evidence && (
              <div aria-label="Измеренные фазы Work">
                <p>
                  Фаза:{" "}
                  {evidence.current
                    ? phases[evidence.current]
                    : workStatusLabels[evidence.latest.status]}
                </p>
                {evidence.samples.size > 0 && (
                  <ul>
                    {[...evidence.samples].map(([phase, duration]) => (
                      <li key={phase}>
                        {phases[phase]}: {duration === 0 ? "0 мс" : formatDuration(duration)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <p className={styles.checkpoint}>
              Память при принятии: {detail.memory.included} записей
              {detail.memory.omitted ? `; не вошло в лимит: ${detail.memory.omitted}` : ""}. Команда
              «Забыть» исключает запись из следующих запросов.
            </p>
            <details>
              <summary>Точки сохранения и история восстановления</summary>
              <ul>
                {detail.checkpoints.map((c) => (
                  <li key={c.version} className={styles.checkpoint}>
                    Версия {c.version} · {stageLabels[c.stage]} · {workStatusLabels[c.status]} ·{" "}
                    {new Date(c.at).toLocaleString("ru-RU")}
                    {c.inflight_run_id ? " · запрос не завершён" : ""}
                  </li>
                ))}
              </ul>
            </details>
          </details>{" "}
        </>
      )}
    </section>
  );
}
