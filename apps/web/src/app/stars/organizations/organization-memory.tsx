"use client";

import { useEffect, useRef, useState } from "react";
import type {
  OrganizationMemoryCreate,
  OrganizationMemoryEntry,
  OrganizationMemoryPage,
  OrganizationMemoryScope,
  OrganizationMemberPage,
  StarsOrganization
} from "@cosmora/contracts";
import { MemberRequestError, membershipRequest } from "./organization-members";
import { newId } from "./organization-layout";
import styles from "./organization.module.css";

const kinds = {
  fact: "Факт (запись владельца)",
  decision: "Решение",
  constraint: "Ограничение",
  hypothesis: "Гипотеза",
  preference: "Предпочтение"
};
type Kind = OrganizationMemoryCreate["kind"];
export function OrganizationMemory({
  organization,
  disabled,
  onAccessLost
}: {
  organization: StarsOrganization;
  disabled: boolean;
  onAccessLost: () => void;
}) {
  const [page, setPage] = useState<OrganizationMemoryPage>({ items: [], next_cursor: null });
  const [members, setMembers] = useState<OrganizationMemberPage>({ items: [], next_cursor: null });
  const [selected, setSelected] = useState<OrganizationMemoryEntry | null>(null);
  const [scope, setScope] = useState<OrganizationMemoryScope>({ kind: "organization" });
  const [kind, setKind] = useState<Kind>("decision");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [grants, setGrants] = useState<string[]>([]);
  const [pending, setPending] = useState<OrganizationMemoryCreate | null>(null);
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const base = "/api/v1/stars/organizations/" + encodeURIComponent(organization.team_scope);
  const url = base + "/memory";
  useEffect(() => {
    const c = new AbortController();
    controller.current = c;
    return () => c.abort();
  }, []);
  const run = async (
    fn: (signal: AbortSignal) => Promise<void>,
    failure: (error: unknown) => void = () => setIssue("Запрос не подтверждён.")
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
        if (error instanceof MemberRequestError && [401, 403, 423].includes(error.status))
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
  const reset = () => {
    setSelected(null);
    setScope({ kind: "organization" });
    setKind("decision");
    setTitle("");
    setContent("");
    setGrants([]);
    setStale(false);
  };
  const edit = (entry: OrganizationMemoryEntry) => {
    setSelected(entry);
    setScope(entry.scope);
    setKind(entry.kind);
    setTitle(entry.title);
    setContent(entry.content);
    setGrants(entry.shared_membership_ids);
    setStale(false);
  };
  const load = (after?: string) =>
    void run(async (signal) => {
      const next = await membershipRequest<OrganizationMemoryPage>(
        url + (after ? "?after=" + encodeURIComponent(after) : ""),
        signal
      );
      if (signal.aborted) return;
      if (next.items.some((e) => e.team_scope !== organization.team_scope))
        throw Error("SCOPE_MISMATCH");
      setPage((old) => ({
        items: after
          ? [...old.items, ...next.items.filter((e) => !old.items.some((x) => x.id === e.id))]
          : next.items,
        next_cursor: next.next_cursor
      }));
      if (!after && !pending) reset();
    });
  const loadMembers = (after?: string) =>
    void run(async (signal) => {
      const next = await membershipRequest<OrganizationMemberPage>(
        base + "/members" + (after ? "?after=" + encodeURIComponent(after) : ""),
        signal
      );
      if (signal.aborted) return;
      if (next.items.some((m) => m.team_scope !== organization.team_scope))
        throw Error("SCOPE_MISMATCH");
      setMembers((old) => ({
        items: after
          ? [...old.items, ...next.items.filter((m) => !old.items.some((x) => x.id === m.id))]
          : next.items,
        next_cursor: next.next_cursor
      }));
    });
  const allowed = members.items.filter((m) => {
    const a = organization.configuration.assignments.find((x) => x.id === m.assignment_id);
    return (
      m.status === "active" &&
      m.organization_version === organization.version &&
      a &&
      (scope.kind === "organization" ||
        (scope.kind === "assignment"
          ? a.id === scope.assignment_id
          : a.department_id === scope.department_id))
    );
  });
  const put = (entry: OrganizationMemoryEntry) => {
    if (entry.team_scope !== organization.team_scope) throw Error("SCOPE_MISMATCH");
    setPage((old) => ({ ...old, items: [entry, ...old.items.filter((e) => e.id !== entry.id)] }));
  };
  const save = () => {
    if (disabled || stale || (!pending && (!title.trim() || !content.trim()))) return;
    const fields = {
      kind,
      title,
      content,
      shared_membership_ids: grants,
      expected_organization_version: organization.version
    };
    const input = pending ?? { ...fields, scope, client_request_id: newId() };
    void run(
      async (signal) => {
        if (!selected) setPending(input);
        const entry = selected
          ? await membershipRequest<OrganizationMemoryEntry>(
              url + "/" + encodeURIComponent(selected.id),
              signal,
              "PUT",
              { ...fields, expected_version: selected.version }
            )
          : await membershipRequest<OrganizationMemoryEntry>(url, signal, "POST", input);
        if (signal.aborted) return;
        if (selected && (entry.id !== selected.id || entry.version !== selected.version + 1))
          throw Error("RECEIPT_MISMATCH");
        put(entry);
        setPending(null);
        edit(entry);
      },
      (error) => {
        if (error instanceof MemberRequestError && [400, 409, 422].includes(error.status))
          setPending(null);
        if (selected) setStale(true);
        setIssue(
          "Запись не подтверждена. Проверьте версию, область, адресатов и отсутствие секретов. При сбое создания можно повторить тот же запрос."
        );
      }
    );
  };
  const scopeLabel = (value: OrganizationMemoryScope) =>
    value.kind === "organization"
      ? "Вся организация"
      : value.kind === "department"
        ? (organization.configuration.departments.find((d) => d.id === value.department_id)?.name ??
          value.department_id)
        : (organization.configuration.assignments.find((a) => a.id === value.assignment_id)
            ?.title ?? value.assignment_id);
  return (
    <section className={styles.panel} aria-label="Память организации">
      <h2>Память организации</h2>
      <p className={styles.muted}>
        Ручные знания владельца. По умолчанию запись закрыта; область сама по себе не даёт доступа.
        Только явно выбранные активные членства могут читать запись.
      </p>
      <button type="button" disabled={busy} onClick={() => load()}>
        Загрузить память
      </button>
      <button type="button" disabled={busy || Boolean(pending)} onClick={reset}>
        Новая запись
      </button>
      {page.items.map((entry) => (
        <button
          key={entry.id}
          type="button"
          disabled={busy || Boolean(pending)}
          aria-pressed={selected?.id === entry.id}
          onClick={() => edit(entry)}
        >
          {entry.title} · {scopeLabel(entry.scope)} · v{entry.version}
        </button>
      ))}
      {page.next_cursor && (
        <button type="button" disabled={busy} onClick={() => load(page.next_cursor!)}>
          Ещё записи
        </button>
      )}
      {issue && <p className={styles.notice}>{issue}</p>}
      <fieldset className={styles.form} disabled={disabled || busy || stale}>
        <label>
          Область памяти
          <select
            disabled={Boolean(selected || pending)}
            value={
              scope.kind === "organization"
                ? "org"
                : scope.kind === "department"
                  ? "d:" + scope.department_id
                  : "a:" + scope.assignment_id
            }
            onChange={(e) => {
              const value = e.target.value;
              setScope(
                value === "org"
                  ? { kind: "organization" }
                  : value.startsWith("d:")
                    ? { kind: "department", department_id: value.slice(2) }
                    : { kind: "assignment", assignment_id: value.slice(2) }
              );
              setGrants([]);
            }}
          >
            <option value="org">Вся организация</option>
            {organization.configuration.departments.map((d) => (
              <option key={"d:" + d.id} value={"d:" + d.id}>
                Подразделение: {d.name}
              </option>
            ))}
            {organization.configuration.assignments.map((a) => (
              <option key={"a:" + a.id} value={"a:" + a.id}>
                Должность: {a.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Тип знания
          <select
            disabled={Boolean(pending)}
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind)}
          >
            {Object.entries(kinds).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Название знания
          <input
            disabled={Boolean(pending)}
            maxLength={160}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          Содержание знания
          <textarea
            disabled={Boolean(pending)}
            maxLength={4000}
            value={content}
            onChange={(e) => setContent(e.target.value)}
          />
        </label>
        <button type="button" disabled={Boolean(pending)} onClick={() => loadMembers()}>
          Загрузить получателей доступа
        </button>
        {members.next_cursor && (
          <button
            type="button"
            disabled={Boolean(pending)}
            onClick={() => loadMembers(members.next_cursor!)}
          >
            Ещё получатели
          </button>
        )}
        {allowed.map((m) => (
          <label key={m.id}>
            <span>
              <input
                type="checkbox"
                disabled={Boolean(pending) || (grants.length >= 32 && !grants.includes(m.id))}
                checked={grants.includes(m.id)}
                onChange={(e) =>
                  setGrants((old) =>
                    e.target.checked ? [...old, m.id] : old.filter((id) => id !== m.id)
                  )
                }
              />
              {m.account_id} · {m.assignment_title}
            </span>
          </label>
        ))}
        {grants
          .filter((id) => !allowed.some((m) => m.id === id))
          .map((id) => (
            <button
              type="button"
              key={id}
              disabled={Boolean(pending)}
              onClick={() => setGrants((old) => old.filter((item) => item !== id))}
            >
              Снять ранее выданный доступ {id}
            </button>
          ))}
        <p className={styles.muted}>
          Явно выбранных получателей: {grants.length}. Сохранение заменяет список разрешений.
        </p>
        <button
          type="button"
          disabled={!pending && (!title.trim() || !content.trim())}
          onClick={save}
        >
          {pending ? "Повторить создание знания" : "Сохранить знание"}
        </button>
        {selected && (
          <button
            type="button"
            onClick={() => {
              if (!window.confirm("Удалить запись и все разрешения на чтение?")) return;
              void run(
                async (signal) => {
                  const result = await membershipRequest<{ deleted: boolean }>(
                    url + "/" + encodeURIComponent(selected.id),
                    signal,
                    "DELETE",
                    {
                      expected_version: selected.version,
                      expected_organization_version: organization.version
                    }
                  );
                  if (signal.aborted) return;
                  if (!result.deleted) throw Error("RECEIPT_MISMATCH");
                  setPage((old) => ({
                    ...old,
                    items: old.items.filter((e) => e.id !== selected.id)
                  }));
                  reset();
                },
                () => {
                  setStale(true);
                  setIssue("Удаление не подтверждено. Загрузите память заново.");
                }
              );
            }}
          >
            Удалить знание
          </button>
        )}
      </fieldset>
    </section>
  );
}
