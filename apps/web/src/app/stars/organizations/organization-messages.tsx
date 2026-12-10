"use client";

import { useEffect, useRef, useState } from "react";
import type {
  OrganizationMessage,
  OrganizationMessageInput,
  OrganizationMessagePage,
  OrganizationMessageTarget,
  StarsOrganization
} from "@cosmora/contracts";
import type { AssignmentView } from "./organization-editor";
import { newId } from "./organization-layout";
import styles from "./organization.module.css";

type View = StarsOrganization & { assignments: AssignmentView[] };
type TargetKind = OrganizationMessageTarget["kind"];
const labels: Record<TargetKind, string> = {
  direct: "Личное сообщение",
  group: "Группа должностей",
  department: "Подразделение",
  broadcast: "Объявление всей организации",
  escalation: "Обращение к руководителю"
};

class AccessError extends Error {
  constructor(readonly status: number) {
    super("MESSAGE_REQUEST_FAILED");
  }
}
async function request<T>(
  url: string,
  signal: AbortSignal,
  body?: OrganizationMessageInput
): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    ...(body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body)
        }
      : {})
  });
  if (!response.ok) throw new AccessError(response.status);
  return response.json() as Promise<T>;
}

export function OrganizationMessages({
  organization,
  disabled,
  onAccessLost
}: {
  organization: View;
  disabled: boolean;
  onAccessLost: () => void;
}) {
  const [kind, setKind] = useState<TargetKind>("direct");
  const [recipient, setRecipient] = useState("");
  const [group, setGroup] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [history, setHistory] = useState<OrganizationMessagePage>({ items: [], next_cursor: null });
  const [pending, setPending] = useState<OrganizationMessageInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const controller = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const endpoint =
    "/api/v1/stars/organizations/" + encodeURIComponent(organization.team_scope) + "/messages";
  const active = organization.configuration.assignments.filter((a) =>
    organization.assignments.some(
      (v) => v.assignment_id === a.id && v.available_for_future_execution
    )
  );
  const title = (id: string) => {
    const a = organization.configuration.assignments.find((x) => x.id === id);
    const p = organization.configuration.participants.find((x) => x.id === a?.participant_id);
    const d = organization.configuration.departments.find((x) => x.id === a?.department_id);
    return [p?.name, a?.title, d?.name].filter(Boolean).join(" · ");
  };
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
    if (!signal || signal.aborted || lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue("");
    try {
      await action(signal);
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof AccessError && [401, 403, 404, 410, 423].includes(error.status))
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
  const load = (before?: number) =>
    void run(
      async (signal) => {
        const page = await request<OrganizationMessagePage>(
          endpoint + (before ? "?before=" + before : ""),
          signal
        );
        if (signal.aborted) return;
        if (page.items.some((m) => m.team_scope !== organization.team_scope))
          throw Error("SCOPE_MISMATCH");
        setHistory((previous) => ({
          items: before
            ? [
                ...previous.items,
                ...page.items.filter((m) => !previous.items.some((p) => p.sequence === m.sequence))
              ]
            : page.items,
          next_cursor: page.next_cursor
        }));
      },
      () => setIssue("История недоступна.")
    );
  const target: OrganizationMessageTarget | null =
    kind === "broadcast"
      ? { kind }
      : kind === "group"
        ? group.length >= 2
          ? { kind, assignment_ids: group }
          : null
        : !recipient
          ? null
          : kind === "department"
            ? { kind, department_id: recipient }
            : { kind, assignment_id: recipient };
  const send = () => {
    if (disabled || (!pending && (!target || !text.trim()))) return;
    const input = pending ?? {
      client_request_id: newId(),
      expected_version: organization.version,
      target: target!,
      text: text.trim()
    };
    void run(
      async (signal) => {
        setPending(input);
        const saved = await request<OrganizationMessage>(endpoint, signal, input);
        if (signal.aborted) return;
        if (
          saved.team_scope !== organization.team_scope ||
          saved.client_request_id !== input.client_request_id ||
          saved.organization_version !== input.expected_version ||
          saved.delivery_status !== "recorded" ||
          saved.execution_enabled !== false
        )
          throw Error("RECEIPT_MISMATCH");
        setHistory((previous) => ({
          ...previous,
          items: [saved, ...previous.items.filter((m) => m.sequence !== saved.sequence)]
        }));
        setPending(null);
        setText("");
      },
      (error) => {
        if (error instanceof AccessError && [400, 422].includes(error.status)) {
          setPending(null);
          setIssue("Адресаты или сообщение не прошли проверку.");
        } else {
          setIssue(
            "Запись не подтверждена. Повторите тот же запрос или проверьте историю. При изменении версии загрузите структуру заново."
          );
        }
      }
    );
  };
  return (
    <section className={styles.panel} aria-label="Сообщения организации">
      <h2>Коммуникация</h2>
      <p className={styles.muted}>
        Сообщения владельца и проверенные сообщения исполнителей записываются в журнал. При запуске
        поручения через API можно явно выбрать входящие сообщения и разрешённых адресатов. Новое
        сообщение не запускает исполнение автоматически.
      </p>
      <fieldset className={styles.form} disabled={disabled || busy}>
        <label>
          Тип сообщения
          <select
            disabled={Boolean(pending)}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as TargetKind);
              setRecipient("");
              setGroup([]);
            }}
          >
            {Object.entries(labels).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {kind === "group" ? (
          <div>
            <p>Выберите должности (2–32)</p>
            {active.map((a) => (
              <label key={a.id}>
                <span>
                  <input
                    type="checkbox"
                    disabled={Boolean(pending) || (group.length >= 32 && !group.includes(a.id))}
                    checked={group.includes(a.id)}
                    onChange={(e) =>
                      setGroup((previous) =>
                        e.target.checked
                          ? [...previous, a.id]
                          : previous.filter((id) => id !== a.id)
                      )
                    }
                  />{" "}
                  {title(a.id)}
                </span>
              </label>
            ))}
          </div>
        ) : (
          kind !== "broadcast" && (
            <label>
              {kind === "escalation" ? "Должность, для которой нужен руководитель" : "Адресат"}
              <select
                disabled={Boolean(pending)}
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
              >
                <option value="">Выберите</option>
                {kind === "department"
                  ? organization.configuration.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))
                  : active
                      .filter((a) => kind !== "escalation" || Boolean(a.manager_assignment_id))
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {title(a.id)}
                        </option>
                      ))}
              </select>
            </label>
          )
        )}
        <label>
          Текст сообщения
          <textarea
            disabled={Boolean(pending)}
            maxLength={4000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <button type="button" disabled={!pending && (!target || !text.trim())} onClick={send}>
          {pending ? "Повторить запись сообщения" : "Записать сообщение"}
        </button>
      </fieldset>
      {issue && <p className={styles.notice}>{issue}</p>}
      <button type="button" disabled={busy} onClick={() => load()}>
        Загрузить историю сообщений
      </button>
      <ol aria-label="Журнал сообщений организации">
        {history.items.map((m) => (
          <li key={m.sequence}>
            <strong>
              {m.author.kind === "owner"
                ? "Владелец"
                : "Агент · " + (title(m.author.assignment_id) || m.author.assignment_id)}
              {" · "}
              {labels[m.target.kind]}
            </strong>
            <p>{m.text}</p>
            {m.conversation && (
              <small>
                {m.conversation.kind === "request"
                  ? "Запрос №" + m.sequence
                  : "Ответ на запрос №" + m.conversation.request_sequence}
              </small>
            )}
            {Boolean(m.artifacts?.length) && (
              <p>Файлы: {m.artifacts!.map((a) => a.name + " · " + a.bytes + " Б").join(", ")}</p>
            )}
            <small>
              Адресаты: {m.recipients.map((r) => r.name + " · " + r.title).join(", ")} · Версия{" "}
              {m.organization_version} · Записано в журнал
            </small>
          </li>
        ))}
      </ol>
      {history.next_cursor !== null && (
        <button type="button" disabled={busy} onClick={() => load(history.next_cursor!)}>
          Ранее
        </button>
      )}
    </section>
  );
}
