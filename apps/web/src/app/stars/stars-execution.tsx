"use client";

import Link from "next/link";
import styles from "./stars.module.css";
import { useRef, useState } from "react";
import { ConflictDraftContext } from "../custom-integrations/[projectId]/execution";
import { VoiceComposer } from "../voice/voice-composer";
import { StarsStepDetails } from "./stars-step-details";
import { StarsNodeMessages, type StarsNodeMessage } from "./stars-node-messages";
import { StarsMap, starsStatus } from "./stars-map";
import type {
  StarsWorkFiles,
  AgentInstance,
  PlanAgentTeamResponse,
  ConfirmAgentTeamResponse
} from "@cosmora/contracts";

export type MissionExecution = {
  automation_source?: { files?: StarsWorkFiles; goal: string };
  replacement_history?: { node_id: string; attempt: number }[];
  order_review_sha256?: string;
  author_id?: string;
  project_role?: "viewer" | "editor";
  project_sharing?: { enabled: boolean };
  node_messages?: StarsNodeMessage[];
  execution?: { project_id: string; graph_id: string; manager_node_id: string };
  work_continuation?: {
    graph_id: string;
    goal: string;
    steps?: string[];
    auto_repair?: boolean;
    sha256: string;
  };
  execution_acceptance?: {
    graph_version: number;
    sha256: string;
    accepted_at: string;
    accepted_by?: string;
  };
  execution_status?: {
    graph_id: string;
    project_id: string;
    status: string;
    version: number | null;
    result_blocker?: "archived" | "cancelled" | "paused";
    reason: string | null;
    nodes: {
      id: string;
      title: string;
      status: string;
      depends_on: string[];
      assignee: { role: string; agent_id: string | null; instance_id: string | null } | null;
      attempt: { number: number } | null;
      files: { id: string; name: string; sha256: string; version: number }[];
      goal?: string;
      reason?: string | null;
      review?: { verdict: string; reason: string } | null;
    }[];
  };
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
  mission: Mission & {
    goal: string;
    id: string;
    team_scope: string;
    version: number;
    stage: string;
  };
  projectDraft: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
  onBound: (mission: Mission) => void;
}) {
  const [items, setItems] = useState<AgentInstance[]>([]);
  const [manager, setManager] = useState("");
  const [pricing, setPricing] = useState("");
  const [stock, setStock] = useState("");
  const [approved, setApproved] = useState("");
  const files =
    mission.automation_source?.goal === mission.goal ? mission.automation_source?.files : undefined;
  const order = Boolean(mission.order_review_sha256);
  const selectedIds = order ? [manager, pricing, stock] : items.map((item) => item.instance_id);
  const canBind =
    !!manager &&
    new Set(selectedIds).size === selectedIds.length &&
    selectedIds.every((id) => items.some((item) => item.instance_id === id));
  const consentKey = JSON.stringify([
    mission.id,
    mission.version,
    files?.sha256,
    manager,
    selectedIds
  ]);
  const [steps, setSteps] = useState<string[]>([]);
  const [repair, setRepair] = useState(false);
  const limit = 3 * (1 + steps.length + Number(repair));
  const [nextGoal, setNextGoal] = useState("");
  const nextGoalField = useRef<HTMLTextAreaElement>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const runtime = mission.execution_status;
  const isOwner = !mission.project_role;
  const missionPath = `/api/v1/stars/missions/${encodeURIComponent(mission.id)}`;
  const projectId = runtime?.project_id ?? mission.team_scope;
  const project = encodeURIComponent(projectId);
  const team = `/api/v1/projects/${project}/agent-studio/teams`;

  const prepare = async () => {
    setApproved("");
    setItems([]);
    setManager("");
    setPricing("");
    setStock("");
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
    if (!canBind || pending) return;
    setPending(true);
    setNotice("");
    try {
      const { composition_id } = await post<ConfirmAgentTeamResponse>(team + "/confirm", {
        instance_ids: selectedIds
      });
      onBound(
        await post<Mission>(missionPath + "/execution", {
          expected_version: mission.version,
          composition_id,
          manager_instance_id: manager,
          ...(files && approved === consentKey ? { work_files_sha256: files.sha256 } : {}),
          ...(order ? { order_workers: { pricing, stock } } : {})
        })
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось связать команду");
    } finally {
      setPending(false);
    }
  };

  const updateRun = async (
    operation: "control" | "cancel" | "replace" | "accept" | "apply-message",
    payload: unknown
  ) => {
    if (pending) return;
    setPending(true);
    setNotice("");
    try {
      onBound(await post<Mission>(missionPath + "/execution/" + operation, payload));
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      setNotice(
        code === "STALE_DAG"
          ? "План обновился. Проверьте текущую версию и подтвердите действие снова."
          : code === "STARS_MESSAGE_ACCESS_REVOKED"
            ? "Доступ автора сообщения отозван. Сообщение сохранено в истории."
            : code === "STARS_WORK_FILES_CHANGED"
              ? "Файлы отличаются от принятого результата. Повторное подтверждение остановлено."
              : code || "Не удалось изменить план"
      );
    } finally {
      setPending(false);
    }
  };

  const continueWork = async () => {
    const accepted = mission.execution_acceptance;
    const goal = nextGoal.trim();
    if (
      !accepted ||
      runtime?.result_blocker ||
      accepted.graph_version !== runtime?.version ||
      !goal ||
      steps.some((s) => !s.trim()) ||
      pending ||
      !window.confirm(
        "Передать итоговые файлы менеджера и запустить план в Koswork? Шагов — " +
          (1 + steps.length) +
          ". До " +
          limit +
          " запросов модели."
      )
    )
      return;
    setPending(true);
    setNotice("");
    try {
      onBound(
        await post<Mission>(missionPath + "/execution/continue-work", {
          accepted_sha256: accepted.sha256,
          steps: steps.map((s) => s.trim()),
          auto_repair: repair,
          max_model_requests: limit,
          goal,
          acknowledge_cost: true
        })
      );
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      try {
        const response = await fetch(missionPath, {
          cache: "no-store",
          signal: AbortSignal.timeout(8000)
        });
        if (response.ok) {
          const saved = (await response.json()) as Mission;
          onBound(saved);
          if (saved.work_continuation) {
            if (
              saved.work_continuation.goal !== goal ||
              JSON.stringify(saved.work_continuation.steps ?? []) !==
                JSON.stringify(steps.map((s) => s.trim())) ||
              Boolean(saved.work_continuation.auto_repair) !== repair
            )
              setNotice("У этого результата уже есть другое поручение.");
            return;
          }
        }
      } catch {
        /* no automatic repeat of a potentially committed launch */
      }
      setNotice(
        code === "DEPENDENCY_CONTEXT_LIMIT"
          ? "Файлы превышают доступный объём задания. Скачайте их для отдельной работы."
          : code === "STALE_DAG" ||
              code === "DEPENDENCY_ARTIFACT_MISSING" ||
              code === "STARS_WORK_FILES_CHANGED"
            ? "Принятый результат изменился. Передача остановлена."
            : "Запуск не подтверждён. Обновите миссию и проверьте состояние поручения."
      );
    } finally {
      setPending(false);
    }
  };

  const launch = async (version: number, graphId: string, count: number, correct = false) => {
    const max = (count + Number(correct)) * 3;
    if (
      pending ||
      !window.confirm(
        correct
          ? `Новый исполнитель исправит отклонённый результат. Готовые шаги сохранятся, остальные продолжатся по зависимостям. До ${max} запросов модели за весь план с учётом уже выполненных. Продолжить план v${version}?`
          : `Запустить план v${version} «${mission.id}»? До ${max} запросов модели.`
      )
    )
      return;
    setPending(true);
    setNotice("");
    try {
      if (mission.execution)
        await post(`/api/v1/projects/${project}/work-dags/${encodeURIComponent(graphId)}/control`, {
          version,
          action: "run_plan",
          ...(correct ? { auto_repair: true } : {}),
          max_model_requests: max,
          acknowledge_cost: true
        });
      else
        await post(missionPath + "/delegation/execute", {
          expected_version: mission.version,
          max_model_requests: max
        });
    } catch {
      setNotice("Запуск не подтверждён. Сверьте состояние плана перед повтором.");
    } finally {
      try {
        const response = await fetch(missionPath, {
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

  const share = async () => {
    const enabled = !mission.project_sharing?.enabled;
    if (
      pending ||
      !window.confirm(
        enabled
          ? "Открыть задачи этой миссии и её будущие файлы участникам проекта?"
          : "Закрыть миссию и её файлы для участников проекта?"
      )
    )
      return;
    setPending(true);
    setNotice("");
    try {
      onBound(
        await post<Mission>(missionPath + "/project-sharing", {
          expected_version: mission.version,
          enabled
        })
      );
    } catch (error) {
      setNotice(
        error instanceof Error && error.message === "STARS_SHARE_BEFORE_RUN"
          ? "Откройте доступ до первого запуска команды."
          : "Изменение доступа не подтверждено."
      );
    } finally {
      setPending(false);
    }
  };

  if (runtime) {
    const { graph_id: graphId, version, status } = runtime;
    const graph = encodeURIComponent(graphId);
    const needsConfirmation = Boolean(
      isOwner &&
      mission.execution_acceptance &&
      !mission.work_continuation &&
      mission.execution_acceptance.graph_version !== version
    );
    const blocked = !mission.work_continuation && runtime.result_blocker;
    const downloadPath = isOwner
      ? `/api/v1/projects/${project}/work-dags/${graph}/results.zip`
      : missionPath + "/project-results.zip";
    const node = runtime.nodes.find((item) => item.id === selected);
    // Only the accepted manager's files are attached by continueWork.
    // Never mix the text with a draft, extra steps or an existing repair setting.
    const canDraftConflict =
      isOwner &&
      status === "completed" &&
      !blocked &&
      mission.execution?.project_id === projectId &&
      mission.execution.graph_id === graphId &&
      mission.execution.manager_node_id === node?.id &&
      mission.execution_acceptance?.graph_version === version &&
      !mission.work_continuation &&
      !pending &&
      !nextGoal &&
      !steps.length &&
      !repair;
    const draftConflict = (text: string) => {
      const field = nextGoalField.current;
      if (!canDraftConflict || !field || field.value) return;
      setNextGoal(text);
      field.focus();
      setNotice("Поручение добавлено в черновик. Проверьте текст перед запуском.");
    };
    const failedWorkers = runtime.nodes.filter((item) => item.status === "failed");
    const rejected = failedWorkers[0];
    const replaced = (item: (typeof runtime.nodes)[number]) =>
      mission.replacement_history?.some(
        (record) => record.node_id === item.id && record.attempt === item.attempt?.number
      );
    const canReplan =
      isOwner &&
      mission.execution &&
      status === "failed" &&
      failedWorkers.length === 1 &&
      rejected &&
      rejected.id !== mission.execution.manager_node_id &&
      rejected.assignee?.instance_id &&
      rejected.reason === "CRITIC_REJECTED" &&
      rejected.review?.verdict === "FAIL" &&
      replaced(rejected) &&
      runtime.nodes.length < 32 &&
      runtime.nodes.every(
        (item) => item.status !== "cancelled" && (item.attempt?.number ?? 0) <= 1
      );
    const pendingWork = runtime.nodes.some(({ status }) =>
      ["blocked", "pending", "running"].includes(status)
    );
    const controls = [
      {
        action: "pause",
        label: "Приостановить миссию",
        visible: ["running", "waiting", "awaiting_owner_run"].includes(status)
      },
      { action: "resume", label: "Продолжить миссию", visible: status === "paused" },
      {
        action: "cancel",
        label: "Отменить выполнение миссии",
        visible: pendingWork && status !== "cancelled"
      }
    ];
    function control(action: string, label: string) {
      if (version === null) return;
      if (window.confirm(`${label} «${mission.id}»? План v${version}.`))
        void updateRun("control", { action, expected_version: version });
    }
    return (
      <section aria-label="Исполнение миссии">
        <h2>Исполнение в Koswork</h2>
        {mission.author_id && <p>Автор миссии · {mission.author_id}</p>}
        {mission.project_role && (
          <p>Доступ · {mission.project_role === "editor" ? "Редактор" : "Наблюдатель"}</p>
        )}
        {isOwner && mission.execution && (
          <button type="button" disabled={pending} onClick={() => void share()}>
            {mission.project_sharing?.enabled ? "Закрыть доступ проекту" : "Открыть доступ проекту"}
          </button>
        )}
        <p role="status">
          {starsStatus(status)}
          {runtime.reason &&
            !["STARS_MISSION_PAUSED", "STARS_MISSION_CANCELLED"].includes(runtime.reason) &&
            ` · ${runtime.reason === "STARS_WORK_PLAN_UNAVAILABLE" ? "План недоступен" : runtime.reason}`}
        </p>
        {version !== null && (
          <>
            <StarsMap
              agents={runtime.nodes.map((item) => ({
                id: item.id,
                title: item.title,
                status: item.status,
                role:
                  item.id === mission.execution?.manager_node_id ||
                  ["manager", "submanager", "chief"].includes(item.assignee?.role ?? "")
                    ? "manager"
                    : item.assignee?.role === "senior"
                      ? "senior"
                      : "executor",
                ...(item.assignee?.agent_id ? { detail: item.assignee.agent_id } : {})
              }))}
              dependencies={Object.fromEntries(
                runtime.nodes.map((item) => [item.id, item.depends_on])
              )}
              selected={selected}
              onSelect={onSelect}
            >
              {node && (
                <>
                  {isOwner ? (
                    <ConflictDraftContext.Provider value={canDraftConflict ? draftConflict : null}>
                      <StarsStepDetails
                        key={node.id}
                        project={projectId}
                        graph={graphId}
                        nodeId={node.id}
                        version={version}
                      />
                    </ConflictDraftContext.Provider>
                  ) : (
                    <>
                      <p>{node.goal}</p>
                      {node.files.length > 0 && (
                        <ul aria-label="Версии файлов результата">
                          {node.files.map((file) => (
                            <li key={file.id}>
                              {file.name} · версия {file.version} · <code>{file.sha256}</code>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                  <StarsNodeMessages
                    key={JSON.stringify([mission.id, node.id])}
                    {...(isOwner ? { browserMission: mission.id } : {})}
                    path={missionPath}
                    nodeId={node.id}
                    version={version}
                    {...(isOwner &&
                    mission.execution &&
                    !node.attempt &&
                    ["pending", "blocked"].includes(node.status) &&
                    ["paused", "awaiting_owner_run"].includes(status)
                      ? {
                          onApply: (message: StarsNodeMessage) => {
                            if (
                              window.confirm(
                                `Добавить сообщение в поручение «${node.title}»? План v${version}.`
                              )
                            )
                              void updateRun("apply-message", {
                                expected_version: version,
                                author_id: message.author_id,
                                message_id: message.id
                              });
                          }
                        }
                      : {})}
                    messages={(mission.node_messages ?? []).filter(
                      ({ node_id }) => node_id === node.id
                    )}
                    writable={
                      (isOwner || mission.project_role === "editor") &&
                      !["completed", "failed", "cancelled"].includes(node.status)
                    }
                  />
                  {node.reason === "STARS_MESSAGE_ACCESS_REVOKED" && (
                    <p role="status">Доступ к источнику шага отозван.</p>
                  )}
                  {!isOwner && node.review && (
                    <p>
                      Проверка · {node.review.verdict} · {node.review.reason}
                    </p>
                  )}
                  <p>
                    Попытки · {node.attempt?.number ?? 0} · Файлы · {node.files.length}
                  </p>
                  {node.assignee?.instance_id && <p>Экземпляр · {node.assignee.instance_id}</p>}
                  {node.files.length > 0 && (
                    <a href={downloadPath + "?node_id=" + encodeURIComponent(node.id)}>
                      Скачать файлы выбранного шага
                    </a>
                  )}
                  {isOwner &&
                    node.status === "failed" &&
                    !replaced(node) &&
                    status === "failed" &&
                    node.assignee?.instance_id &&
                    mission.execution &&
                    node.id !== mission.execution.manager_node_id && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          if (
                            window.confirm(
                              `Заменить исполнителя шага «${node.title}»? План v${version}. Замена сама по себе не запускает работу.`
                            )
                          )
                            void updateRun("replace", {
                              node_id: node.id,
                              expected_instance_id: node.assignee?.instance_id
                            });
                        }}
                      >
                        Заменить исполнителя
                      </button>
                    )}
                </>
              )}
            </StarsMap>
            {canReplan && (
              <div className={styles.workFiles}>
                <strong>Исполнитель заменён</strong>
                <p>
                  Исправит результат по замечанию критика. Готовые шаги сохранятся. Независимые
                  задачи могут идти параллельно.
                </p>
                <p className={styles.planLimit}>
                  До {(runtime.nodes.length + 1) * 3} запросов модели за весь план, включая уже
                  выполненные.
                </p>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => void launch(version, graphId, runtime.nodes.length, true)}
                >
                  Исправить и продолжить план
                </button>
              </div>
            )}
            {isOwner && status === "awaiting_owner_run" && runtime.nodes.length > 0 && (
              <button
                type="button"
                disabled={pending}
                onClick={() => void launch(version, graphId, runtime.nodes.length)}
              >
                Запустить план команды
              </button>
            )}
            {isOwner &&
              controls
                .filter(({ visible }) => visible)
                .map(({ action, label }) => (
                  <button
                    key={action}
                    type="button"
                    disabled={pending}
                    onClick={() => control(action, label)}
                  >
                    {label}
                  </button>
                ))}
            {isOwner && pendingWork && status !== "cancelled" && (
              <VoiceComposer
                key={JSON.stringify([graph, version])}
                disabled={pending}
                onCancelWork={() => control("cancel", "Отменить выполнение миссии")}
              />
            )}
            {isOwner && (
              <Link href={`/?project=${project}&view=plan&plan=${graph}`}>
                Открыть план в Koswork
              </Link>
            )}
            {status === "completed" && (
              <>
                <p>
                  <a href={downloadPath}>Скачать проверенные файлы ZIP</a>
                </p>
                {isOwner && !blocked && !needsConfirmation && mission.execution_acceptance && (
                  <section className={styles.workFiles} aria-label="Продолжение в Koswork">
                    <strong>Продолжение в Koswork</strong>
                    {mission.work_continuation ? (
                      <>
                        <ol>
                          {[
                            mission.work_continuation.goal,
                            ...(mission.work_continuation.steps ?? [])
                          ].map((task, i) => (
                            <li key={i}>{task}</li>
                          ))}
                        </ol>
                        {mission.work_continuation.auto_repair && (
                          <p>Разрешено одно исправление по замечанию критика.</p>
                        )}
                        <Link
                          href={
                            "/?project=" +
                            project +
                            "&view=plan&plan=" +
                            encodeURIComponent(mission.work_continuation.graph_id)
                          }
                        >
                          Открыть следующее поручение
                        </Link>
                      </>
                    ) : (
                      <>
                        <p>
                          Передадим только итоговые файлы менеджера. Каждый следующий шаг получает
                          результат предыдущего. До пяти шагов в одном плане.
                        </p>
                        <ul>
                          {runtime.nodes
                            .find((n) => n.id === mission.execution?.manager_node_id)
                            ?.files.map((f) => (
                              <li key={f.id}>
                                {f.name} · версия {f.version}
                              </li>
                            ))}
                        </ul>
                        <label>
                          Следующее поручение
                          <textarea
                            ref={nextGoalField}
                            rows={3}
                            maxLength={4000}
                            value={nextGoal}
                            disabled={pending}
                            placeholder="Например, составь сводку по итогам проверки"
                            onChange={(event) => setNextGoal(event.target.value)}
                          />
                        </label>
                        {steps.map((task, i) => (
                          <div key={i}>
                            <label>
                              Шаг {i + 2}
                              <textarea
                                rows={2}
                                maxLength={4000}
                                value={task}
                                disabled={pending}
                                onChange={(event) =>
                                  setSteps(steps.map((s, k) => (k === i ? event.target.value : s)))
                                }
                              />
                            </label>
                            <button
                              type="button"
                              className={styles.stepAction}
                              disabled={pending}
                              onClick={() => setSteps(steps.filter((_, k) => k !== i))}
                            >
                              Убрать шаг {i + 2}
                            </button>
                          </div>
                        ))}
                        {steps.length < 4 && (
                          <button
                            type="button"
                            className={styles.stepAction}
                            disabled={pending}
                            onClick={() => setSteps([...steps, ""])}
                          >
                            Добавить шаг
                          </button>
                        )}
                        <label>
                          <input
                            type="checkbox"
                            checked={repair}
                            disabled={pending}
                            onChange={(event) => setRepair(event.target.checked)}
                          />{" "}
                          Разрешить одно исправление по замечанию критика на весь план
                        </label>
                        <p className={styles.planLimit}>
                          Шагов — {1 + steps.length}. До {limit} запросов модели.
                        </p>
                        <button
                          type="button"
                          disabled={pending || !nextGoal.trim() || steps.some((s) => !s.trim())}
                          onClick={() => void continueWork()}
                        >
                          Передать и запустить в Koswork
                        </button>
                      </>
                    )}
                  </section>
                )}
                {isOwner && blocked ? (
                  <p role="status">
                    {blocked === "archived"
                      ? "Чтобы продолжить, восстановите план из архива Koswork."
                      : blocked === "paused"
                        ? "Чтобы продолжить, возобновите проект в Koswork."
                        : "План отменён. Продолжение недоступно."}
                  </p>
                ) : mission.execution_acceptance && !needsConfirmation ? (
                  <p role="status">
                    Итог принят · версия {mission.execution_acceptance.graph_version} · SHA-256{" "}
                    {mission.execution_acceptance.sha256}
                    {mission.execution_acceptance.accepted_by &&
                      ` · принял ${mission.execution_acceptance.accepted_by}`}
                  </p>
                ) : (
                  isOwner && (
                    <>
                      {needsConfirmation && (
                        <p role="status">
                          Версия плана изменилась. Перед продолжением проверьте результат.
                        </p>
                      )}
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => void updateRun("accept", { expected_version: version })}
                      >
                        {needsConfirmation
                          ? "Подтвердить результат заново"
                          : "Принять результат команды"}
                      </button>
                    </>
                  )
                )}
              </>
            )}
          </>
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
  const roleField = (title: string, value: string, setValue: (next: string) => void) => (
    <label>
      {title}
      <select value={value} onChange={(event) => setValue(event.target.value)} disabled={pending}>
        <option value="">
          {title === "Менеджер команды" ? "Выберите менеджера" : "Выберите исполнителя"}
        </option>
        {items.map((item) => (
          <option key={item.instance_id} value={item.instance_id}>
            {item.blueprint.task_contract.slice(0, 100)}
            {order ? " · " + item.instance_id.slice(-6) : ""}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section aria-label="Команда из Agent Studio" className={order ? styles.orderRoles : undefined}>
      {files && (
        <section aria-label="Файлы из Koswork" className={styles.workFiles}>
          <strong>Файлы из Koswork</strong>
          <ul>
            {files.files.map((file) => (
              <li key={file.id}>
                {file.name} · {file.bytes} Б · версия {file.version}
              </li>
            ))}
          </ul>
          <p>
            Пока команда видит только названия. Передачу содержимого можно разрешить при выборе
            состава.
          </p>
          {canBind && (
            <label>
              <input
                type="checkbox"
                checked={approved === consentKey}
                disabled={pending}
                onChange={(event) => setApproved(event.target.checked ? consentKey : "")}
              />{" "}
              Передать содержимое всех этих файлов выбранной команде для этой миссии
            </label>
          )}
        </section>
      )}
      <button type="button" onClick={() => void prepare()} disabled={pending}>
        Подготовить состав Agent Studio
      </button>
      {items.length >= 3 && (
        <>
          {order && <p>Назначьте трёх разных участников. Запуск работы подтвердите отдельно.</p>}
          {roleField("Менеджер команды", manager, setManager)}
          {order && (
            <>
              {roleField("Проверка суммы", pricing, setPricing)}
              {roleField("Проверка остатков", stock, setStock)}
              {manager && pricing && stock && !canBind && (
                <p role="status">Назначьте на каждую роль отдельного участника.</p>
              )}
            </>
          )}
          <button type="button" onClick={() => void connect()} disabled={!canBind || pending}>
            Подтвердить состав и подготовить план
          </button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
