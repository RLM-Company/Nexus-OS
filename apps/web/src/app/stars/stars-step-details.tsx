"use client";

import { useEffect, useState } from "react";
import type { WorkDag } from "@cosmora/contracts";
import { useProposalInbox } from "../custom-integrations/[projectId]/proposal-inbox";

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
  const [plan, setPlan] = useState<WorkDag | null>(null);
  const [retry, setRetry] = useState(0);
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
          setPlan(plan);
          setError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setPlan(null);
          setError(true);
        }
      });
    return () => controller.abort();
  }, [project, graph, nodeId, version, retry]);

  const node =
    plan?.project_id === project && plan.id === graph && plan.version >= version
      ? plan.nodes.find((entry) => entry.id === nodeId)
      : undefined;
  const attempt = node?.attempts.at(-1);
  // The plan read can be ahead of the map while mission polling catches up.
  const workId =
    plan?.version === version &&
    node?.status === "completed" &&
    node.result?.review?.verdict === "PASS"
      ? attempt?.work_id
      : undefined;
  const proposalCards = useProposalInbox(
    project,
    "stars",
    workId ? JSON.stringify([graph, version, nodeId, workId]) : null
  );

  if (error)
    return (
      <>
        <p role="status">Подробности шага недоступны.</p>
        <button type="button" onClick={() => setRetry((current) => current + 1)}>
          Повторить чтение шага
        </button>
      </>
    );
  if (!plan || !node) return null;
  const sources = new Map(
    plan.nodes.flatMap((source) =>
      source.artifacts
        .filter((file) => file.published)
        .map((file) => [file.id, { file, source }] as const)
    )
  );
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
      {proposalCards(workId)}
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
      {!!attempt?.source_artifact_ids.length && (
        <section>
          <h4>Файлы из предыдущих шагов в попытке {attempt.number}</h4>
          <ul aria-label="Источники попытки">
            {attempt.source_artifact_ids.map((id) => {
              const evidence = sources.get(id);
              return (
                <li key={id}>
                  {evidence ? (
                    <>
                      {evidence.source.title} · {evidence.file.name} · версия{" "}
                      {evidence.file.version} · <code>{evidence.file.sha256}</code>
                    </>
                  ) : (
                    <>Метаданные источника недоступны · {id}</>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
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
