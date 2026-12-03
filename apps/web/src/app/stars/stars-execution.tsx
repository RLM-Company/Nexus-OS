"use client";

import Link from "next/link";
import { useState } from "react";
import { StarsStepDetails } from "./stars-step-details";
import { StarsMap, starsStatus } from "./stars-map";
import type {
  AgentInstance,
  PlanAgentTeamResponse,
  ConfirmAgentTeamResponse
} from "@cosmora/contracts";

export type MissionExecution = {
  execution?: { project_id: string; graph_id: string; manager_node_id: string };
  execution_acceptance?: { graph_version: number; sha256: string; accepted_at: string };
  runtime?: {
    status: string;
    version: number;
    reason: string | null;
    nodes: {
      id: string;
      title: string;
      depends_on?: string[];
      status: string;
      artifact_count: number;
      instance_id: string | null;
      attempts: number;
    }[];
  } | null;
};

async function post<T>(path: string, payload: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify(payload)
  });
  if (response.ok) return response.json() as Promise<T>;
  const error = (await response.json().catch(() => null)) as {
    message?: string;
    error?: string;
  } | null;
  throw new Error(error?.message ?? error?.error ?? "REQUEST_FAILED");
}

export function StarsExecution<Mission extends MissionExecution>({
  mission,
  projectDraft,
  selected,
  onSelect,
  onBound
}: {
  mission: Mission & { id: string; team_scope: string; version: number; stage: string };
  projectDraft: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
  onBound: (mission: Mission) => void;
}) {
  const [items, setItems] = useState<AgentInstance[]>([]);
  const [manager, setManager] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const projectId = mission.execution?.project_id ?? mission.team_scope;
  const project = encodeURIComponent(projectId);
  const team = `/api/v1/projects/${project}/agent-studio/teams`;

  const prepare = async () => {
    setPending(true);
    setNotice("");
    try {
      const plan = await post<PlanAgentTeamResponse>(team + "/plan", {});
      setItems(plan.items);
      if (plan.items.length < 3)
        setNotice(
          "В Agent Studio нужны действующие описания менеджера и как минимум двух исполнителей."
        );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось получить состав");
    } finally {
      setPending(false);
    }
  };

  const connect = async () => {
    setPending(true);
    setNotice("");
    try {
      const { composition_id } = await post<ConfirmAgentTeamResponse>(team + "/confirm", {
        instance_ids: items.map(({ instance_id }) => instance_id)
      });
      onBound(
        await post<Mission>(`/api/v1/stars/missions/${encodeURIComponent(mission.id)}/execution`, {
          expected_version: mission.version,
          composition_id,
          manager_instance_id: manager
        })
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось связать команду");
    } finally {
      setPending(false);
    }
  };

  const updateRun = async (operation: "cancel" | "replace" | "accept", payload: unknown) => {
    if (pending) return;
    setPending(true);
    setNotice("");
    try {
      onBound(
        await post<Mission>(
          `/api/v1/stars/missions/${encodeURIComponent(mission.id)}/execution/${operation}`,
          payload
        )
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось изменить план");
    } finally {
      setPending(false);
    }
  };

  const launch = async (version: number, graphId: string, count: number) => {
    const max = count * 3;
    if (
      pending ||
      !window.confirm(`Запустить план v${version} «${mission.id}»? До ${max} запросов модели.`)
    )
      return;
    setPending(true);
    setNotice("");
    try {
      await post(`/api/v1/projects/${project}/work-dags/${encodeURIComponent(graphId)}/control`, {
        version,
        action: "run_plan",
        max_model_requests: max,
        acknowledge_cost: true
      });
    } catch {
      setNotice("Запуск не подтверждён. Сверьте состояние плана перед повтором.");
    } finally {
      try {
        const response = await fetch(`/api/v1/stars/missions/${encodeURIComponent(mission.id)}`, {
          cache: "no-store",
          signal: AbortSignal.timeout(8000)
        });
        if (response.ok) onBound((await response.json()) as Mission);
      } catch {
        // The mission polling channel will reconcile a lost read independently.
      }
      setPending(false);
    }
  };

  if (mission.execution) {
    const graphId = mission.execution.graph_id;
    const graph = encodeURIComponent(graphId);
    const finished = mission.runtime?.status === "completed";
    const runtime = mission.runtime;
    const node = runtime?.nodes.find((item) => item.id === selected);
    return (
      <section aria-label="Исполнение миссии">
        <h2>Исполнение в Koswork</h2>
        {runtime ? (
          <>
            <p role="status">
              {starsStatus(runtime.status)}
              {runtime.reason ? ` · ${runtime.reason}` : ""}
            </p>
            <StarsMap
              agents={runtime.nodes.map((item) => ({
                id: item.id,
                title: item.title,
                status: item.status,
                role: item.id === mission.execution?.manager_node_id ? "manager" : "executor"
              }))}
              dependencies={Object.fromEntries(
                runtime.nodes.map((item) => [item.id, item.depends_on ?? []])
              )}
              selected={selected}
              onSelect={onSelect}
            >
              {node && (
                <>
                  <StarsStepDetails
                    key={node.id}
                    project={projectId}
                    graph={graphId}
                    nodeId={node.id}
                    version={runtime.version}
                  />
                  <p>
                    Попытки · {node.attempts} · Файлы · {node.artifact_count}
                  </p>
                  {node.instance_id && <p>Экземпляр · {node.instance_id}</p>}
                  {node.artifact_count > 0 && (
                    <a
                      href={`/api/v1/projects/${project}/work-dags/${graph}/results.zip?node_id=${encodeURIComponent(node.id)}`}
                    >
                      Скачать файлы выбранного шага
                    </a>
                  )}
                  {node.status === "failed" &&
                    node.instance_id &&
                    node.id !== mission.execution.manager_node_id && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          if (
                            window.confirm(
                              `Заменить исполнителя шага «${node.title}»? План v${runtime.version}. Повторный запуск подтверждается в Koswork.`
                            )
                          )
                            void updateRun("replace", {
                              node_id: node.id,
                              expected_instance_id: node.instance_id
                            });
                        }}
                      >
                        Заменить исполнителя
                      </button>
                    )}
                </>
              )}
            </StarsMap>
            {runtime.status === "awaiting_owner_run" && runtime.nodes.length > 0 && (
              <button
                type="button"
                disabled={pending}
                onClick={() => void launch(runtime.version, graphId, runtime.nodes.length)}
              >
                Запустить план команды
              </button>
            )}
            <Link href={`/?project=${project}&view=plan&plan=${graph}`}>
              Открыть план в Koswork
            </Link>
            {runtime.nodes.some(({ status }) =>
              ["blocked", "pending", "running"].includes(status)
            ) && (
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  if (
                    window.confirm(
                      `Отменить незавершённые шаги «${mission.id}» в плане v${runtime.version}?`
                    )
                  )
                    void updateRun("cancel", { expected_version: runtime.version });
                }}
              >
                Отменить выполнение миссии
              </button>
            )}
            {finished && (
              <>
                <p>
                  <a href={`/api/v1/projects/${project}/work-dags/${graph}/results.zip`}>
                    Скачать проверенные файлы ZIP
                  </a>
                </p>
                {mission.execution_acceptance ? (
                  <p role="status">
                    Итог принят · версия {mission.execution_acceptance.graph_version} · SHA-256{" "}
                    {mission.execution_acceptance.sha256}
                  </p>
                ) : (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => void updateRun("accept", { expected_version: runtime.version })}
                  >
                    Принять результат команды
                  </button>
                )}
              </>
            )}
          </>
        ) : (
          <p>План недоступен.</p>
        )}
        {notice && <p role="status">{notice}</p>}
      </section>
    );
  }

  if (mission.stage !== "working") return null;
  if (projectDraft)
    return (
      <p role="status">
        Работа команды доступна после активации проекта.{" "}
        <Link href={`/?project=${project}`}>Открыть проект в Kosmora</Link>
      </p>
    );
  return (
    <section aria-label="Команда из Agent Studio">
      <button type="button" onClick={() => void prepare()} disabled={pending}>
        Подготовить состав Agent Studio
      </button>
      {items.length >= 3 && (
        <>
          <label>
            Менеджер команды
            <select
              value={manager}
              onChange={(event) => setManager(event.target.value)}
              disabled={pending}
            >
              <option value="">Выберите менеджера</option>
              {items.map((item) => (
                <option key={item.instance_id} value={item.instance_id}>
                  {item.blueprint.task_contract.slice(0, 100)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => void connect()} disabled={!manager || pending}>
            Подтвердить состав и подготовить план
          </button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
