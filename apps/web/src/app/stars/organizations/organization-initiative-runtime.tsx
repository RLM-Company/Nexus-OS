"use client";

import { useState } from "react";
import type {
  CapabilityProfile,
  CapabilityProfileResponse,
  ManagerWork,
  OrganizationInitiativeActionApply,
  OrganizationInitiativeActionReceipt,
  OrganizationInitiativeReviewRequest,
  StarsAutomaticEvaluation,
  StarsInitiativeSource,
  StarsOrganization,
  StarsProactiveInput,
  StarsProactiveRule,
  WorkArtifactVersion,
  WorkDag
} from "@cosmora/contracts";
import type { AssignmentView } from "./organization-editor";
import { MemberRequestError, membershipRequest } from "./organization-members";
import { newId } from "./organization-layout";
import styles from "./organization.module.css";

type View = StarsOrganization & { assignments: AssignmentView[] };
type Run = (
  fn: (signal: AbortSignal) => Promise<void>,
  failure?: (error: unknown) => void
) => Promise<void>;
type Project = { id: string; title: string };
const enc = encodeURIComponent;
const base = (org: View) => "/api/v1/stars/organizations/" + enc(org.team_scope) + "/initiatives";
const projectBase = (id: string) => "/api/v1/projects/" + enc(id);
const label = (org: View, id: string) =>
  org.configuration.assignments.find((a) => a.id === id)?.title ?? id;
function eligible(org: View, id: string, level: number) {
  const pos = org.configuration.assignments.find((a) => a.id === id);
  const view = org.assignments.find((a) => a.assignment_id === id);
  return (
    org.configuration.participants.some(
      (p) =>
        p.id === pos?.participant_id &&
        p.kind === "agent" &&
        p.initiative_policy !== "disabled" &&
        (level < 4 || p.initiative_policy !== "manual")
    ) &&
    Boolean(view?.available_for_future_execution) &&
    Number(view?.effective_autonomy_ceiling.slice(1)) >= level
  );
}
function scopedGraph(g: WorkDag, org: View, project: string) {
  return (
    g.project_id === project &&
    !g.archived_at &&
    g.mode === "active" &&
    g.organization_stage?.team_scope === org.team_scope &&
    g.organization_stage.organization_version === org.version
  );
}

export function InitiativeAutomationSetup({
  organization: org,
  disabled,
  run,
  put,
  participantId
}: {
  organization: View;
  disabled: boolean;
  run: Run;
  put: (rule: StarsProactiveRule) => void;
  participantId?: string;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState("");
  const [profile, setProfile] = useState<CapabilityProfile | null>(null);
  const [graphs, setGraphs] = useState<WorkDag[]>([]);
  const [assignment, setAssignment] = useState("");
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [context, setContext] = useState("");
  const [due, setDue] = useState("");
  const [expiry, setExpiry] = useState("");
  const [mode, setMode] = useState<"once" | "daily">("once");
  const [runs, setRuns] = useState(1);
  const [cycle, setCycle] = useState(false);
  const [executeTasks, setExecuteTasks] = useState(false);
  const [candidates, setCandidates] = useState<string[]>([]);
  const [maxTasks, setMaxTasks] = useState(1);
  const [sources, setSources] = useState<StarsInitiativeSource[]>([]);
  const [graphId, setGraphId] = useState("");
  const [nodeId, setNodeId] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState<StarsProactiveInput | null>(null);
  const [notice, setNotice] = useState("");
  const sourcePos = org.configuration.assignments.find((a) => a.id === assignment);
  const manager = org.configuration.assignments.find(
    (a) => a.id === sourcePos?.manager_assignment_id
  );
  const managerAllowed = Boolean(
    manager && ["chief", "manager"].includes(manager.role) && eligible(org, manager.id, 4)
  );
  const candidatePositions = org.configuration.assignments.filter(
    (a) =>
      a.role === "executor" &&
      a.manager_assignment_id === manager?.id &&
      a.participant_id !== manager?.participant_id &&
      eligible(org, a.id, 2)
  );
  const graph = graphs.find((g) => g.id === graphId);
  const node = graph?.nodes.find((n) => n.id === nodeId);
  const artifactNames = [
    ...new Set(
      (node?.artifacts ?? [])
        .filter(
          (a) =>
            a.published &&
            !/^organization_/i.test(a.name) &&
            !a.name.includes("/") &&
            !a.name.includes("\\") &&
            a.bytes <= 8000 &&
            a.work_id === node?.attempts.at(-1)?.work_id
        )
        .map((a) => a.name)
    )
  ];
  const authority =
    profile?.project_id === project &&
    Number(profile.base_level.slice(1)) >= 4 &&
    profile.grants.some(
      (g) => g.capability_id === "agent.manage" && ["AUTONOMOUS", "FULL"].includes(g.mode)
    );
  const invalidate = () => setConfirmed(false);
  const changeProject = (p: string) => {
    setProject(p);
    setProfile(null);
    setGraphs([]);
    setSources([]);
    setGraphId("");
    setNodeId("");
    setNames([]);
    invalidate();
  };
  const failed = () => {
    setNotice("Запрос не подтверждён. Проверьте проект и обновите список инициатив.");
    invalidate();
  };
  const loadProject = () =>
    void run(async (signal) => {
      const [policy, data] = await Promise.all([
        membershipRequest<CapabilityProfileResponse>(
          projectBase(project) + "/autonomy-profile",
          signal
        ),
        membershipRequest<{ items: WorkDag[] }>(projectBase(project) + "/work-dags", signal)
      ]);
      if (policy.profile.project_id !== project) throw Error("PROJECT_MISMATCH");
      if (!signal.aborted) {
        setProfile(policy.profile);
        setGraphs(data.items.filter((g) => scopedGraph(g, org, project)));
        setSources([]);
        setGraphId("");
        setNodeId("");
        setNames([]);
        invalidate();
      }
    }, failed);
  const date = Date.parse(due),
    end = Date.parse(expiry);
  const timeValid =
    Number.isFinite(date) &&
    Number.isFinite(end) &&
    date > Date.now() &&
    end > date &&
    end <= Date.now() + 30 * 86400000 &&
    (!cycle || end <= date + 3600000);
  const valid = Boolean(
    authority &&
    project &&
    eligible(org, assignment, 4) &&
    title.trim() &&
    goal.trim() &&
    timeValid &&
    (!cycle ||
      (managerAllowed &&
        candidates.length >= 1 &&
        candidates.length <= 4 &&
        candidates.every((id) => candidatePositions.some((a) => a.id === id)) &&
        mode === "once" &&
        runs === 1))
  );
  const create = () => {
    if (disabled || (!pending && (!valid || !confirmed || !profile))) return;
    const automatic: StarsAutomaticEvaluation = {
      project_id: project,
      context,
      ...(sources.length ? { dynamic_sources: sources } : {}),
      ...(cycle && manager
        ? {
            autonomous_cycle: {
              manager_assignment_id: manager.id,
              candidate_assignment_ids: candidates,
              max_tasks: maxTasks,
              execute_tasks: executeTasks,
              confirm: true
            }
          }
        : {}),
      expected_policy_version: profile?.version ?? 1,
      expires_at: new Date(
        pending ? Date.parse(pending.automatic_evaluation!.expires_at) : end
      ).toISOString(),
      max_runs: mode === "once" ? 1 : runs,
      confirm: true,
      acknowledge_cost: true
    };
    const input: StarsProactiveInput = pending ?? {
      client_request_id: newId(),
      expected_organization_version: org.version,
      assignment_id: assignment,
      title: title.trim(),
      goal: goal.trim(),
      due_at: new Date(date).toISOString(),
      mode,
      automatic_evaluation: automatic
    };
    setPending(input);
    invalidate();
    setNotice("");
    void run(
      async (signal) => {
        const result = await membershipRequest<StarsProactiveRule>(
          base(org),
          signal,
          "POST",
          input
        );
        if (
          result.input.client_request_id !== input.client_request_id ||
          result.team_scope !== org.team_scope ||
          result.organization_version !== org.version ||
          !result.input.automatic_evaluation
        )
          throw Error("RECEIPT_MISMATCH");
        if (!signal.aborted) {
          put(result);
          setPending(null);
          setTitle("");
          setGoal("");
          setNotice("Допуск записан. Запуск состоится по расписанию при сохранении полномочий.");
        }
      },
      (error) => {
        if (error instanceof MemberRequestError && [400, 409, 422].includes(error.status))
          setPending(null);
        setNotice(
          "Сохранение не подтверждено. При неопределённом результате повторяется только тот же неизменённый запрос."
        );
      }
    );
  };
  return (
    <details className={styles.panel}>
      <summary>Автоматическая оценка и автономный цикл</summary>
      <p className={styles.muted}>
        A4+, разрешение на ограниченное число запусков, срок до 30 дней. Один цикл может передать
        инициативу менеджеру и, только при отдельном выборе, разрешить исполнение до четырёх задач.
      </p>
      <fieldset className={styles.form} disabled={disabled || Boolean(pending)}>
        <button
          type="button"
          onClick={() =>
            void run(async (signal) => {
              const result = await membershipRequest<{ items: Project[] }>(
                "/api/v1/projects",
                signal
              );
              if (!signal.aborted) {
                setProjects(result.items);
                changeProject("");
              }
            }, failed)
          }
        >
          Загрузить проекты
        </button>
        <label>
          Проект
          <select value={project} onChange={(e) => changeProject(e.target.value)}>
            <option value="">Выберите проект</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={!project} onClick={loadProject}>
          Загрузить политику и рабочие графы
        </button>
        {profile && (
          <p>
            Политика: {profile.base_level}, версия {profile.version}.{" "}
            {authority ? "Автономная координация разрешена" : "Автономная координация недоступна"}
          </p>
        )}
        <label>
          Агент A4+
          <select
            value={assignment}
            onChange={(e) => {
              setAssignment(e.target.value);
              setCandidates([]);
              invalidate();
            }}
          >
            <option value="">Выберите агента</option>
            {org.configuration.assignments
              .filter(
                (a) =>
                  (!participantId || a.participant_id === participantId) && eligible(org, a.id, 4)
              )
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title}
                </option>
              ))}
          </select>
        </label>
        <label>
          Название
          <input
            maxLength={160}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              invalidate();
            }}
          />
        </label>
        <label>
          Цель
          <textarea
            maxLength={2000}
            value={goal}
            onChange={(e) => {
              setGoal(e.target.value);
              invalidate();
            }}
          />
        </label>
        <label>
          Контекст оценки
          <textarea
            maxLength={8000}
            value={context}
            onChange={(e) => {
              setContext(e.target.value);
              invalidate();
            }}
          />
        </label>
        <label>
          Первый запуск (местное время)
          <input
            type="datetime-local"
            value={due}
            onChange={(e) => {
              setDue(e.target.value);
              invalidate();
            }}
          />
        </label>
        <label>
          Истечение допуска
          <input
            type="datetime-local"
            value={expiry}
            onChange={(e) => {
              setExpiry(e.target.value);
              invalidate();
            }}
          />
        </label>
        <label>
          Повтор
          <select
            value={mode}
            disabled={cycle}
            onChange={(e) => {
              setMode(e.target.value === "daily" ? "daily" : "once");
              setRuns(1);
              invalidate();
            }}
          >
            <option value="once">Однократно</option>
            <option value="daily">Ежедневно (UTC)</option>
          </select>
        </label>
        {mode === "daily" && (
          <label>
            Максимум оценок
            <select
              value={runs}
              onChange={(e) => {
                setRuns(Number(e.target.value));
                invalidate();
              }}
            >
              {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className={styles.panel}>
          <h4>Динамические источники (до четырёх)</h4>
          <p>
            При запуске сервер заново читает состояние выбранной задачи и проверенные артефакты.
            Содержимое разрешённых файлов передаётся модели.
          </p>
          <label>
            Рабочий граф
            <select
              value={graphId}
              onChange={(e) => {
                setGraphId(e.target.value);
                setNodeId("");
                setNames([]);
                invalidate();
              }}
            >
              <option value="">Выберите граф</option>
              {graphs.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Задача
            <select
              value={nodeId}
              onChange={(e) => {
                setNodeId(e.target.value);
                setNames([]);
                invalidate();
              }}
            >
              <option value="">Выберите задачу</option>
              {graph?.nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title} · {n.status}
                </option>
              ))}
            </select>
          </label>
          {artifactNames.map((name) => (
            <label key={name}>
              <span>
                <input
                  type="checkbox"
                  checked={names.includes(name)}
                  disabled={!names.includes(name) && names.length >= 2}
                  onChange={(e) => {
                    setNames((old) =>
                      e.target.checked ? [...old, name] : old.filter((x) => x !== name)
                    );
                    invalidate();
                  }}
                />{" "}
                {name}
              </span>
            </label>
          ))}
          <button
            type="button"
            disabled={
              !graph ||
              !node ||
              sources.length >= 4 ||
              sources.some((s) => s.graph_id === graphId && s.node_id === nodeId)
            }
            onClick={() => {
              setSources((old) => [
                ...old,
                { graph_id: graphId, node_id: nodeId, artifact_names: names }
              ]);
              setNodeId("");
              setNames([]);
              invalidate();
            }}
          >
            Добавить источник
          </button>
          {sources.map((s, i) => (
            <div className={styles.panel} key={s.graph_id + ":" + s.node_id}>
              <p>
                {graphs.find((g) => g.id === s.graph_id)?.nodes.find((n) => n.id === s.node_id)
                  ?.title ?? s.node_id}{" "}
                · {s.artifact_names.join(", ") || "Только состояние задачи"}
              </p>
              <button
                type="button"
                onClick={() => {
                  setSources((old) => old.filter((_, idx) => idx !== i));
                  invalidate();
                }}
              >
                Удалить источник
              </button>
            </div>
          ))}
        </div>
        <label>
          <span>
            <input
              type="checkbox"
              checked={cycle}
              onChange={(e) => {
                setCycle(e.target.checked);
                setMode("once");
                setRuns(1);
                setCandidates([]);
                setExecuteTasks(false);
                invalidate();
              }}
            />{" "}
            Автономный цикл от оценки до плана
          </span>
        </label>
        {cycle && (
          <div className={styles.panel}>
            <p>
              Менеджер: {manager ? manager.title : "Не назначен"}.{" "}
              {managerAllowed ? "A4+" : "Требуется активный менеджер-агент A4+"}.
            </p>
            <p>Разрешённые исполнители (1–4)</p>
            {candidatePositions.map((a) => (
              <label key={a.id}>
                <span>
                  <input
                    type="checkbox"
                    checked={candidates.includes(a.id)}
                    disabled={!candidates.includes(a.id) && candidates.length >= 4}
                    onChange={(e) => {
                      setCandidates((old) =>
                        e.target.checked ? [...old, a.id] : old.filter((x) => x !== a.id)
                      );
                      invalidate();
                    }}
                  />{" "}
                  {a.title}
                </span>
              </label>
            ))}
            <label>
              Потолок задач
              <select
                value={maxTasks}
                onChange={(e) => {
                  setMaxTasks(Number(e.target.value));
                  invalidate();
                }}
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={executeTasks}
                  onChange={(e) => {
                    setExecuteTasks(e.target.checked);
                    invalidate();
                  }}
                />{" "}
                Дополнительно разрешить исполнение задач без повторного подтверждения
              </span>
            </label>
            <p>
              Срок цикла заканчивается не позднее часа после назначенного запуска. Без исполнения:
              до 6 модельных запросов; с исполнением: до 18.
            </p>
          </div>
        )}
        {!cycle && (
          <p>
            До {3 * (mode === "once" ? 1 : runs)} модельных запросов на автоматические оценки.
            Рассмотрение менеджером разрешается отдельно.
          </p>
        )}
        <label>
          <span>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{" "}
            Подтверждаю указанные сроки, источники, полномочия и расход запросов
          </span>
        </label>
      </fieldset>
      <button
        type="button"
        disabled={disabled || (!pending && (!valid || !confirmed))}
        onClick={create}
      >
        {pending ? "Повторить неизменённое сохранение" : "Сохранить ограниченный допуск"}
      </button>
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
    </details>
  );
}

type Preview = {
  work_id: string;
  sha256: string;
  text: string;
  manager: boolean;
  decision: string;
};
const phaseLabels: Record<NonNullable<StarsProactiveRule["autonomous_cycle"]>["phase"], string> = {
  awaiting_manager: "Ожидает менеджера",
  reviewing: "Рассматривается",
  executing: "Исполнение плана",
  completed: "Завершён",
  stopped: "Остановлен"
};
export function InitiativeExecution({
  rule,
  organization: org,
  disabled,
  run,
  reload
}: {
  rule: StarsProactiveRule;
  organization: View;
  disabled: boolean;
  run: Run;
  reload: () => void;
}) {
  const grant = rule.input.automatic_evaluation;
  const cycle = rule.autonomous_cycle;
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState(grant?.project_id ?? "");
  const [works, setWorks] = useState<ManagerWork[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState("");
  const [context, setContext] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [notice, setNotice] = useState("");
  const [settled, setSettled] = useState(false);
  const [receipt, setReceipt] = useState<OrganizationInitiativeActionReceipt | null>(null);
  const endpoint = base(org) + "/" + enc(rule.id);
  const occurrence = rule.occurrence?.due_at;
  const accepted = rule.action_history?.some((a) => a.due_at === occurrence);
  const current = rule.organization_version === org.version;
  const manualEvaluation =
    current && !grant && rule.status === "pending_review" && !!occurrence && !accepted;
  const reviewAllowed =
    current &&
    !grant?.autonomous_cycle &&
    !!occurrence &&
    !accepted &&
    (grant
      ? ["scheduled", "completed"].includes(rule.status) && Boolean(rule.automatic_run)
      : rule.status === "pending_review");
  const cancelAllowed = Boolean(
    grant &&
    rule.status !== "cancelled" &&
    (rule.status !== "completed" ||
      (cycle && ["awaiting_manager", "reviewing", "executing"].includes(cycle.phase)))
  );
  const match = (w: ManagerWork, p: string) => {
    const origin = w.dag_binding?.organization_initiative;
    return (
      w.project_id === p &&
      w.dag_binding?.organization_dispatch === true &&
      w.dag_binding.bound &&
      origin?.project_id === p &&
      origin.rule_id === rule.id &&
      origin.due_at === occurrence
    );
  };
  const work = works.find((w) => w.id === selected);
  const canRead =
    work?.status === "completed" && work.stage === "done" && work.review?.verdict === "PASS";
  const reset = () => {
    setPreview(null);
    setConfirm(false);
  };
  const failed = () => {
    setLoaded(false);
    setWorks([]);
    setSelected("");
    reset();
    setNotice(
      "Сервер не подтвердил операцию. Обновите правило и Work; не повторяйте запуск вслепую."
    );
  };
  const refresh = async (signal: AbortSignal, p = project, prefer?: string) => {
    const data = await membershipRequest<{ items: ManagerWork[] }>(
      projectBase(p) + "/work",
      signal
    );
    if (!signal.aborted) {
      const items = data.items.filter((w) => match(w, p));
      setWorks(items);
      setSelected(items.find((w) => w.id === prefer)?.id ?? items[0]?.id ?? "");
      setLoaded(true);
      reset();
    }
  };
  const perform = (fn: (signal: AbortSignal) => Promise<void>) => {
    if (!disabled) {
      setNotice("");
      void run(fn, failed);
    }
  };
  const common = {
    project_id: project,
    expected_version: rule.version,
    expected_organization_version: org.version,
    confirm: true as const
  };
  const evaluate = () => {
    if (!manualEvaluation || !loaded || works.length || !confirm || settled) return;
    reset();
    perform(async (signal) => {
      const result = await membershipRequest<{
        work_id: string;
        status: string;
        proposed_tasks_execution_enabled: false;
      }>(endpoint + "/evaluate", signal, "POST", { ...common, context, acknowledge_cost: true });
      if (!result.work_id || result.proposed_tasks_execution_enabled !== false)
        throw Error("INVALID_RECEIPT");
      await refresh(signal, project, result.work_id);
      if (!signal.aborted)
        setNotice(
          "Оценка принята в Work: " + result.status + ". Исполнение поручений не разрешено."
        );
    });
  };
  const read = () => {
    if (!work || !canRead || !occurrence) return;
    const id = work.id;
    reset();
    perform(async (signal) => {
      const fresh = await membershipRequest<ManagerWork>(
        projectBase(project) + "/work/" + enc(id),
        signal
      );
      if (
        !match(fresh, project) ||
        fresh.status !== "completed" ||
        fresh.stage !== "done" ||
        fresh.review?.verdict !== "PASS"
      )
        throw Error("WORK_NOT_VERIFIED");
      const graph = await membershipRequest<WorkDag>(
        projectBase(project) + "/work-dags/" + enc(fresh.dag_binding!.graph_id),
        signal
      );
      if (
        !scopedGraph(graph, org, project) ||
        !graph.nodes.some(
          (n) => n.id === fresh.dag_binding!.node_id && n.attempts.some((a) => a.work_id === id)
        )
      )
        throw Error("SCOPE_MISMATCH");
      const manager = Boolean(fresh.dag_binding?.organization_initiative?.manager_review);
      const data = await membershipRequest<{ artifacts: WorkArtifactVersion[] }>(
        projectBase(project) + "/work/" + enc(id) + "/runtime",
        signal
      );
      const items = data.artifacts.filter((a) => a.published),
        a = items[0];
      if (
        items.length !== 1 ||
        !a ||
        a.work_id !== id ||
        a.project_id !== project ||
        a.bytes > 100000 ||
        a.name !==
          (manager ? "organization_initiative_action.json" : "organization_initiative.json") ||
        !/^[a-f0-9]{64}$/.test(a.sha256)
      )
        throw Error("ARTIFACT_MISMATCH");
      const response = await fetch(
        projectBase(project) + "/work-artifacts/" + enc(a.id) + "/download",
        { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) }
      );
      if (!response.ok) throw new MemberRequestError(response.status);
      const bytes = await response.arrayBuffer();
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
        .map((n) => n.toString(16).padStart(2, "0"))
        .join("");
      if (hash !== a.sha256 || bytes.byteLength !== a.bytes) throw Error("HASH_MISMATCH");
      const report = JSON.parse(new TextDecoder().decode(bytes)) as { decision?: unknown };
      const decision = typeof report?.decision === "string" ? report.decision : "";
      if (
        !(
          manager ? ["ACCEPT", "REJECT"] : ["PROPOSE", "NO_ACTION", "INSUFFICIENT_CONTEXT"]
        ).includes(decision)
      )
        throw Error("INVALID_REPORT");
      if (!signal.aborted)
        setPreview({
          work_id: id,
          sha256: hash,
          text: JSON.stringify(report, null, 2),
          manager,
          decision
        });
    });
  };
  const action = () => {
    if (!preview || preview.work_id !== selected || !reviewAllowed || !confirm || settled) return;
    if (
      !preview.manager &&
      (preview.decision !== "PROPOSE" ||
        works.some((w) => w.dag_binding?.organization_initiative?.manager_review))
    )
      return;
    const input: OrganizationInitiativeActionApply = {
      ...common,
      work_id: preview.work_id,
      artifact_sha256: preview.sha256
    };
    setConfirm(false);
    perform(async (signal) => {
      if (preview.manager) {
        const result = await membershipRequest<OrganizationInitiativeActionReceipt>(
          endpoint + "/action/accept",
          signal,
          "POST",
          input
        );
        if (
          result.request.work_id !== input.work_id ||
          result.request.artifact_sha256 !== input.artifact_sha256 ||
          result.due_at !== occurrence ||
          result.execution_enabled !== false
        )
          throw Error("RECEIPT_MISMATCH");
        if (!signal.aborted) {
          setReceipt(result);
          setSettled(true);
          setNotice("Решение зафиксировано. Подготовленный план не запущен.");
          reset();
        }
      } else {
        const body: OrganizationInitiativeReviewRequest = { ...input, acknowledge_cost: true };
        const result = await membershipRequest<{ work_id: string; execution_enabled: false }>(
          endpoint + "/manager-review",
          signal,
          "POST",
          body
        );
        if (!result.work_id || result.execution_enabled !== false) throw Error("RECEIPT_MISMATCH");
        await refresh(signal, project, result.work_id);
        if (!signal.aborted) setNotice("Менеджерское рассмотрение принято в Work.");
      }
    });
  };
  const cancelGrant = () => {
    if (!cancel || !cancelAllowed || settled) return;
    setCancel(false);
    perform(async (signal) => {
      const result = await membershipRequest<StarsProactiveRule>(
        endpoint + "/review",
        signal,
        "POST",
        { expected_version: rule.version, action: "cancel" }
      );
      if (
        result.id !== rule.id ||
        result.status !== "cancelled" ||
        result.version !== rule.version + 1
      )
        throw Error("CANCEL_RECEIPT_MISMATCH");
      if (!signal.aborted) {
        setSettled(true);
        setNotice("Допуск отозван. Уже завершённые результаты сохранены.");
      }
    });
  };
  const history = [
    ...(rule.action_history ?? []),
    ...(receipt && !rule.action_history?.some((a) => a.request.work_id === receipt.request.work_id)
      ? [receipt]
      : [])
  ];
  return (
    <div className={styles.panel}>
      {grant && (
        <>
          <h4>Автоматическая оценка</h4>
          <p>
            До {new Date(grant.expires_at).toLocaleString("ru-RU")} · {rule.recorded_count}/
            {grant.max_runs} оценок · политика v{grant.expected_policy_version}
          </p>
          {grant.dynamic_sources?.map((s) => (
            <p key={s.graph_id + ":" + s.node_id}>
              Источник: {s.node_id} · {s.artifact_names.join(", ") || "Состояние задачи"}
            </p>
          ))}
          {rule.automatic_run && <p>Work оценки: {rule.automatic_run.work_id}</p>}
          {rule.automatic_block_reason && (
            <p role="status">Блокировка: {rule.automatic_block_reason}</p>
          )}
          {grant.autonomous_cycle && (
            <div className={styles.panel}>
              <h4>Автономный цикл</h4>
              <p>
                {cycle ? phaseLabels[cycle.phase] : "Ожидает оценки"}
                {cycle?.reason ? " · " + cycle.reason : ""}
              </p>
              <p>
                Менеджер: {label(org, grant.autonomous_cycle.manager_assignment_id)} · до{" "}
                {grant.autonomous_cycle.max_tasks} задач ·{" "}
                {grant.autonomous_cycle.execute_tasks
                  ? "Исполнение разрешено в пределах допуска"
                  : "Только подготовка плана"}
              </p>
              <p>
                Исполнители:{" "}
                {grant.autonomous_cycle.candidate_assignment_ids
                  .map((id) => label(org, id))
                  .join(", ")}
              </p>
              {cycle?.review && <p>Work менеджера: {cycle.review.work_id}</p>}
            </div>
          )}
          {cancelAllowed && !settled && (
            <fieldset className={styles.form} disabled={disabled}>
              <label>
                <span>
                  <input
                    type="checkbox"
                    checked={cancel}
                    onChange={(e) => setCancel(e.target.checked)}
                  />{" "}
                  Подтверждаю отзыв автоматического допуска
                </span>
              </label>
              <button type="button" disabled={!cancel} onClick={cancelGrant}>
                Отменить расписание и остановить цикл
              </button>
            </fieldset>
          )}
        </>
      )}
      {history.map((a) => (
        <div key={a.request.work_id} className={styles.panel}>
          <strong>Решение менеджера: {a.report.decision}</strong>
          <p>{a.report.rationale}</p>
          <p>
            {a.task_plan
              ? "План: " + a.task_plan.plan_id + " · граф " + a.task_plan.graph_id
              : "Дополнительный план не создан."}
          </p>
          <small>
            {a.automatic_cycle ? "Автоматический допуск" : "Принято владельцем"} · {a.accepted_at}
          </small>
        </div>
      ))}
      {!current && <p>Состав организации изменился. Новые операции недоступны.</p>}
      {current && !!occurrence && !settled && (
        <details>
          <summary>Результаты оценки и рассмотрение</summary>
          <fieldset className={styles.form} disabled={disabled}>
            {!grant && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    perform(async (signal) => {
                      const result = await membershipRequest<{ items: Project[] }>(
                        "/api/v1/projects",
                        signal
                      );
                      if (!signal.aborted) setProjects(result.items);
                    })
                  }
                >
                  Загрузить проекты
                </button>
                <label>
                  Проект
                  <select
                    value={project}
                    onChange={(e) => {
                      setProject(e.target.value);
                      setLoaded(false);
                      setWorks([]);
                      setSelected("");
                      reset();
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
              </>
            )}
            <button
              type="button"
              disabled={!project}
              onClick={() => perform((signal) => refresh(signal))}
            >
              Обновить Work текущей инициативы
            </button>
            {loaded &&
              (works.length ? (
                <>
                  <label>
                    Результат
                    <select
                      value={selected}
                      onChange={(e) => {
                        setSelected(e.target.value);
                        reset();
                      }}
                    >
                      {works.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.dag_binding?.organization_initiative?.manager_review
                            ? "Менеджер"
                            : "Оценка"}{" "}
                          · {w.status}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>Критик: {work?.review?.verdict ?? "—"}</p>
                  <button type="button" disabled={!canRead} onClick={read}>
                    Прочитать проверенный результат
                  </button>
                  {preview && (
                    <div className={styles.panel}>
                      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                        {preview.text}
                      </pre>
                      <small>SHA-256: {preview.sha256}</small>
                      {reviewAllowed &&
                        (preview.manager ||
                          (preview.decision === "PROPOSE" &&
                            !works.some(
                              (w) => w.dag_binding?.organization_initiative?.manager_review
                            ))) && (
                          <>
                            <label>
                              <span>
                                <input
                                  type="checkbox"
                                  checked={confirm}
                                  onChange={(e) => setConfirm(e.target.checked)}
                                />
                                {preview.manager
                                  ? " Подтверждаю решение менеджера и подготовку плана без запуска"
                                  : " Разрешаю рассмотрение менеджером и расход модельных запросов"}
                              </span>
                            </label>
                            <button type="button" disabled={!confirm} onClick={action}>
                              {preview.manager
                                ? "Принять проверенное решение"
                                : "Передать менеджеру"}
                            </button>
                          </>
                        )}
                    </div>
                  )}
                </>
              ) : manualEvaluation ? (
                <>
                  <label>
                    Контекст оценки
                    <textarea
                      maxLength={8000}
                      value={context}
                      onChange={(e) => {
                        setContext(e.target.value);
                        reset();
                      }}
                    />
                  </label>
                  <label>
                    <span>
                      <input
                        type="checkbox"
                        checked={confirm}
                        onChange={(e) => setConfirm(e.target.checked)}
                      />{" "}
                      Разрешаю модельную оценку инициативы
                    </span>
                  </label>
                  <button type="button" disabled={!confirm} onClick={evaluate}>
                    Запустить оценку
                  </button>
                </>
              ) : (
                <p>Work пока отсутствует.</p>
              ))}
          </fieldset>
        </details>
      )}
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
      <button type="button" disabled={disabled} onClick={reload}>
        Обновить состояние инициативы
      </button>
    </div>
  );
}
