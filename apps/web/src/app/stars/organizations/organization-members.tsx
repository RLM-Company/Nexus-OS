"use client";

import { useEffect, useRef, useState } from "react";
import type {
  OrganizationMembership,
  OrganizationMemberPage,
  StarsOrganization
} from "@cosmora/contracts";
import type { AssignmentView } from "./organization-editor";
import styles from "./organization.module.css";

export class MemberRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string
  ) {
    super("MEMBERSHIP_REQUEST_FAILED");
  }
}
export async function membershipRequest<T>(
  url: string,
  signal: AbortSignal,
  method = "GET",
  body?: unknown
): Promise<T> {
  const response = await fetch(url, {
    method,
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  });
  if (!response.ok) {
    const data: unknown =
      response.status === 409 ? await response.json().catch(() => undefined) : undefined;
    const code =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : undefined;
    throw new MemberRequestError(response.status, code);
  }
  return response.json() as Promise<T>;
}
export function OrganizationMembers({
  organization,
  disabled,
  onAccessLost
}: {
  organization: StarsOrganization & { assignments: AssignmentView[] };
  disabled: boolean;
  onAccessLost: () => void;
}) {
  const [account, setAccount] = useState("");
  const [assignment, setAssignment] = useState("");
  const [page, setPage] = useState<OrganizationMemberPage>({ items: [], next_cursor: null });
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const url =
    "/api/v1/stars/organizations/" + encodeURIComponent(organization.team_scope) + "/members";
  const positions = organization.configuration.assignments.filter(
    (a) =>
      organization.configuration.participants.some(
        (p) => p.id === a.participant_id && p.kind === "human"
      ) &&
      organization.assignments.some(
        (v) => v.assignment_id === a.id && v.available_for_future_execution
      )
  );
  useEffect(() => {
    const c = new AbortController();
    controller.current = c;
    return () => c.abort();
  }, []);
  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue("");
    try {
      await action(signal);
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof MemberRequestError && [401, 403, 423].includes(error.status))
          onAccessLost();
        else
          setIssue(
            "Операция не подтверждена. Проверьте аккаунт, должность и версию структуры, обновите список."
          );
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
      const next = await membershipRequest<OrganizationMemberPage>(
        url + (after ? "?after=" + encodeURIComponent(after) : ""),
        signal
      );
      if (signal.aborted) return;
      if (next.items.some((m) => m.team_scope !== organization.team_scope))
        throw Error("SCOPE_MISMATCH");
      setPage((old) => ({
        items: after
          ? [...old.items, ...next.items.filter((m) => !old.items.some((x) => x.id === m.id))]
          : next.items,
        next_cursor: next.next_cursor
      }));
    });
  const put = (m: OrganizationMembership) => {
    if (m.team_scope !== organization.team_scope) throw Error("SCOPE_MISMATCH");
    setPage((old) => ({ ...old, items: [m, ...old.items.filter((x) => x.id !== m.id)] }));
  };
  return (
    <section className={styles.panel} aria-label="Сотрудники организации">
      <h2>Пригласить коллегу</h2>
      <p className={styles.muted}>
        Коллега получит доступ после принятия приглашения. При изменении структуры команды его
        потребуется пригласить заново.
      </p>
      <fieldset className={styles.form} disabled={disabled || busy}>
        <label>
          ID аккаунта сотрудника
          <input value={account} maxLength={128} onChange={(e) => setAccount(e.target.value)} />
        </label>
        <label>
          Должность в команде
          <select value={assignment} onChange={(e) => setAssignment(e.target.value)}>
            <option value="">Выберите должность</option>
            {positions.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title} ·{" "}
                {organization.configuration.departments.find((d) => d.id === a.department_id)?.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={!account.trim() || !assignment}
          onClick={() =>
            void run(async (signal) => {
              const m = await membershipRequest<OrganizationMembership>(url, signal, "POST", {
                account_id: account.trim(),
                assignment_id: assignment,
                expected_version: organization.version
              });
              if (signal.aborted) return;
              if (m.account_id !== account.trim() || m.assignment_id !== assignment)
                throw Error("RECEIPT_MISMATCH");
              put(m);
              setAccount("");
              setAssignment("");
            })
          }
        >
          Создать приглашение
        </button>
      </fieldset>
      {issue && <p className={styles.notice}>{issue}</p>}
      <button type="button" disabled={busy} onClick={() => load()}>
        Загрузить сотрудников
      </button>
      {page.items.map((m) => (
        <div key={m.id}>
          <p>
            {m.account_id} · {m.assignment_title} ·{" "}
            {m.status === "active" ? "Принято" : m.status === "revoked" ? "Отозвано" : "Приглашён"}
          </p>
          {m.status !== "revoked" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!window.confirm("Отозвать доступ к должности?")) return;
                void run(async (signal) => {
                  const next = await membershipRequest<OrganizationMembership>(
                    url + "/" + encodeURIComponent(m.id),
                    signal,
                    "DELETE"
                  );
                  if (signal.aborted) return;
                  if (next.id !== m.id || next.status !== "revoked")
                    throw Error("RECEIPT_MISMATCH");
                  put(next);
                });
              }}
            >
              Отозвать доступ
            </button>
          )}
        </div>
      ))}
      {page.next_cursor && (
        <button type="button" disabled={busy} onClick={() => load(page.next_cursor!)}>
          Ещё сотрудники
        </button>
      )}
    </section>
  );
}
