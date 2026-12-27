"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./builder.module.css";
import { ProposalHandoff, type Review } from "./execution";
import { proposalCapacity, suggestActions } from "./operation-match";

type Mode = "chat" | "project_chat" | "work" | "koscode" | "stars" | "automation";
type Saved = {
  revision: number;
  state: string;
  draft: {
    connector_id: string;
    draft_sha256: string;
    operations: { id: string; method: string; path: string; exact_auth?: unknown }[];
  };
};
type Grant = {
  connector_id: string;
  mode: Mode;
  subject_id?: string;
  revision: number;
  generation: string;
  operations: string[];
  available: boolean;
};
type Proposal = {
  connector_id: string;
  mode: Mode;
  subject_id?: string;
  generation: string;
  proposal_id: string;
  variant_count?: number;
  operation_id: string;
};
type Subject = { mode: Mode; subject_id: string; status: string; label?: string };
type Inventory = { grants: Grant[]; proposals: Proposal[]; execution_enabled: false };
const labels: Record<Mode, string> = {
  chat: "Chat",
  project_chat: "Чат проекта",
  work: "Work",
  koscode: "Koscode",
  stars: "Stars",
  automation: "Автоматизация"
};
const label = (mode: Mode) => labels[mode];

async function request<T>(
  path: string,
  signal: AbortSignal,
  method = "GET",
  body?: unknown
): Promise<T> {
  const response = await fetch(path, {
    method,
    signal,
    cache: "no-store",
    ...(method === "GET"
      ? {}
      : {
          headers: {
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            "x-kosmora-integration-consent": "explicit"
          }
        }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (!response.ok) {
    if (response.status === 409) {
      const body = (await response.json().catch(() => null)) as {
        error?: { code?: string };
      } | null;
      if (
        body?.error?.code === "CUSTOM_MODE_TOOL_LIMIT" ||
        body?.error?.code === "CUSTOM_MODE_CHANGED"
      )
        throw Error(body.error.code);
    }
    throw Error(String(response.status));
  }
  return (await response.json()) as T;
}

export function ModeProposals({ projectId, saved }: { projectId: string; saved: Saved | null }) {
  const path = "/api/v1/projects/" + encodeURIComponent(projectId) + "/integrations/custom-mode";
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [mode, setMode] = useState<Mode>("chat");
  const [subject, setSubject] = useState("");
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const scoped = mode !== "chat" && mode !== "project_chat";
  const subjectValid = !scoped || /^[A-Za-z0-9_:.-]{1,256}$/u.test(subject);
  const [selected, setSelected] = useState<string[]>([]);
  const [task, setTask] = useState("");
  const capacity = proposalCapacity(
    inventory?.grants ?? [],
    saved?.draft.connector_id ?? "",
    mode,
    scoped ? subject : ""
  );
  const matches = suggestActions(saved?.draft.operations ?? [], task);
  const suggested = matches
    .filter((op) => !selected.includes(op.id))
    .slice(0, Math.max(0, capacity.remaining - selected.length));
  function resetChoice() {
    setSelected([]);
    setTask("");
    setConsent(false);
  }
  const [consent, setConsent] = useState(false);
  const [detail, setDetail] = useState<{
    generation: string;
    proposal: Review;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void request<Inventory>(path, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setInventory(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setNotice("Доступ к настройкам режимов не подтверждён.");
      });
    void request<{ items: Subject[] }>(path + "/subjects", controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setSubjects(value.items);
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [path]);

  async function refresh(signal: AbortSignal) {
    setConsent(false);
    const value = await request<Inventory>(path, signal);
    signal.throwIfAborted();
    setInventory(value);
    const discovered = await request<{ items: Subject[] }>(path + "/subjects", signal).catch(
      () => ({ items: [] })
    );
    signal.throwIfAborted();
    setSubjects(discovered.items);
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice("");
    try {
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(
          error instanceof Error && error.message === "CUSTOM_MODE_TOOL_LIMIT"
            ? "В этой задаче закончились места. Обновите разрешения и освободите место в другом подключении."
            : error instanceof Error && error.message === "CUSTOM_MODE_CHANGED"
              ? "Разрешение изменилось. Обновите список и проверьте выбор заново."
              : error instanceof Error && error.message === "403"
                ? "Необходимо войти с MFA и явно подтвердить разрешение."
                : "Действие не завершено. Обновите список и проверьте доступ."
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  function enable() {
    if (
      !saved ||
      saved.state !== "draft" ||
      !inventory ||
      !consent ||
      !subjectValid ||
      selected.length < 1 ||
      selected.length > capacity.remaining
    )
      return;
    const previous = inventory.grants.find(
      (row) =>
        row.connector_id === saved.draft.connector_id &&
        row.mode === mode &&
        (row.subject_id ?? "") === (scoped ? subject : "")
    );
    setConsent(false);
    void run(async (signal) => {
      await request(path + "/grants", signal, "PUT", {
        connector_id: saved.draft.connector_id,
        mode,
        ...(scoped ? { subject_id: subject } : {}),
        revision: saved.revision,
        draft_sha256: saved.draft.draft_sha256,
        operations: selected,
        expected_generation: previous?.generation ?? null,
        lifetime_seconds: 3600
      });
      signal.throwIfAborted();
      setNotice("Разрешено создавать только предложения на один час.");
      await refresh(signal);
    });
  }

  return (
    <section className={styles.panel} aria-label="Интеграции в режимах">
      <h2>Интеграции в режимах</h2>
      <p>
        Режимы могут подготовить предложение по явно выбранным операциям. Это не доступ к удалённому
        сервису и не разрешение на выполнение. Work, Koscode, Stars и автоматизации требуют точный
        идентификатор задачи или процедуры.
      </p>
      <p role="status">{notice}</p>
      <button type="button" disabled={busy} onClick={() => void run(refresh)}>
        Обновить разрешения и предложения
      </button>
      {saved?.state === "draft" && inventory && (
        <fieldset className={styles.form} disabled={busy}>
          <legend>
            Разрешить предложения: {saved.draft.connector_id}, v{saved.revision}
          </legend>
          <label>
            Режим
            <select
              value={mode}
              onChange={(event) => {
                const value = event.target.value;
                if (Object.hasOwn(labels, value)) setMode(value as Mode);
                setSubject("");
                resetChoice();
              }}
            >
              <option value="chat">Chat</option>
              <option value="project_chat">Чат проекта</option>
              <option value="work">Work</option>
              <option value="koscode">Koscode</option>
              <option value="stars">Stars</option>
              <option value="automation">Автоматизация</option>
            </select>
          </label>
          {scoped && subjects.some((item) => item.mode === mode) && (
            <label>
              Выбрать существующую задачу
              <select
                value={
                  subjects.some((item) => item.mode === mode && item.subject_id === subject)
                    ? subject
                    : ""
                }
                onChange={(event) => {
                  setSubject(event.target.value);
                  resetChoice();
                }}
              >
                <option value="">Выберите задачу или введите ID вручную</option>
                {subjects
                  .filter((item) => item.mode === mode)
                  .map((item) => (
                    <option key={item.subject_id} value={item.subject_id}>
                      {item.label ? item.label + " · " : ""}
                      {item.subject_id} · {item.status}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {scoped && (
            <label>
              {mode === "automation"
                ? "ID триггера:версия процедуры:ID узла"
                : mode === "stars"
                  ? "ID дочерней задачи Stars (конкретное назначение)"
                  : "ID задачи / запуска"}
              <input
                value={subject}
                maxLength={256}
                onChange={(event) => {
                  setSubject(event.target.value);
                  resetChoice();
                }}
              />
            </label>
          )}
          <div className={styles.picker} role="group" aria-label="Подбор действий">
            <label>
              Задача агента
              <input
                value={task}
                disabled={!subjectValid}
                autoComplete="off"
                maxLength={512}
                placeholder="Например, показать заказы или создать задачу"
                onChange={(event) => {
                  setTask(event.target.value);
                  setSelected([]);
                  setConsent(false);
                }}
              />
            </label>
            <p aria-live="polite">
              {!subjectValid ? (
                "Сначала укажите задачу или запуск."
              ) : (
                <>
                  Выбрано {selected.length} из {capacity.remaining} доступных. Другие подключения
                  занимают {capacity.used} из 8 мест.
                </>
              )}
            </p>
            {subjectValid && capacity.others.length > 0 && (
              <p>
                {capacity.others
                  .map((g) => g.connector_id + " · " + g.operations.length)
                  .join(", ")}
              </p>
            )}
            {capacity.previous && (
              <p>
                Выбор заменит текущее разрешение для {capacity.previous.connector_id}. Сейчас в нём
                действий — {capacity.previous.operations.length}. Прежние предложения этого
                подключения станут недоступны.
              </p>
            )}
            {subjectValid && capacity.remaining === 0 && (
              <p role="alert">
                Свободных мест нет. Измените разрешения других подключений для этой задачи.
              </p>
            )}
            {task.trim() && (
              <p role="status">
                {matches.length
                  ? "Подходящих действий — " +
                    matches.length +
                    ". Проверьте их перед выдачей доступа."
                  : "Совпадений нет. Уточните задачу или выберите действие в списке."}
              </p>
            )}
            {suggested.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelected([...selected, ...suggested.map((x) => x.id)]);
                  setConsent(false);
                }}
              >
                Отметить подходящие ({suggested.length})
              </button>
            )}
            {selected.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelected([]);
                  setConsent(false);
                }}
              >
                Очистить выбор
              </button>
            )}
          </div>
          {!!matches.length && <strong>Подходящие действия</strong>}
          {[...matches, ...saved.draft.operations.filter((op) => !matches.includes(op))].map(
            (op, i) => (
              <div key={op.id} className={styles.actionOption}>
                {matches.length > 0 && i === matches.length && <strong>Другие действия</strong>}
                <label key={op.id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(op.id)}
                    disabled={
                      !subjectValid ||
                      (selected.length >= capacity.remaining && !selected.includes(op.id))
                    }
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setSelected((old) =>
                        checked ? [...old, op.id] : old.filter((id) => id !== op.id)
                      );
                      setConsent(false);
                    }}
                  />
                  {op.method} {op.path}
                </label>
              </div>
            )
          )}
          <label>
            <input
              type="checkbox"
              checked={consent}
              disabled={!selected.length || selected.length > capacity.remaining || !subjectValid}
              onChange={(event) => setConsent(event.target.checked)}
            />
            Разрешаю модели выбранного режима видеть эти операции и сохранять предложения в проекте
            в течение одного часа.
          </label>
          <button
            type="button"
            disabled={
              !consent || !selected.length || !subjectValid || selected.length > capacity.remaining
            }
            onClick={enable}
          >
            Разрешить предложения
          </button>
        </fieldset>
      )}
      <h3>Разрешения</h3>
      {inventory?.grants.map((grant) => (
        <div key={grant.generation} className={styles.row}>
          <span>
            {grant.connector_id} · {label(grant.mode)}{" "}
            {grant.subject_id && " · " + grant.subject_id} · v{grant.revision} ·{" "}
            {grant.available ? "активно" : "истекло"}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!window.confirm("Отозвать разрешение и удалить связанные предложения?")) return;
              void run(async (signal) => {
                await request(
                  path + "/grants/" + encodeURIComponent(grant.generation),
                  signal,
                  "DELETE"
                );
                signal.throwIfAborted();
                setDetail(null);
                await refresh(signal);
              });
            }}
          >
            Отозвать режим
          </button>
        </div>
      ))}
      <h3>Предложения владельцу</h3>
      {inventory?.proposals.map((proposal) => (
        <div key={proposal.generation + "/" + proposal.proposal_id} className={styles.row}>
          <span>
            {proposal.connector_id} · {label(proposal.mode)}{" "}
            {proposal.subject_id && " · " + proposal.subject_id} · {proposal.operation_id}
            {proposal.variant_count === 2 && " · 2 варианта"}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async (signal) => {
                const value = await request<NonNullable<typeof detail>["proposal"]>(
                  path +
                    "/proposals/" +
                    encodeURIComponent(proposal.generation) +
                    "/" +
                    encodeURIComponent(proposal.proposal_id),
                  signal
                );
                signal.throwIfAborted();
                setDetail({ generation: proposal.generation, proposal: value });
              })
            }
          >
            Проверить предложение
          </button>
        </div>
      ))}
      {detail !== null && (
        <>
          {!detail.proposal.decision && (
            <p>План для ручной проверки. Внешний запрос не отправлен.</p>
          )}
          {!detail.proposal.alternative_plan && (
            <pre>{JSON.stringify(detail.proposal, null, 2)}</pre>
          )}
          {detail.proposal.execution_authorized === false &&
            typeof detail.proposal.proposal_id === "string" && (
              <ProposalHandoff
                key={
                  detail.generation +
                  ":" +
                  detail.proposal.proposal_id +
                  ":" +
                  (detail.proposal.decision?.status ?? "")
                }
                projectId={projectId}
                generation={detail.generation}
                proposal={detail.proposal}
              />
            )}
        </>
      )}
    </section>
  );
}
