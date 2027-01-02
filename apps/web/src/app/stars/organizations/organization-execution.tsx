"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { OrganizationTaskPlanView, StarsOrganization, WorkDag } from "@cosmora/contracts";
import { MemberRequestError, membershipRequest } from "./organization-members";
import { statuses } from "./organization-task-status";
import styles from "./organization.module.css";
import { OrganizationAdvancedExecution } from "./organization-advanced-execution";
import { useProposalInbox } from "../../custom-integrations/[projectId]/proposal-inbox";

type ProjectChoice = { id: string; title: string };
const enc = encodeURIComponent;
export function OrganizationExecution({
  organization,
  plan,
  disabled
}: {
  organization: StarsOrganization;
  plan: OrganizationTaskPlanView;
  disabled: boolean;
}) {
  const [projects, setProjects] = useState<ProjectChoice[]>([]);
  const [project, setProject] = useState("");
  const [graphs, setGraphs] = useState<WorkDag[]>([]);
  const [graphId, setGraphId] = useState("");
  const [nodeIds, setNodeIds] = useState<string[]>([]);
  const [parallel, setParallel] = useState(2);
  const [minutes, setMinutes] = useState(15);
  const [cost, setCost] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [receipt, setReceipt] = useState("");
  const [stale, setStale] = useState(false);
  const life = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const current = graphs.find((g) => g.id === graphId);
  const batch = current?.organization_parallel;
  const resumable =
    batch?.status === "paused" &&
    (batch.reason === "RESTART_REQUIRES_RESUME" ||
      batch.reason === "OWNER_PAUSED" ||
      batch.reason === "PARALLEL_TASK_FAILED");
  const failed =
    resumable && current?.nodes.some((n) => batch.node_ids.includes(n.id) && n.status === "failed");
  const proposalCards = useProposalInbox(
    current?.project_id,
    "stars",
    current ? current.id + "/" + current.version : null
  );
  const endpoint =
    "/api/v1/stars/organizations/" + enc(organization.team_scope) + "/task-plans/" + enc(plan.id);
  const graphUrl = (p: string) => "/api/v1/projects/" + enc(p) + "/work-dags";
  const valid = (g: WorkDag, p: string) =>
    g.project_id === p &&
    g.organization_stage?.team_scope === organization.team_scope &&
    g.organization_stage.organization_version === organization.version &&
    g.organization_stage.plan_id === plan.id &&
    g.organization_stage.plan_version === plan.version &&
    !g.archived_at;
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    return () => controller.abort();
  }, []);
  const run = async (fn: (signal: AbortSignal) => Promise<void>, mutation = false) => {
    const signal = life.current?.signal;
    if (!signal || signal.aborted || lock.current || (mutation && disabled)) return;
    lock.current = true;
    setBusy(true);
    setIssue("");
    setReceipt("");
    if (mutation) {
      setCost(false);
      setSharing(false);
    }
    try {
      await fn(signal);
    } catch (error) {
      if (!signal.aborted) {
        setGraphs([]);
        setGraphId("");
        setNodeIds([]);
        setStale(true);
        if (error instanceof MemberRequestError && [401, 403, 410, 423].includes(error.status)) {
          setProjects([]);
          setProject("");
          setIssue("Доступ недоступен. Обновите организацию.");
        } else {
          setIssue("Операция не подтверждена. Обновите состояние, не повторяйте запуск вслепую.");
        }
      }
    } finally {
      lock.current = false;
      if (!signal.aborted) setBusy(false);
    }
  };
  const loadGraphs = async (signal: AbortSignal, p: string, preferred?: string) => {
    const response = await membershipRequest<{ items: WorkDag[] }>(graphUrl(p), signal);
    const matches = response.items.filter((g) => valid(g, p));
    if (signal.aborted) return;
    setGraphs(matches);
    setGraphId(matches.find((g) => g.id === preferred)?.id ?? matches[0]?.id ?? "");
    setNodeIds([]);
    setStale(false);
  };
  const stage = () => {
    if (!project || disabled || stale) return;
    void run(async (signal) => {
      const result = await membershipRequest<{ graph_id: string; project_id: string }>(
        endpoint + "/stage",
        signal,
        "POST",
        {
          project_id: project,
          expected_plan_version: plan.version,
          expected_organization_version: organization.version,
          confirm: true
        }
      );
      if (result.project_id !== project) throw Error("PROJECT_MISMATCH");
      await loadGraphs(signal, project, result.graph_id);
      if (!signal.aborted) setReceipt("Граф подготовлен. Модель не запущена.");
    }, true);
  };
  const act = (kind: "dispatch" | "parallel" | "stop" | "resume" | "pause") => {
    if (!current || disabled || stale || (kind !== "stop" && kind !== "pause" && !cost)) return;
    if (kind === "dispatch" && nodeIds.length !== 1) return;
    if (kind === "parallel" && (!sharing || !nodeIds.length || nodeIds.length > 16)) return;
    if (
      kind === "resume" &&
      (!sharing || !resumable || !(Date.parse(batch.expires_at) > Date.now()))
    ) {
      setIssue("Продолжение недоступно. Проверьте срок разрешения и обновите графы.");
      resetConfirmations();
      return;
    }
    const captured = current;
    const common = {
      project_id: project,
      graph_id: captured.id,
      expected_graph_version: captured.version,
      expected_plan_version: plan.version,
      expected_organization_version: organization.version,
      confirm: true,
      acknowledge_cost: true
    };
    void run(async (signal) => {
      // Refresh immediately before mutation; changed state requires a fresh
      // owner confirmation, not automatic retry against a new graph version.
      const fresh = await membershipRequest<WorkDag>(
        graphUrl(project) + "/" + enc(captured.id),
        signal
      );
      if (!valid(fresh, project) || fresh.version !== captured.version) throw Error("STALE_GRAPH");
      const suffix = {
        dispatch: "/dispatch",
        parallel: "/run-parallel",
        stop: "/stop-parallel",
        resume: "/resume-parallel",
        pause: "/pause-parallel"
      }[kind];
      const body =
        kind === "dispatch"
          ? { ...common, node_id: nodeIds[0] }
          : kind === "parallel"
            ? {
                ...common,
                node_ids: nodeIds,
                max_parallel: parallel,
                wait_minutes: minutes,
                acknowledge_dependency_sharing: true
              }
            : kind === "resume"
              ? { ...common, acknowledge_dependency_sharing: true }
              : { graph_id: captured.id, expected_graph_version: captured.version };
      const result = await membershipRequest<{
        graph_id: string;
        work_id?: string;
        status?: string;
      }>(endpoint + suffix, signal, "POST", body);
      if (result.graph_id !== captured.id) throw Error("GRAPH_MISMATCH");
      await loadGraphs(signal, project, captured.id);
      if (!signal.aborted)
        setReceipt(
          {
            dispatch:
              "Сервер принял Work: " + (result.work_id ?? "") + " · " + (result.status ?? ""),
            parallel: "Сервер зарегистрировал параллельный допуск.",
            resume: "Сервер подтвердил продолжение плана.",
            pause: "Очередь приостановлена. Начатые задачи могут завершиться.",
            stop: "Сервер подтвердил остановку допуска."
          }[kind]
        );
    }, true);
  };
  const resetConfirmations = () => {
    setCost(false);
    setSharing(false);
  };
  return (
    <details className={styles.panel}>
      <summary>Исполнение Work DAG</summary>
      <p className={styles.muted}>
        Подготовка графа не расходует модельные запросы. Запуск и параллельный допуск требуют
        отдельного подтверждения. Сервер проверяет полномочия, зависимости и ресурсы.
      </p>
      <fieldset className={styles.form} disabled={busy}>
        <button
          type="button"
          onClick={() =>
            void run(async (signal) => {
              const result = await membershipRequest<{ items: ProjectChoice[] }>(
                "/api/v1/projects",
                signal
              );
              if (!signal.aborted) {
                setProjects(result.items);
                setProject("");
                setGraphs([]);
                setGraphId("");
                setNodeIds([]);
                setStale(false);
                resetConfirmations();
              }
            })
          }
        >
          Загрузить проекты
        </button>
        <label>
          Проект исполнения
          <select
            value={project}
            onChange={(e) => {
              const p = e.target.value;
              setProject(p);
              setGraphs([]);
              setGraphId("");
              setNodeIds([]);
              resetConfirmations();
              if (p) void run((signal) => loadGraphs(signal, p));
            }}
          >
            <option value="">Выберите проект</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
        <div className={styles.bar}>
          <button
            type="button"
            disabled={!project}
            onClick={() => {
              resetConfirmations();
              void run((signal) => loadGraphs(signal, project, graphId));
            }}
          >
            Обновить графы
          </button>
          <button
            type="button"
            disabled={!project || disabled || stale || !!current}
            onClick={stage}
          >
            Подготовить граф
          </button>
        </div>
        {graphs.length > 0 && (
          <label>
            Граф
            <select
              value={graphId}
              onChange={(e) => {
                setGraphId(e.target.value);
                setNodeIds([]);
                resetConfirmations();
              }}
            >
              {graphs.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title} · v{g.version}
                </option>
              ))}
            </select>
          </label>
        )}
        {current && (
          <>
            <p>
              Граф{" "}
              {current.mode === "active"
                ? "активен"
                : current.mode === "paused"
                  ? "приостановлен"
                  : "отменён"}{" "}
              · Версия {current.version}
            </p>
            {current.nodes.map((n) => (
              <div key={n.id}>
                <label>
                  <span>
                    <input
                      type="checkbox"
                      checked={batch ? batch.node_ids.includes(n.id) : nodeIds.includes(n.id)}
                      disabled={
                        disabled ||
                        !!batch ||
                        !["pending", "blocked"].includes(n.status) ||
                        n.attempts.length > 0
                      }
                      onChange={(e) => {
                        setNodeIds((ids) =>
                          e.target.checked ? [...ids, n.id] : ids.filter((id) => id !== n.id)
                        );
                        resetConfirmations();
                      }}
                    />
                    {n.title} ·{" "}
                    {resumable &&
                    batch.node_ids.includes(n.id) &&
                    (!n.attempts.length || n.blocked_reason === "EXECUTOR_QUEUE")
                      ? "Ожидает подтверждения"
                      : statuses[n.status]}
                  </span>
                  {n.blocked_reason &&
                    !(
                      resumable &&
                      ["ORGANIZATION_PARALLEL_PAUSED", "EXECUTOR_QUEUE"].includes(n.blocked_reason)
                    ) && (
                      <small>
                        {n.blocked_reason === "ORGANIZATION_REPLACEMENT_MATERIALS_UNAVAILABLE"
                          ? "Запуск заблокирован. Выбранные сообщения или вложения недоступны."
                          : n.blocked_reason}
                      </small>
                    )}
                  {n.attempts.at(-1) && <small>Work: {n.attempts.at(-1)!.work_id}</small>}
                  {n.result?.review && (
                    <small>
                      Критик: {n.result.review.verdict} · {n.result.review.reason}
                    </small>
                  )}
                </label>
                {n.status === "completed" &&
                  n.result?.review?.verdict === "PASS" &&
                  proposalCards(n.attempts.at(-1)?.work_id)}
                {n.status === "completed" &&
                  n.result?.review?.verdict === "PASS" &&
                  n.artifacts.some(
                    (artifact) => artifact.published && artifact.name.endsWith(".json")
                  ) &&
                  n.attempts.at(-1) && (
                    <Link
                      href={`/presentations?work_project=${enc(current.project_id)}&work_id=${enc(n.attempts.at(-1)!.work_id)}`}
                    >
                      Проверить артефакт в Presentations
                    </Link>
                  )}
                {n.status === "completed" &&
                  n.result?.review?.verdict === "PASS" &&
                  n.artifacts
                    .filter((artifact) => artifact.published && /\.(txt|md)$/i.test(artifact.name))
                    .map((artifact) => (
                      <Link
                        key={artifact.id}
                        href={`/?surface=images&work_project=${enc(current.project_id)}&work_id=${enc(artifact.work_id)}&artifact_id=${enc(artifact.id)}&version=${artifact.version}&sha256=${enc(artifact.sha256)}`}
                      >
                        Открыть бриф в Image Studio · {artifact.name}
                      </Link>
                    ))}
              </div>
            ))}
            {resumable ? (
              <div role="status">
                <strong>
                  {failed
                    ? "Задача не прошла проверку"
                    : batch.reason === "PARALLEL_TASK_FAILED"
                      ? "Замена назначена"
                      : batch.reason === "OWNER_PAUSED"
                        ? "Запуск следующих задач приостановлен"
                        : "План приостановлен после перезапуска"}
                </strong>
                {failed && (
                  <p>
                    Откройте «Расширенное управление задачами и качеством» и выберите «Замена
                    исполнителя». Если доступен другой исполнитель, укажите причину и подтвердите
                    замену. Запуск нужно подтвердить отдельно.
                  </p>
                )}
                {batch.reason === "OWNER_PAUSED" && (
                  <p>Дождитесь завершения начатых задач и обновите графы перед продолжением.</p>
                )}
                <p>
                  План продолжится с незавершённых задач. Готовые результаты сохранятся. Если исход
                  начатой работы неизвестен, сервер отклонит продолжение.
                </p>
                <p>
                  Одновременно до {batch.max_parallel} задач. Разрешение действует до{" "}
                  {new Date(batch.expires_at).toLocaleString("ru-RU")}.
                </p>
              </div>
            ) : (
              current.organization_parallel && (
                <p>
                  Параллельное исполнение:{" "}
                  {
                    {
                      running: "идёт",
                      paused: "приостановлено",
                      stopped: "остановлено",
                      completed: "завершено"
                    }[current.organization_parallel.status]
                  }
                  {current.organization_parallel.reason
                    ? " · " + current.organization_parallel.reason
                    : ""}
                </p>
              )
            )}
            {(!batch || (resumable && !failed)) && (
              <>
                <label>
                  <span>
                    <input
                      type="checkbox"
                      checked={cost}
                      disabled={disabled}
                      onChange={(e) => setCost(e.target.checked)}
                    />{" "}
                    Подтверждаю расход модельных запросов
                  </span>
                </label>
                {!batch && (
                  <>
                    <button
                      type="button"
                      disabled={
                        disabled ||
                        stale ||
                        !cost ||
                        nodeIds.length !== 1 ||
                        current.mode !== "active"
                      }
                      onClick={() => act("dispatch")}
                    >
                      Запустить выбранную задачу
                    </button>
                    <label>
                      Одновременных задач
                      <select
                        value={parallel}
                        onChange={(e) => {
                          setParallel(Number(e.target.value));
                          resetConfirmations();
                        }}
                      >
                        {[1, 2, 3, 4].map((n) => (
                          <option key={n}>{n}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Срок допуска
                      <select
                        value={minutes}
                        onChange={(e) => {
                          setMinutes(Number(e.target.value));
                          resetConfirmations();
                        }}
                      >
                        {[5, 15, 30, 60].map((n) => (
                          <option key={n} value={n}>
                            {n} мин.
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                <label>
                  <span>
                    <input
                      type="checkbox"
                      checked={sharing}
                      disabled={disabled}
                      onChange={(e) => setSharing(e.target.checked)}
                    />{" "}
                    Разрешаю передачу проверенных результатов зависимостей
                  </span>
                </label>
              </>
            )}
            <div className={styles.bar}>
              {batch?.status === "running" && (
                <button type="button" disabled={disabled || stale} onClick={() => act("pause")}>
                  Приостановить очередь
                </button>
              )}
              {resumable && !failed && (
                <button
                  type="button"
                  disabled={disabled || stale || !cost || !sharing || current.mode !== "active"}
                  onClick={() => act("resume")}
                >
                  Продолжить параллельное исполнение
                </button>
              )}
              {!batch && (
                <button
                  type="button"
                  disabled={
                    disabled ||
                    stale ||
                    !cost ||
                    !sharing ||
                    !nodeIds.length ||
                    nodeIds.length > 16 ||
                    current.mode !== "active"
                  }
                  onClick={() => act("parallel")}
                >
                  Разрешить параллельный запуск
                </button>
              )}
              <button
                type="button"
                disabled={
                  disabled ||
                  stale ||
                  !["running", "paused"].includes(current.organization_parallel?.status ?? "")
                }
                onClick={() => act("stop")}
              >
                Остановить параллельное исполнение
              </button>
            </div>
          </>
        )}
      </fieldset>
      {current && (
        <OrganizationAdvancedExecution
          key={current.id + ":" + current.version}
          graph={current}
          organization={organization}
          plan={plan}
          disabled={disabled || busy || stale}
          run={run}
          refresh={async (signal) => loadGraphs(signal, project, current.id)}
          notify={setReceipt}
        />
      )}
      {issue && (
        <p role="alert" className={styles.notice}>
          {issue}
        </p>
      )}
      {receipt && (
        <p role="status" className={styles.notice}>
          {receipt}
        </p>
      )}
    </details>
  );
}
