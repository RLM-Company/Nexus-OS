"use client";

import { useEffect, useState } from "react";
import type { WorkDag, WorkDagNode } from "@cosmora/contracts";

export function StarsStepDetails({
  project,
  graph,
  nodeId,
  version
}: {
  project: string;
  graph: string;
  nodeId: string;
  version: number;
}) {
  const [detail, setDetail] = useState<{ node: WorkDagNode; version: number } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(
      `/api/v1/projects/${encodeURIComponent(project)}/work-dags/${encodeURIComponent(graph)}`,
      {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
      }
    )
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const plan = (await response.json()) as WorkDag;
        const node = plan.nodes.find((entry) => entry.id === nodeId);
        if (plan.id !== graph || plan.project_id !== project || plan.version < version || !node)
          throw new Error();
        if (!controller.signal.aborted) {
          setDetail({ node, version: plan.version });
          setError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setDetail(null);
          setError(true);
        }
      });
    return () => controller.abort();
  }, [project, graph, nodeId, version]);

  if (error)
    return <p role="status">Подробности шага недоступны. Работу можно открыть в Koswork.</p>;
  if (!detail || detail.version < version || detail.node.id !== nodeId) return null;
  const { node } = detail;
  const attempt = node.attempts.at(-1);
  const measurement = node.result?.timing;
  const modelTime =
    attempt && measurement?.work_id === attempt.work_id && measurement.attempt === attempt.number
      ? measurement.model_ms
      : undefined;

  return (
    <>
      <p>{node.goal}</p>
      {node.result?.plan_summary && <p>План · {node.result.plan_summary}</p>}
      {node.result?.review && (
        <p>
          Проверка · {node.result.review.verdict} · {node.result.review.reason}
        </p>
      )}
      {attempt && Number.isFinite(Date.parse(attempt.started_at)) && (
        <p>
          Начало попытки ·{" "}
          <time dateTime={attempt.started_at}>
            {new Date(attempt.started_at).toLocaleString("ru-RU")}
          </time>
        </p>
      )}
      {typeof modelTime === "number" && Number.isFinite(modelTime) && modelTime >= 0 && (
        <p>
          Записанное время модели ·{" "}
          {(modelTime / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} с
        </p>
      )}
      {node.artifacts.length > 0 && (
        <ul aria-label="Версии файлов результата">
          {node.artifacts.map((file) => (
            <li key={file.id}>
              {file.name} · версия {file.version} · <code>{file.sha256}</code>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
