"use client";

import { useEffect, useRef, useState } from "react";
import type {
  StarsOrganization,
  StarsProactiveInput,
  StarsProactivePage,
  StarsProactiveRule
} from "@cosmora/contracts";
import type { AssignmentView } from "./organization-editor";
import { MemberRequestError, membershipRequest } from "./organization-members";
import { newId } from "./organization-layout";
import styles from "./organization.module.css";
import { InitiativeAutomationSetup, InitiativeExecution } from "./organization-initiative-runtime";

const statuses: Record<StarsProactiveRule["status"], string> = {
  scheduled: "Ожидает срока",
  pending_review: "Предложение ожидает решения",
  completed: "Рассмотрено",
  cancelled: "Отменено",
  blocked: "Заблокировано"
};
export function OrganizationInitiatives({
  organization,
  disabled,
  onAccessLost,
  refreshOnOpen = false,
  participantId
}: {
  organization: StarsOrganization & { assignments: AssignmentView[] };
  disabled: boolean;
  onAccessLost: () => void;
  refreshOnOpen?: boolean;
  participantId?: string;
}) {
  const [assignment, setAssignment] = useState("");
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [due, setDue] = useState("");
  const [mode, setMode] = useState<StarsProactiveInput["mode"]>("once");
  const [pending, setPending] = useState<StarsProactiveInput | null>(null);
  const [page, setPage] = useState<StarsProactivePage>({ items: [], next_cursor: null });
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const controller = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const url =
    "/api/v1/stars/organizations/" + encodeURIComponent(organization.team_scope) + "/initiatives";
  const eligible = organization.configuration.assignments.filter(
    (a) =>
      (!participantId || a.participant_id === participantId) &&
      organization.configuration.participants.some(
        (p) => p.id === a.participant_id && p.kind === "agent" && p.initiative_policy !== "disabled"
      ) &&
      organization.assignments.some(
        (v) =>
          v.assignment_id === a.id &&
          v.available_for_future_execution &&
          Number(v.effective_autonomy_ceiling.slice(1)) >= 2
      )
  );
  useEffect(() => {
    const c = new AbortController();
    controller.current = c;
    return () => c.abort();
  }, []);
  const run = async (
    fn: (signal: AbortSignal) => Promise<void>,
    failure: (error: unknown) => void = () => setIssue("Запрос не подтверждён. Обновите список.")
  ) => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue("");
    try {
      await fn(signal);
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof MemberRequestError && [401, 403, 404, 423].includes(error.status))
          onAccessLost();
        else failure(error);
      }
    } finally {
      if (!signal.aborted) {
        lock.current = false;
        setBusy(false);
      }
    }
  };
  const load = (after?: string) =>
    void run(async (signal) => {
      const query = new URLSearchParams();
      if (after) query.set("after", after);
      if (participantId) query.set("participant_id", participantId);
      const next = await membershipRequest<StarsProactivePage>(
        url + (query.size ? "?" + query.toString() : ""),
        signal
      );
      if (signal.aborted) return;
      if (
        next.items.some(
          (r) => r.team_scope !== organization.team_scope || r.execution_enabled !== false
        )
      )
        throw Error("SCOPE_MISMATCH");
      setPage((old) => ({
        items: after
          ? [...old.items, ...next.items.filter((r) => !old.items.some((x) => x.id === r.id))]
          : next.items,
        next_cursor: next.next_cursor
      }));
    });
  useEffect(() => {
    if (refreshOnOpen) load();
  }, [refreshOnOpen, url]);

  const put = (rule: StarsProactiveRule) => {
    if (rule.team_scope !== organization.team_scope || rule.execution_enabled !== false)
      throw Error("SCOPE_MISMATCH");
    setPage((old) => ({ ...old, items: [rule, ...old.items.filter((r) => r.id !== rule.id)] }));
  };
  const create = () => {
    if (disabled) return;
    const date = Date.parse(due);
    if (
      !pending &&
      (!Number.isFinite(date) || date <= Date.now() || !assignment || !title.trim() || !goal.trim())
    )
      return;
    const input = pending ?? {
      client_request_id: newId(),
      expected_organization_version: organization.version,
      assignment_id: assignment,
      title,
      goal,
      due_at: new Date(date).toISOString(),
      mode
    };
    void run(
      async (signal) => {
        setPending(input);
        const rule = await membershipRequest<StarsProactiveRule>(url, signal, "POST", input);
        if (signal.aborted) return;
        if (rule.input.client_request_id !== input.client_request_id)
          throw Error("RECEIPT_MISMATCH");
        put(rule);
        setPending(null);
        setTitle("");
        setGoal("");
      },
      (error) => {
        if (error instanceof MemberRequestError && [400, 409, 422].includes(error.status))
          setPending(null);
        setIssue(
          "Расписание не подтверждено. Проверьте срок, автономность и версию; при сетевом сбое повторите запрос."
        );
      }
    );
  };
  return (
    <section className={styles.panel} aria-label="Инициативы организации">
      <h2>{participantId ? "Расписание агента" : "Инициативы по расписанию"}</h2>
      <p className={styles.muted}>
        Обычное расписание создаёт предложение без модельных запросов. Автоматическая оценка и
        автономный цикл требуют отдельного ограниченного допуска. Ежедневный повтор фиксирован в
        UTC.
      </p>
      <fieldset className={styles.form} disabled={disabled || busy}>
        <label>
          Должность агента
          <select
            disabled={Boolean(pending)}
            value={assignment}
            onChange={(e) => setAssignment(e.target.value)}
          >
            <option value="">Выберите A2 или выше</option>
            {eligible.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title} ·{" "}
                {organization.configuration.departments.find((d) => d.id === a.department_id)?.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Название инициативы
          <input
            disabled={Boolean(pending)}
            maxLength={160}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          Предлагаемое поручение
          <textarea
            disabled={Boolean(pending)}
            maxLength={2000}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
        </label>
        <label>
          Первый срок (местное время)
          <input
            type="datetime-local"
            disabled={Boolean(pending)}
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
        </label>
        <label>
          Повтор
          <select
            disabled={Boolean(pending)}
            value={mode}
            onChange={(e) => setMode(e.target.value === "daily" ? "daily" : "once")}
          >
            <option value="once">Однократно</option>
            <option value="daily">Ежедневно</option>
          </select>
        </label>
        <button
          type="button"
          disabled={!pending && (!assignment || !title.trim() || !goal.trim() || !due)}
          onClick={create}
        >
          {pending ? "Повторить сохранение" : "Запланировать инициативу"}
        </button>
      </fieldset>
      <InitiativeAutomationSetup
        {...(participantId ? { participantId } : {})}
        organization={organization}
        disabled={disabled || busy || Boolean(pending)}
        run={run}
        put={put}
      />
      {issue && <p className={styles.notice}>{issue}</p>}
      <button type="button" disabled={busy} onClick={() => load()}>
        Обновить инициативы
      </button>
      {page.items
        .filter(
          (rule) =>
            !participantId ||
            organization.configuration.assignments.some(
              (a) => a.id === rule.input.assignment_id && a.participant_id === participantId
            )
        )
        .map((rule) => (
          <section key={rule.id} className={styles.panel}>
            <strong>
              {rule.input.title} · {statuses[rule.status]}
            </strong>
            <p>{rule.input.goal}</p>
            <small>
              Срок: {rule.due_at} · Предложений: {rule.recorded_count} ·{" "}
              {rule.input.automatic_evaluation
                ? "Ограниченный автоматический допуск"
                : "Ручной режим"}
            </small>
            {rule.occurrence && <p>Последняя запись: {rule.occurrence.recorded_at}</p>}
            <InitiativeExecution
              key={rule.id + ":" + rule.version}
              rule={rule}
              organization={organization}
              disabled={disabled || busy}
              run={run}
              reload={() => load()}
            />
            {(["dismiss", "cancel"] as const)
              .filter((action) =>
                action === "dismiss"
                  ? rule.status === "pending_review" && !rule.input.automatic_evaluation
                  : !rule.input.automatic_evaluation &&
                    !["cancelled", "completed"].includes(rule.status)
              )
              .map((action) => (
                <button
                  key={action}
                  type="button"
                  disabled={disabled || busy}
                  onClick={() =>
                    void run(async (signal) => {
                      const next = await membershipRequest<StarsProactiveRule>(
                        url + "/" + encodeURIComponent(rule.id) + "/review",
                        signal,
                        "POST",
                        { expected_version: rule.version, action }
                      );
                      if (signal.aborted) return;
                      if (next.id !== rule.id || next.version !== rule.version + 1)
                        throw Error("RECEIPT_MISMATCH");
                      put(next);
                    })
                  }
                >
                  {action === "dismiss" ? "Отметить рассмотренным" : "Отменить расписание"}
                </button>
              ))}
          </section>
        ))}
      {page.next_cursor && (
        <button type="button" disabled={busy} onClick={() => load(page.next_cursor!)}>
          Ещё инициативы
        </button>
      )}
    </section>
  );
}
