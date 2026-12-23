"use client";

import { ownerTrackRecord, rankExecutors } from "@cosmora/core/stars-browser";
import { useEffect, useRef, useState } from "react";
import type {
  OrganizationTaskPlanInput,
  OrganizationTaskPlanPage,
  OrganizationTaskPlanView,
  OrganizationTaskUpdate,
  OrganizationTaskTransfer,
  OrganizationTaskRebase,
  StarsOrganization
} from "@cosmora/contracts";
import type { AssignmentView } from "./organization-editor";
import { newId } from "./organization-layout";
import styles from "./organization.module.css";
import { OrganizationExecution } from "./organization-execution";

type View = StarsOrganization & { assignments: AssignmentView[] };
type Node = OrganizationTaskPlanInput["nodes"][number];
const statuses = {
  ready_for_review: "Можно принять отчёт",
  blocked: "Заблокировано",
  owner_accepted: "Принято владельцем",
  cancelled: "Отменено"
};
const executionBlockers = {
  RUNTIME_NOT_CONNECTED: "Исполнитель не подключён",
  STALE_ORGANIZATION_VERSION: "Состав команды изменился",
  ASSIGNMENT_UNAVAILABLE: "Должность недоступна",
  HUMAN_ASSIGNMENT: "Назначено человеку",
  AUTONOMY_A0: "Автономность A0",
  DEPENDENCIES: "Зависимости не приняты",
  TERMINAL_NODE: "Задача завершена или отменена"
};
class TaskRequestError extends Error {
  constructor(readonly status: number) {
    super("TASK_REQUEST_FAILED");
  }
}
async function request<T>(url: string, signal: AbortSignal, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body)
        })
  });
  if (!res.ok) throw new TaskRequestError(res.status);
  return res.json() as Promise<T>;
}
export function OrganizationTasks({
  organization,
  disabled,
  onAccessLost
}: {
  organization: View;
  disabled: boolean;
  onAccessLost: () => void;
}) {
  const [compare, setCompare] = useState("");
  const [title, setTitle] = useState("");
  const [nodes, setNodes] = useState<Node[]>([]);
  const [plans, setPlans] = useState<OrganizationTaskPlanPage>({ items: [], next_cursor: null });
  const [pending, setPending] = useState<OrganizationTaskPlanInput | null>(null);
  const [selection, setSelection] = useState<{
    plan: string;
    node: string;
    action: OrganizationTaskUpdate["action"];
  } | null>(null);
  const [report, setReport] = useState("");
  const [transfer, setTransfer] = useState<{
    plan: string;
    node: string;
    assignment: string;
    reason: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [refreshRequired, setRefreshRequired] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const endpoint =
    "/api/v1/stars/organizations/" + encodeURIComponent(organization.team_scope) + "/task-plans";
  const active = organization.configuration.assignments.filter((a) =>
    organization.assignments.some(
      (v) => v.assignment_id === a.id && v.available_for_future_execution
    )
  );
  useEffect(() => {
    const c = new AbortController();
    controller.current = c;
    return () => c.abort();
  }, []);
  const run = async (
    action: (signal: AbortSignal) => Promise<void>,
    failure: (error: unknown) => void
  ) => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || locked.current) return;
    locked.current = true;
    setBusy(true);
    setIssue("");
    try {
      await action(signal);
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof TaskRequestError && [401, 403, 404, 410, 423].includes(error.status))
          onAccessLost();
        else failure(error);
      }
    } finally {
      if (!signal.aborted) {
        locked.current = false;
        setBusy(false);
      }
    }
  };
  const load = (after?: string) =>
    void run(
      async (signal) => {
        const page = await request<OrganizationTaskPlanPage>(
          endpoint + (after ? "?after=" + encodeURIComponent(after) : ""),
          signal
        );
        if (signal.aborted) return;
        if (
          page.items.some(
            (p) => p.team_scope !== organization.team_scope || p.execution_enabled !== false
          )
        )
          throw Error("SCOPE_MISMATCH");
        setPlans((previous) => ({
          items: after
            ? [
                ...previous.items,
                ...page.items.filter((p) => !previous.items.some((q) => q.id === p.id))
              ]
            : page.items,
          next_cursor: page.next_cursor
        }));
        if (!after) {
          setRefreshRequired(false);
          setSelection(null);
          setTransfer(null);
        }
      },
      () => setIssue("Не удалось загрузить планы.")
    );
  const putPlan = (plan: OrganizationTaskPlanView) => {
    if (plan.team_scope !== organization.team_scope || plan.execution_enabled !== false)
      throw Error("SCOPE_MISMATCH");
    setPlans((previous) => ({
      ...previous,
      items: [plan, ...previous.items.filter((p) => p.id !== plan.id)]
    }));
  };
  const create = () => {
    if (
      disabled ||
      (!pending &&
        (!title.trim() ||
          !nodes.length ||
          nodes.some((n) => !n.title.trim() || !n.goal.trim() || !n.assignment_id)))
    )
      return;
    const input = pending ?? {
      client_request_id: newId(),
      expected_version: organization.version,
      title,
      nodes
    };
    void run(
      async (signal) => {
        setPending(input);
        const plan = await request<OrganizationTaskPlanView>(endpoint, signal, input);
        if (signal.aborted) return;
        if (plan.input.client_request_id !== input.client_request_id)
          throw Error("RECEIPT_MISMATCH");
        putPlan(plan);
        setPending(null);
        setTitle("");
        setNodes([]);
      },
      (error) => {
        if (error instanceof TaskRequestError && [400, 422].includes(error.status)) {
          setPending(null);
          setIssue("Проверьте задачи, должности и зависимости.");
        } else
          setIssue(
            "Сохранение не подтверждено. Повторите тот же запрос; при новой версии обновите организацию."
          );
      }
    );
  };
  const update = () => {
    const plan = plans.items.find((p) => p.id === selection?.plan);
    if (!plan || !selection || !report.trim() || disabled || refreshRequired) return;
    const body: OrganizationTaskUpdate = {
      expected_plan_version: plan.version,
      expected_organization_version: organization.version,
      node_id: selection.node,
      action: selection.action,
      report
    };
    void run(
      async (signal) => {
        const next = await request<OrganizationTaskPlanView>(
          endpoint + "/" + encodeURIComponent(plan.id) + "/report",
          signal,
          body
        );
        if (signal.aborted) return;
        if (next.id !== plan.id || next.version !== plan.version + 1)
          throw Error("RECEIPT_MISMATCH");
        putPlan(next);
        setSelection(null);
        setReport("");
      },
      () => {
        setRefreshRequired(true);
        setIssue("Решение не подтверждено. Загрузите планы перед повтором.");
      }
    );
  };
  const transferTask = () => {
    const plan = plans.items.find((p) => p.id === transfer?.plan);
    if (
      !plan ||
      !transfer ||
      !transfer.assignment ||
      !transfer.reason.trim() ||
      disabled ||
      refreshRequired
    )
      return;
    const body: OrganizationTaskTransfer = {
      expected_plan_version: plan.version,
      expected_organization_version: organization.version,
      node_id: transfer.node,
      assignment_id: transfer.assignment,
      reason: transfer.reason,
      confirm: true
    };
    void run(
      async (signal) => {
        const next = await request<OrganizationTaskPlanView>(
          endpoint + "/" + encodeURIComponent(plan.id) + "/transfer",
          signal,
          body
        );
        if (signal.aborted) return;
        const receipt = next.transfers?.at(-1);
        if (
          next.id !== plan.id ||
          next.version !== plan.version + 1 ||
          receipt?.node_id !== body.node_id ||
          receipt?.to_assignment_id !== body.assignment_id ||
          next.nodes.find((n) => n.node_id === body.node_id)?.assignment_id !== body.assignment_id
        )
          throw Error("RECEIPT_MISMATCH");
        putPlan(next);
        setTransfer(null);
        setIssue("Передача поручения подтверждена.");
      },
      () => {
        setRefreshRequired(true);
        setIssue(
          "Передача не подтверждена. Обновите планы. Для уже подготовленного графа используйте управление исполнением."
        );
      }
    );
  };
  const rebasePlan = (plan: OrganizationTaskPlanView) => {
    if (
      disabled ||
      refreshRequired ||
      !window.confirm("Подтвердить оставшиеся поручения в актуальном составе команды?")
    )
      return;
    const body: OrganizationTaskRebase = {
      expected_plan_version: plan.version,
      expected_organization_version: organization.version,
      confirm: true
    };
    void run(
      async (signal) => {
        const next = await request<OrganizationTaskPlanView>(
          endpoint + "/" + encodeURIComponent(plan.id) + "/rebase",
          signal,
          body
        );
        if (signal.aborted) return;
        if (
          next.id !== plan.id ||
          next.version !== plan.version + 1 ||
          next.organization_version !== organization.version ||
          next.rebases?.at(-1)?.to_organization_version !== organization.version
        )
          throw Error("RECEIPT_MISMATCH");
        putPlan(next);
        setIssue("План подтверждён для актуального состава команды.");
      },
      () => {
        setRefreshRequired(true);
        setIssue("План не подтверждён: проверьте исполнителей, версию и наличие графа исполнения.");
      }
    );
  };
  const transferTargets = (assignmentId: string) => {
    const source = organization.configuration.assignments.find((a) => a.id === assignmentId);
    return active.filter(
      (a) =>
        a.participant_id !== source?.participant_id &&
        organization.configuration.participants.some(
          (p) => p.id === a.participant_id && p.kind === "agent"
        )
    );
  };
  const selectedNode = nodes.find((n) => n.id === compare);
  const shortlist = selectedNode
    ? rankExecutors(
        organization,
        selectedNode.title + " " + selectedNode.goal,
        ownerTrackRecord(organization, plans.items),
        nodes.filter((n) => n.id !== compare)
      ).slice(0, 3)
    : [];
  return (
    <section className={styles.panel} aria-label="Поручения организации">
      <h2>Новый план</h2>
      <p className={styles.muted}>
        Добавьте задачи, выберите исполнителей и укажите порядок работы. Запуск подтверждается
        отдельно.
      </p>
      <fieldset className={styles.form} disabled={disabled || busy}>
        <label>
          Название плана
          <input
            placeholder="Например, запуск продукта"
            maxLength={160}
            value={title}
            disabled={Boolean(pending)}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        {nodes.map((node, index) => (
          <fieldset className={styles.form} key={node.id} disabled={Boolean(pending)}>
            <legend>Задача {index + 1}</legend>
            <label>
              Название задачи
              <input
                maxLength={160}
                value={node.title}
                onChange={(e) =>
                  setNodes((all) =>
                    all.map((n) => (n.id === node.id ? { ...n, title: e.target.value } : n))
                  )
                }
              />
            </label>
            <label>
              Цель задачи
              <textarea
                maxLength={4000}
                value={node.goal}
                onChange={(e) =>
                  setNodes((all) =>
                    all.map((n) => (n.id === node.id ? { ...n, goal: e.target.value } : n))
                  )
                }
              />
            </label>
            <label>
              Должность исполнителя
              <select
                value={node.assignment_id}
                onChange={(e) =>
                  setNodes((all) =>
                    all.map((n) => (n.id === node.id ? { ...n, assignment_id: e.target.value } : n))
                  )
                }
              >
                {active.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title} ·{" "}
                    {
                      organization.configuration.departments.find((d) => d.id === a.department_id)
                        ?.name
                    }
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              aria-expanded={compare === node.id}
              onClick={() => setCompare(compare === node.id ? "" : node.id)}
            >
              {compare === node.id ? "Скрыть сравнение" : "Подобрать исполнителя"}
            </button>
            {compare === node.id && (
              <div aria-label="Сравнение исполнителей" role="group" className={styles.form}>
                <p className={styles.muted}>
                  Учитываются профиль, отчёты, принятые владельцем в загруженных планах команды, и
                  открытые задачи. Отмена не считается неудачей.
                </p>
                {!shortlist.length && (
                  <p>Нет доступных исполнителей с автономностью A2 или выше.</p>
                )}
                {shortlist.length > 0 && !shortlist.some((r) => r.fit || r.similar) && (
                  <p>Совпадений по теме нет. Показаны наименее загруженные агенты.</p>
                )}
                {shortlist.map((r) => {
                  const position = active.find((a) => a.id === r.assignment_id)!;
                  const name = organization.configuration.participants.find(
                    (p) => p.id === position.participant_id
                  )?.name;
                  return (
                    <div key={r.assignment_id}>
                      <b>
                        {name} · {position.title}
                      </b>
                      <p>
                        Совпадений в профиле {r.fit} · принято {r.accepted}, из них по теме{" "}
                        {r.similar} · в работе и плане {r.load}
                      </p>
                      <button
                        type="button"
                        disabled={node.assignment_id === r.assignment_id}
                        onClick={() =>
                          setNodes((all) =>
                            all.map((n) =>
                              n.id === node.id ? { ...n, assignment_id: r.assignment_id } : n
                            )
                          )
                        }
                      >
                        {node.assignment_id === r.assignment_id ? "Выбран" : "Назначить"} · {name}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <p>Зависимости от предыдущих задач</p>
            {nodes.slice(0, index).map((other) => (
              <label key={other.id}>
                <span>
                  <input
                    type="checkbox"
                    checked={node.depends_on.includes(other.id)}
                    onChange={(e) =>
                      setNodes((all) =>
                        all.map((n) =>
                          n.id === node.id
                            ? {
                                ...n,
                                depends_on: e.target.checked
                                  ? [...n.depends_on, other.id]
                                  : n.depends_on.filter((id) => id !== other.id)
                              }
                            : n
                        )
                      )
                    }
                  />
                  {other.title || other.id}
                </span>
              </label>
            ))}
          </fieldset>
        ))}
        <button
          type="button"
          disabled={Boolean(pending) || !active.length || nodes.length >= 32}
          onClick={() =>
            setNodes((all) => [
              ...all,
              { id: newId(), title: "", goal: "", assignment_id: active[0]!.id, depends_on: [] }
            ])
          }
        >
          Добавить задачу
        </button>
        <button
          type="button"
          disabled={!pending && (!nodes.length || !title.trim())}
          onClick={create}
        >
          {pending ? "Повторить сохранение плана" : "Сохранить план поручений"}
        </button>
      </fieldset>
      {issue && <p className={styles.notice}>{issue}</p>}
      <button type="button" disabled={busy} onClick={() => load()}>
        Показать планы команды
      </button>
      {plans.items.map((plan) => (
        <section key={plan.id} className={styles.panel}>
          <h3>{plan.input.title}</h3>
          <p className={styles.muted}>
            Версия плана {plan.version} · план сам по себе не разрешает исполнение
          </p>
          {plan.organization_version !== organization.version &&
            !plan.manager_origin &&
            !plan.initiative_origin &&
            !plan.meeting_turn_origin &&
            plan.nodes.some((n) => n.status === "ready_for_review" || n.status === "blocked") && (
              <button
                type="button"
                disabled={disabled || busy || refreshRequired}
                onClick={() => rebasePlan(plan)}
              >
                Подтвердить план для нового состава
              </button>
            )}
          {(plan.rebases ?? []).map((r) => (
            <p key={r.plan_version} className={styles.muted}>
              Подтверждён состав {r.from_organization_version} → {r.to_organization_version}
            </p>
          ))}
          {plan.nodes.map((node) => (
            <div key={node.node_id}>
              <strong>
                {plan.input.nodes.find((n) => n.id === node.node_id)?.title} ·{" "}
                {statuses[node.status]}
              </strong>
              <p>
                {node.reason === "DEPENDENCIES"
                  ? "Ожидает приёмки зависимостей."
                  : node.reason === "ASSIGNMENT_UNAVAILABLE"
                    ? "Должность недоступна."
                    : ""}
              </p>
              <p className={styles.muted}>
                Предпроверка запуска:{" "}
                {node.execution_preflight.blockers
                  .map((reason) => executionBlockers[reason])
                  .join("; ")}
              </p>
              <p className={styles.muted}>
                Исполнитель:{" "}
                {organization.configuration.assignments.find((a) => a.id === node.assignment_id)
                  ?.title ?? node.assignment_id}
              </p>
              {(plan.transfers ?? [])
                .filter((r) => r.node_id === node.node_id)
                .map((r) => (
                  <p key={r.plan_version} className={styles.muted}>
                    Передача: {r.from_assignment_id} → {r.to_assignment_id} · {r.reason}
                  </p>
                ))}
              {plan.reports
                .filter((r) => r.node_id === node.node_id)
                .map((r) => (
                  <p key={r.node_id}>{r.report}</p>
                ))}
              {["ready_for_review", "blocked"].includes(node.status) &&
                plan.organization_version === organization.version &&
                transferTargets(node.assignment_id).length > 0 && (
                  <button
                    type="button"
                    disabled={disabled || busy || refreshRequired}
                    onClick={() => {
                      setSelection(null);
                      setTransfer({
                        plan: plan.id,
                        node: node.node_id,
                        assignment: "",
                        reason: ""
                      });
                    }}
                  >
                    Передать поручение
                  </button>
                )}
              {transfer?.plan === plan.id && transfer.node === node.node_id && (
                <fieldset className={styles.form} disabled={disabled || busy || refreshRequired}>
                  <label>
                    Новый исполнитель
                    <select
                      value={transfer.assignment}
                      onChange={(e) => setTransfer({ ...transfer, assignment: e.target.value })}
                    >
                      <option value="">Выберите агента</option>
                      {transferTargets(node.assignment_id).map((a) => (
                        <option key={a.id} value={a.id}>
                          {
                            organization.configuration.participants.find(
                              (p) => p.id === a.participant_id
                            )?.name
                          }{" "}
                          · {a.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Причина передачи
                    <textarea
                      maxLength={4000}
                      value={transfer.reason}
                      onChange={(e) => setTransfer({ ...transfer, reason: e.target.value })}
                    />
                  </label>
                  <p className={styles.muted}>
                    Только для поручений без подготовленного графа исполнения.
                  </p>
                  <button
                    type="button"
                    disabled={!transfer.assignment || !transfer.reason.trim()}
                    onClick={transferTask}
                  >
                    Подтвердить передачу
                  </button>
                  <button type="button" onClick={() => setTransfer(null)}>
                    Отмена
                  </button>
                </fieldset>
              )}
              {node.status === "ready_for_review" && (
                <button
                  type="button"
                  disabled={disabled || busy || refreshRequired}
                  onClick={() => {
                    setTransfer(null);
                    setSelection({ plan: plan.id, node: node.node_id, action: "accept_report" });
                    setReport("");
                  }}
                >
                  Принять ручной отчёт
                </button>
              )}
              {["ready_for_review", "blocked"].includes(node.status) && (
                <button
                  type="button"
                  disabled={disabled || busy || refreshRequired}
                  onClick={() => {
                    setTransfer(null);
                    setSelection({ plan: plan.id, node: node.node_id, action: "cancel" });
                    setReport("");
                  }}
                >
                  Отменить задачу
                </button>
              )}
            </div>
          ))}
          <OrganizationExecution
            key={plan.id + ":" + plan.version}
            organization={organization}
            plan={plan}
            disabled={disabled || busy || refreshRequired}
          />
          {selection?.plan === plan.id && (
            <fieldset className={styles.form} disabled={disabled || busy || refreshRequired}>
              <label>
                Отчёт или причина отмены
                <textarea
                  maxLength={4000}
                  value={report}
                  onChange={(e) => setReport(e.target.value)}
                />
              </label>
              <button type="button" disabled={!report.trim()} onClick={update}>
                Подтвердить решение владельца
              </button>
            </fieldset>
          )}
        </section>
      ))}
      {plans.next_cursor && (
        <button type="button" disabled={busy} onClick={() => load(plans.next_cursor!)}>
          Ещё планы
        </button>
      )}
    </section>
  );
}
