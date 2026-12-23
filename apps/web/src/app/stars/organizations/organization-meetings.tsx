"use client";

import { useEffect, useRef, useState } from "react";
import type {
  OrganizationMeeting,
  OrganizationMeetingEvent,
  OrganizationMeetingInput,
  OrganizationMeetingPage,
  StarsOrganization
} from "@cosmora/contracts";
import type { AssignmentView } from "./organization-editor";
import { newId } from "./organization-layout";
import styles from "./organization.module.css";
import { MemberRequestError } from "./organization-members";
import { OrganizationMeetingRuntime } from "./organization-meeting-runtime";

type View = StarsOrganization & { assignments: AssignmentView[] };
type EventAction = OrganizationMeetingEvent["action"];
type ClaimKind = OrganizationMeeting["protocol"]["claims"][number]["kind"];
class MeetingRequestError extends Error {
  constructor(readonly status: number) {
    super("MEETING_REQUEST_FAILED");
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
  if (!res.ok) throw new MeetingRequestError(res.status);
  return res.json() as Promise<T>;
}
export function OrganizationMeetings({
  organization,
  disabled,
  onAccessLost
}: {
  organization: View;
  disabled: boolean;
  onAccessLost: () => void;
}) {
  const [title, setTitle] = useState("");
  const [agenda, setAgenda] = useState("");
  const [participants, setParticipants] = useState<string[]>([]);
  const [recipient, setRecipient] = useState("");
  const [page, setPage] = useState<OrganizationMeetingPage>({ items: [], next_cursor: null });
  const [selected, setSelected] = useState<string | null>(null);
  const [action, setAction] = useState<EventAction>("claim");
  const [kind, setKind] = useState<ClaimKind>("hypothesis");
  const [text, setText] = useState("");
  const [alternative, setAlternative] = useState("");
  const [basis, setBasis] = useState<string[]>([]);
  const [changedFrom, setChangedFrom] = useState("");
  const [pendingCreate, setPendingCreate] = useState<OrganizationMeetingInput | null>(null);
  const [pendingEvent, setPendingEvent] = useState<{
    id: string;
    event: OrganizationMeetingEvent;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const controller = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const endpoint =
    "/api/v1/stars/organizations/" + encodeURIComponent(organization.team_scope) + "/meetings";
  const active = organization.configuration.assignments.filter((a) =>
    organization.assignments.some(
      (v) => v.assignment_id === a.id && v.available_for_future_execution
    )
  );
  const managers = active.filter((a) => a.role !== "executor");
  const meeting = page.items.find((m) => m.id === selected);
  const live =
    meeting?.organization_version === organization.version && meeting.protocol.status === "open";
  useEffect(() => {
    const c = new AbortController();
    controller.current = c;
    return () => c.abort();
  }, []);
  const run = async (
    fn: (signal: AbortSignal) => Promise<void>,
    failure: (error: unknown) => void
  ) => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || locked.current) return;
    locked.current = true;
    setBusy(true);
    setIssue("");
    try {
      await fn(signal);
    } catch (error) {
      if (!signal.aborted) {
        if (
          (error instanceof MeetingRequestError &&
            [401, 403, 404, 410, 423].includes(error.status)) ||
          (error instanceof MemberRequestError && [401, 403, 410, 423].includes(error.status))
        )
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
  const valid = (m: OrganizationMeeting) =>
    m.team_scope === organization.team_scope &&
    m.execution_enabled === false &&
    (m.report_status === "not_delivered" ||
      (m.report_status === "recorded_for_manager" && Boolean(m.resolution)));
  const put = (m: OrganizationMeeting) => {
    if (!valid(m)) throw Error("SCOPE_MISMATCH");
    setPage((old) => ({ ...old, items: [m, ...old.items.filter((item) => item.id !== m.id)] }));
    setSelected(m.id);
  };
  const load = (after?: string) =>
    void run(
      async (signal) => {
        const next = await request<OrganizationMeetingPage>(
          endpoint + (after ? "?after=" + encodeURIComponent(after) : ""),
          signal
        );
        if (signal.aborted) return;
        if (next.items.some((m) => !valid(m))) throw Error("SCOPE_MISMATCH");
        setPage((old) => ({
          items: after
            ? [...old.items, ...next.items.filter((m) => !old.items.some((p) => p.id === m.id))]
            : next.items,
          next_cursor: next.next_cursor
        }));
      },
      () => setIssue("Не удалось загрузить совещания.")
    );
  const create = () => {
    const input = pendingCreate ?? {
      client_request_id: newId(),
      expected_version: organization.version,
      title,
      agenda: agenda
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
      assignment_ids: participants,
      report_to_assignment_id: recipient
    };
    if (
      disabled ||
      !input.title.trim() ||
      !input.agenda.length ||
      input.agenda.length > 12 ||
      !input.assignment_ids.length ||
      !input.report_to_assignment_id
    )
      return;
    void run(
      async (signal) => {
        setPendingCreate(input);
        const next = await request<OrganizationMeeting>(endpoint, signal, input);
        if (signal.aborted) return;
        if (next.input.client_request_id !== input.client_request_id)
          throw Error("RECEIPT_MISMATCH");
        put(next);
        setPendingCreate(null);
        setTitle("");
        setAgenda("");
        setParticipants([]);
        setRecipient("");
      },
      (error) => {
        if (error instanceof MeetingRequestError && [400, 409, 422].includes(error.status))
          setPendingCreate(null);
        setIssue(
          "Создание не подтверждено. Проверьте состав, версию и повестку; при сбое повторите запрос."
        );
      }
    );
  };
  const submit = () => {
    if (
      disabled ||
      meeting?.automatic_round?.status === "running" ||
      (!pendingEvent && (!meeting || !live))
    )
      return;
    const common = {
      client_request_id: newId(),
      expected_meeting_version: meeting?.version ?? 1,
      expected_organization_version: organization.version
    };
    let event: OrganizationMeetingEvent;
    if (action === "claim") event = { ...common, action, kind, text };
    else if (action === "object")
      event = {
        ...common,
        action,
        target_claim_id: basis[0] ?? "",
        weak_point: text,
        proposal: alternative
      };
    else if (action === "decide")
      event = {
        ...common,
        action,
        text,
        basis,
        ...(changedFrom ? { changed_from: changedFrom } : {})
      };
    else event = { ...common, action };
    const submission = pendingEvent ?? { id: meeting!.id, event };
    void run(
      async (signal) => {
        setPendingEvent(submission);
        const next = await request<OrganizationMeeting>(
          endpoint + "/" + encodeURIComponent(submission.id) + "/events",
          signal,
          submission.event
        );
        if (signal.aborted) return;
        if (
          next.id !== submission.id ||
          !next.audit.some(
            (a) => a.request.client_request_id === submission.event.client_request_id
          )
        )
          throw Error("RECEIPT_MISMATCH");
        put(next);
        setPendingEvent(null);
        setText("");
        setAlternative("");
        setBasis([]);
        setChangedFrom("");
      },
      (error) => {
        if (error instanceof MeetingRequestError && [400, 409, 422].includes(error.status))
          setPendingEvent(null);
        setIssue("Запись не подтверждена. Проверьте версию протокола и основания решения.");
      }
    );
  };
  const label = (id: string) => {
    const a = organization.configuration.assignments.find((item) => item.id === id);
    return a
      ? a.title +
          " · " +
          (organization.configuration.departments.find((d) => d.id === a.department_id)?.name ??
            a.department_id)
      : id;
  };
  return (
    <section className={styles.panel} aria-label="Совещания организации">
      <h2>Новое совещание</h2>
      <p className={styles.muted}>
        Выберите участников и составьте повестку. Для автоматических раундов понадобится отдельное
        разрешение.
      </p>
      <fieldset className={styles.form} disabled={disabled || busy || Boolean(pendingEvent)}>
        <label>
          Тема совещания
          <input
            maxLength={160}
            value={title}
            disabled={Boolean(pendingCreate)}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          Повестка (по пункту на строку)
          <textarea
            maxLength={24000}
            value={agenda}
            disabled={Boolean(pendingCreate)}
            onChange={(e) => setAgenda(e.target.value)}
          />
        </label>
        <p>Участники · {participants.length} из 16</p>
        <div className="meeting-seats">
          {active.map((a) => (
            <label key={a.id}>
              <span>
                <input
                  type="checkbox"
                  checked={participants.includes(a.id)}
                  disabled={
                    Boolean(pendingCreate) ||
                    (participants.length >= 16 && !participants.includes(a.id))
                  }
                  onChange={(e) =>
                    setParticipants((old) =>
                      e.target.checked ? [...old, a.id] : old.filter((id) => id !== a.id)
                    )
                  }
                />
                {label(a.id)}
              </span>
            </label>
          ))}
        </div>{" "}
        <label>
          Кому адресован протокол
          <select
            value={recipient}
            disabled={Boolean(pendingCreate)}
            onChange={(e) => setRecipient(e.target.value)}
          >
            <option value="">Выберите руководителя</option>
            {managers.map((a) => (
              <option key={a.id} value={a.id}>
                {label(a.id)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={create}
          disabled={
            !pendingCreate &&
            (!title.trim() || !agenda.trim() || !participants.length || !recipient)
          }
        >
          {pendingCreate ? "Повторить создание совещания" : "Создать совещание"}
        </button>
      </fieldset>
      {issue && <p className={styles.notice}>{issue}</p>}
      <button type="button" disabled={busy} onClick={() => load()}>
        Загрузить совещания
      </button>
      {page.items.map((m) => (
        <button
          type="button"
          key={m.id}
          disabled={busy || Boolean(pendingEvent)}
          onClick={() => {
            setSelected(m.id);
            setBasis([]);
            setChangedFrom("");
            setText("");
            setAlternative("");
          }}
        >
          {m.input.title} · {m.protocol.status === "open" ? "Открыто" : "Завершено"}
        </button>
      ))}
      {page.next_cursor && (
        <button type="button" disabled={busy} onClick={() => load(page.next_cursor!)}>
          Ещё совещания
        </button>
      )}
      {meeting && (
        <section className={styles.panel}>
          <h3>{meeting.input.title}</h3>
          <p>
            Версия {meeting.version} · Состав версии {meeting.organization_version} ·{" "}
            {meeting.report_status === "recorded_for_manager"
              ? "Итог записан в журнал для руководителя (не подтверждение прочтения)"
              : "Протокол пока не передан"}
          </p>
          <p>Руководитель: {label(meeting.input.report_to_assignment_id)}</p>
          <ol>
            {meeting.input.agenda.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ol>
          <p>Назначенные участники: {meeting.input.assignment_ids.map(label).join(", ")}</p>
          <h4>Аргументы, возражения и решения</h4>
          <p className={styles.muted}>
            Высказались{" "}
            {
              new Set(
                [...meeting.protocol.claims, ...meeting.protocol.objections]
                  .map((c) => c.participant_id)
                  .filter((id) => id !== meeting.protocol.moderator_id)
              ).size
            }{" "}
            из {meeting.input.assignment_ids.length} участников · тезисов с возражениями{" "}
            {new Set(meeting.protocol.objections.map((o) => o.target_claim_id)).size}
          </p>
          {meeting.protocol.objections.length > 0 && (
            <p>
              В предложении менеджера спорный тезис должен быть указан вместе со всеми возражениями
              к нему. Решение подтверждает владелец.
            </p>
          )}
          {meeting.protocol.claims.map((c) => (
            <p key={c.id}>
              {c.id} ·{" "}
              {c.participant_id === meeting.protocol.moderator_id
                ? "Владелец"
                : label(c.participant_id.replace(/^position:/, ""))}{" "}
              · {c.kind}: {c.text}
            </p>
          ))}
          {meeting.protocol.objections.map((o) => (
            <p key={o.id}>
              {o.id} ·{" "}
              {o.participant_id === meeting.protocol.moderator_id
                ? "Владелец"
                : label(o.participant_id.replace(/^position:/, ""))}{" "}
              · Возражение к {o.target_claim_id}: {o.weak_point}. Альтернатива: {o.proposal}
            </p>
          ))}
          {meeting.protocol.decisions.map((d) => (
            <p key={d.id}>
              {d.id} · Решение: {d.text}. Основание: {d.basis}
              {d.changed_from ? " · Изменяет " + d.changed_from : ""}
            </p>
          ))}
          {!live && <p>Протокол закрыт для новых записей или состав организации изменился.</p>}
          <OrganizationMeetingRuntime
            key={meeting.id + ":" + meeting.version}
            meeting={meeting}
            organization={organization}
            disabled={disabled || busy || Boolean(pendingCreate) || Boolean(pendingEvent)}
            run={run}
            put={put}
            reload={() => load()}
          />
          {meeting.automatic_round?.status === "running" && (
            <p className={styles.muted}>
              Ручные записи недоступны, пока действует автоматический раунд.
            </p>
          )}
          {(live || pendingEvent) && meeting.automatic_round?.status !== "running" && (
            <fieldset className={styles.form} disabled={disabled || busy || Boolean(pendingCreate)}>
              <label>
                Действие
                <select
                  disabled={Boolean(pendingEvent)}
                  value={action}
                  onChange={(e) => {
                    setAction(e.target.value as EventAction);
                    setBasis([]);
                    setChangedFrom("");
                  }}
                >
                  <option value="claim">Аргумент</option>
                  <option value="object">Возражение и альтернатива</option>
                  <option value="decide">Решение</option>
                  <option value="conclude">Завершить</option>
                </select>
              </label>
              {action === "claim" && (
                <label>
                  Тип аргумента
                  <select
                    value={kind}
                    disabled={Boolean(pendingEvent)}
                    onChange={(e) => setKind(e.target.value as ClaimKind)}
                  >
                    <option value="fact">Утверждение о факте</option>
                    <option value="hypothesis">Гипотеза</option>
                    <option value="argument_for">За</option>
                    <option value="argument_against">Против</option>
                  </select>
                </label>
              )}
              {action !== "conclude" && (
                <label>
                  Текст записи
                  <textarea
                    maxLength={2000}
                    value={text}
                    disabled={Boolean(pendingEvent)}
                    onChange={(e) => setText(e.target.value)}
                  />
                </label>
              )}
              {action === "object" && (
                <>
                  <label>
                    Аргумент для возражения
                    <select
                      disabled={Boolean(pendingEvent)}
                      value={basis[0] ?? ""}
                      onChange={(e) => setBasis(e.target.value ? [e.target.value] : [])}
                    >
                      <option value="">Выберите</option>
                      {meeting.protocol.claims.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.text}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Альтернативное предложение
                    <textarea
                      maxLength={2000}
                      value={alternative}
                      disabled={Boolean(pendingEvent)}
                      onChange={(e) => setAlternative(e.target.value)}
                    />
                  </label>
                </>
              )}
              {action === "decide" && (
                <>
                  <p>Основания решения</p>
                  {[...meeting.protocol.claims, ...meeting.protocol.objections].map((c) => (
                    <label key={c.id}>
                      <span>
                        <input
                          type="checkbox"
                          checked={basis.includes(c.id)}
                          disabled={
                            Boolean(pendingEvent) || (basis.length >= 32 && !basis.includes(c.id))
                          }
                          onChange={(e) =>
                            setBasis((old) =>
                              e.target.checked ? [...old, c.id] : old.filter((id) => id !== c.id)
                            )
                          }
                        />
                        {c.id}
                      </span>
                    </label>
                  ))}
                  <label>
                    Изменяемое решение
                    <select
                      disabled={Boolean(pendingEvent)}
                      value={changedFrom}
                      onChange={(e) => setChangedFrom(e.target.value)}
                    >
                      <option value="">Новое решение</option>
                      {meeting.protocol.decisions.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.text}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              <button
                type="button"
                onClick={submit}
                disabled={
                  !pendingEvent &&
                  ((action !== "conclude" && !text.trim()) ||
                    (action === "object" && (!basis.length || !alternative.trim())) ||
                    (action === "decide" && !basis.length))
                }
              >
                {pendingEvent ? "Повторить запись протокола" : "Записать в протокол"}
              </button>
            </fieldset>
          )}
        </section>
      )}
    </section>
  );
}
