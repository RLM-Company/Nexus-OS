"use client";

import { Welcome } from "./cosmos";
import { Stardust } from "./stardust";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type {
  OrganizationOpenTask,
  OrganizationHandover,
  ManagementProposal,
  ManagementProposalInput,
  StarsOrganization,
  StarsOrganizationInput
} from "@cosmora/contracts";
import { ManagementPanel } from "./management-panel";
import { OrganizationMessages } from "./organization-messages";
import { OrganizationTasks } from "./organization-tasks";
import { OrganizationMeetings } from "./organization-meetings";
import { OrganizationMembers } from "./organization-members";
import { OrganizationMemory } from "./organization-memory";
import { OrganizationInitiatives } from "./organization-initiatives";
import { OrganizationRuntime } from "./organization-runtime";
import { OrganizationEditor, type AssignmentView } from "./organization-editor";
import { TeamConsole } from "./team-console";
import { newId } from "./organization-layout";
import styles from "./organization.module.css";

const endpoint = "/api/v1/stars/organizations";
type RecordView = StarsOrganization & { assignments: AssignmentView[]; execution_enabled: false };
type DirectoryItem = { team_scope: string; version: number; name: string; changed_at: string };
type Directory = { items: DirectoryItem[]; next_cursor: string | null };
class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly tasks?: OrganizationOpenTask[]
  ) {
    super("ORGANIZATION_REQUEST_FAILED");
  }
}
async function request<T>(
  path: string,
  signal: AbortSignal,
  method = "GET",
  body?: unknown
): Promise<T> {
  const response = await fetch(path, {
    method,
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
      tasks?: OrganizationOpenTask[];
    } | null;
    throw new RequestError(
      response.status,
      typeof body?.error === "string" ? body.error : undefined,
      body?.tasks
    );
  }
  return response.json() as Promise<T>;
}
const unavailable = (error: unknown) =>
  error instanceof RequestError && [401, 403, 404, 410, 423].includes(error.status);
const same = (a: StarsOrganizationInput, b: StarsOrganizationInput) =>
  JSON.stringify(a) === JSON.stringify(b);

export default function OrganizationsPage({
  embedded = false,
  onHome
}: { embedded?: boolean; onHome?: () => void } = {}) {
  const [firstLook, setFirstLook] = useState(false);
  const [directory, setDirectory] = useState<Directory>({ items: [], next_cursor: null });
  const [record, setRecord] = useState<RecordView | null>(null);
  const [management, setManagement] = useState<{
    input: ManagementProposalInput;
    proposal: ManagementProposal;
  } | null>(null);
  const [draft, setDraft] = useState<StarsOrganizationInput | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(true);
  const previousDraft = useRef<StarsOrganizationInput | null>(null);
  const [review, setReview] = useState<OrganizationOpenTask[] | null>(null);
  const [issue, setIssue] = useState("");
  const [receipt, setReceipt] = useState("");
  const [mustRefresh, setMustRefresh] = useState(false);
  const [pendingCreate, setPendingCreate] = useState<{ id: string; name: string } | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const dirty = Boolean(record && draft && !same(record.configuration, draft));

  const open = (next: RecordView) => {
    previousDraft.current = null;
    setReview(null);
    setManagement(null);
    setRecord(next);
    setDraft(structuredClone(next.configuration));
    setMustRefresh(false);
    const url = new URL(window.location.href);
    url.searchParams.set("team", next.team_scope);
    window.history.replaceState(window.history.state, "", url.pathname + url.search);
  };
  const clear = () => {
    previousDraft.current = null;
    setReview(null);
    setManagement(null);
    setRecord(null);
    setDraft(null);
    setMustRefresh(false);
    setDirectory({ items: [], next_cursor: null });
    setPendingCreate(null);
    setName("");
  };
  const refreshDirectory = async (signal: AbortSignal, after?: string) => {
    const next = await request<Directory>(
      endpoint + (after ? "?after=" + encodeURIComponent(after) : ""),
      signal
    );
    if (!signal.aborted)
      setDirectory((current) => ({
        items: after ? [...current.items, ...next.items] : next.items,
        next_cursor: next.next_cursor
      }));
    return next;
  };
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setBusy(true);
    lock.current = true;
    void refreshDirectory(controller.signal)
      .then(async (catalog) => {
        const selected = new URL(window.location.href).searchParams.get("team");
        const id = selected ?? catalog.items[0]?.team_scope;
        if (controller.signal.aborted) return;
        if (!id) {
          try {
            setFirstLook(!localStorage.getItem("stars.intro.18"));
          } catch {
            setFirstLook(true);
          }
          return;
        }
        const next = await request<RecordView>(
          endpoint + "/" + encodeURIComponent(id),
          controller.signal
        );
        if (
          !controller.signal.aborted &&
          next.team_scope === id &&
          next.execution_enabled === false
        )
          open(next);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setIssue("Организации недоступны. Проверьте подключение и права доступа.");
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          lock.current = false;
          setBusy(false);
        }
      });
    return () => controller.abort();
  }, []);
  const run = async (
    action: (signal: AbortSignal) => Promise<unknown>,
    failure: (error: unknown) => void
  ) => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue("");
    setReceipt("");
    try {
      await action(signal);
    } catch (error) {
      if (!signal.aborted) {
        if (unavailable(error)) {
          clear();
          setIssue("Доступ к организации недоступен. Данные в окне очищены.");
        } else failure(error);
      }
    } finally {
      if (!signal.aborted) {
        lock.current = false;
        setBusy(false);
      }
    }
  };
  const read = async (id: string, signal: AbortSignal) => {
    const next = await request<RecordView>(endpoint + "/" + encodeURIComponent(id), signal);
    if (next.team_scope !== id || next.execution_enabled !== false)
      throw Error("ORGANIZATION_MISMATCH");
    if (!signal.aborted) open(next);
  };
  const select = (id: string) => {
    if (dirty && !window.confirm("Отказаться от несохранённых изменений?")) return;
    void run(
      (signal) => read(id, signal),
      () => setIssue("Не удалось открыть организацию.")
    );
  };
  const create = () => {
    const pending = pendingCreate ?? { id: newId(), name: name.trim() };
    if (!pending.name) return;
    void run(
      async (signal) => {
        setPendingCreate(pending);
        const next = await request<RecordView>(endpoint, signal, "POST", {
          client_request_id: pending.id,
          configuration: {
            name: pending.name,
            autonomy: "A2",
            departments: [],
            participants: [],
            assignments: []
          }
        });
        if (signal.aborted) return;
        if (next.execution_enabled !== false || next.configuration.name !== pending.name)
          throw Error("ORGANIZATION_MISMATCH");
        setPendingCreate(null);
        setName("");
        open(next);
        setDirectory((current) => ({
          ...current,
          items: [
            {
              team_scope: next.team_scope,
              version: next.version,
              name: next.configuration.name,
              changed_at: next.changed_at
            },
            ...current.items.filter((item) => item.team_scope !== next.team_scope)
          ]
        }));
        setReceipt("Организация создана.");
      },
      () => setIssue("Создание не подтверждено. Повторите с тем же ключом запроса.")
    );
  };
  const saveConfiguration = (
    configuration: StarsOrganizationInput | null,
    handover?: OrganizationHandover
  ) => {
    if (!record || !configuration || same(record.configuration, configuration) || mustRefresh)
      return;
    const id = record.team_scope;
    const expected = record.version;
    void run(
      async (signal) => {
        const next = await request<RecordView>(
          endpoint + "/" + encodeURIComponent(id),
          signal,
          "PUT",
          { expected_version: expected, configuration, handover }
        );
        if (signal.aborted) return;
        if (
          next.team_scope !== id ||
          next.version !== expected + 1 ||
          next.execution_enabled !== false
        )
          throw Error("ORGANIZATION_MISMATCH");
        open(next);
        setDirectory((current) => ({
          ...current,
          items: current.items.map((item) =>
            item.team_scope === id
              ? {
                  ...item,
                  version: next.version,
                  name: next.configuration.name,
                  changed_at: next.changed_at
                }
              : item
          )
        }));
        setReceipt(
          handover
            ? "Поручения переданы. Состав команды обновлён."
            : "Структура сохранена. Версия " + next.version + "."
        );
      },
      (error) => {
        if (error instanceof RequestError && error.code === "AGENT_HAS_OPEN_TASKS") {
          if (error.tasks?.length && error.tasks.length <= 500) setReview(error.tasks);
          else
            setIssue(
              "Передайте поручения в разделе «Задачи». За один раз можно передать до 500 поручений."
            );
        } else if (error instanceof RequestError && error.code === "TASK_PLAN_ALREADY_STAGED") {
          setIssue(
            "План уже передан на исполнение. Используйте замену исполнителя в разделе «Задачи». Состав команды не изменён."
          );
        } else if (handover && error instanceof RequestError && error.status === 422) {
          setIssue(
            "Передача отменена. Проверьте доступность исполнителя и версии планов. Автоматические планы требуют отдельного решения."
          );
        } else if (error instanceof RequestError && error.code === "AGENT_HAS_ACTIVE_WORK") {
          setIssue("Агент ещё выполняет работу. Сначала остановите её и дождитесь завершения.");
        } else if (error instanceof RequestError && [400, 422].includes(error.status)) {
          setIssue("Структура не прошла проверку. Проверьте имена, подчинение и назначения.");
        } else {
          setMustRefresh(true);
          setIssue(
            error instanceof RequestError && error.status === 409
              ? "Версия изменилась. Черновик сохранён в этом окне; автоматической перезаписи не будет."
              : "Сохранение не подтверждено. Проверьте серверную версию перед повтором."
          );
        }
      }
    );
  };
  const save = () => saveConfiguration(draft);
  const previewManagement = (input: ManagementProposalInput) => {
    if (!record || dirty || mustRefresh) return;
    const id = record.team_scope;
    const expected = record.version;
    setManagement(null);
    void run(
      async (signal) => {
        const proposal = await request<ManagementProposal>(
          endpoint + "/" + encodeURIComponent(id) + "/management/preview",
          signal,
          "POST",
          { expected_version: expected, input }
        );
        if (signal.aborted) return;
        if (
          proposal.team_scope !== id ||
          proposal.base_version !== expected ||
          proposal.execution_enabled !== false ||
          proposal.requires_owner_confirmation !== true
        )
          throw Error("PROPOSAL_MISMATCH");
        setManagement({ input, proposal });
      },
      (error) => {
        if (error instanceof RequestError && error.status === 409) setMustRefresh(true);
        setIssue("Предложение не получено. Проверьте структуру и актуальность версии.");
      }
    );
  };
  const applyManagement = () => {
    if (
      !record ||
      !management ||
      dirty ||
      mustRefresh ||
      management.proposal.team_scope !== record.team_scope ||
      management.proposal.base_version !== record.version
    )
      return;
    const id = record.team_scope;
    const expected = record.version;
    void run(
      async (signal) => {
        const next = await request<RecordView>(
          endpoint + "/" + encodeURIComponent(id) + "/management/apply",
          signal,
          "POST",
          {
            expected_version: expected,
            input: management.input,
            proposal_id: management.proposal.proposal_id,
            confirm: true
          }
        );
        if (signal.aborted) return;
        if (
          next.team_scope !== id ||
          next.version !== expected + 1 ||
          next.execution_enabled !== false ||
          next.management_receipt?.proposal_id !== management.proposal.proposal_id
        )
          throw Error("PROPOSAL_MISMATCH");
        open(next);
        setDirectory((current) => ({
          ...current,
          items: current.items.map((item) =>
            item.team_scope === id
              ? {
                  ...item,
                  version: next.version,
                  name: next.configuration.name,
                  changed_at: next.changed_at
                }
              : item
          )
        }));
        setReceipt("Предложение согласовано. Версия " + next.version + ".");
      },
      () => {
        setManagement(null);
        setMustRefresh(true);
        setIssue("Применение не подтверждено. Загрузите серверную версию перед повтором.");
      }
    );
  };
  const accessLost = () => {
    clear();
    setIssue("Доступ к организации недоступен. Данные в окне очищены.");
  };
  if (record && draft) {
    const revision = record.team_scope + ":" + record.version;
    return (
      <TeamConsole
        key={record.team_scope}
        organization={record}
        draft={draft}
        onChange={setDraft}
        onSave={(configuration) => {
          previousDraft.current = draft;
          setDraft(configuration);
          saveConfiguration(configuration);
        }}
        onReload={() => select(record.team_scope)}
        onAccessLost={accessLost}
        {...(onHome ? { onHome } : {})}
        onDirectory={() => {
          if (dirty && !window.confirm("Отказаться от несохранённых изменений?")) return;
          setRecord(null);
          setDraft(null);
          setMustRefresh(false);
        }}
        busy={busy}
        dirty={dirty}
        mustRefresh={mustRefresh}
        issue={issue}
        receipt={receipt}
        panels={{
          chat: (
            <div className={styles.page}>
              <OrganizationMessages
                key={"messages:" + revision}
                organization={record}
                disabled={busy || dirty || mustRefresh}
                onAccessLost={accessLost}
              />
            </div>
          ),
          advanced: (
            <div className={styles.page}>
              <OrganizationEditor
                key={"editor:" + record.team_scope}
                draft={draft}
                change={setDraft}
                observations={record.assignments}
                dirty={dirty}
                disabled={busy}
              />
              <button
                type="button"
                className={styles.primary}
                onClick={save}
                disabled={!dirty || busy || mustRefresh}
              >
                Сохранить структуру
              </button>
            </div>
          ),
          tasks: (
            <div className={styles.page}>
              <OrganizationTasks
                key={"tasks:" + revision}
                organization={record}
                disabled={busy || dirty || mustRefresh}
                onAccessLost={accessLost}
              />
            </div>
          ),
          meetings: (
            <div className={styles.page}>
              <OrganizationMeetings
                key={"meetings:" + revision}
                organization={record}
                disabled={busy || dirty || mustRefresh}
                onAccessLost={accessLost}
              />
            </div>
          ),
          members: (
            <div className={styles.page}>
              <OrganizationMembers
                key={"members:" + revision}
                organization={record}
                disabled={busy || dirty || mustRefresh}
                onAccessLost={accessLost}
              />
            </div>
          ),
          memory: (
            <div className={styles.page}>
              <OrganizationMemory
                key={"memory:" + revision}
                organization={record}
                disabled={busy || dirty || mustRefresh}
                onAccessLost={accessLost}
              />
            </div>
          ),
          schedule: (open) => (
            <div className={styles.page}>
              <OrganizationInitiatives
                key={"initiatives:" + revision}
                refreshOnOpen={open}
                organization={record}
                disabled={busy || dirty || mustRefresh}
                onAccessLost={accessLost}
              />
            </div>
          ),
          connections: (
            <div className={styles.page}>
              <OrganizationRuntime key={"runtime:" + revision} organization={record} />
            </div>
          ),
          settings: (
            <div className={styles.page}>
              <label>
                Название организации
                <input
                  maxLength={120}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  disabled={busy}
                />
              </label>
              <ManagementPanel
                key={"management:" + revision}
                configuration={record.configuration}
                proposal={
                  management?.proposal.team_scope === record.team_scope &&
                  management.proposal.base_version === record.version
                    ? management.proposal
                    : null
                }
                disabled={busy || dirty || mustRefresh}
                onPreview={previewManagement}
                onDiscard={() => setManagement(null)}
                onApply={applyManagement}
              />
            </div>
          )
        }}
      >
        {review && (
          <HandoverDialog
            tasks={review}
            record={record}
            draft={draft}
            cancel={() => {
              setReview(null);
              setDraft(previousDraft.current ?? structuredClone(record.configuration));
            }}
            submit={(handover) => {
              setReview(null);
              saveConfiguration(draft, handover);
            }}
          />
        )}
      </TeamConsole>
    );
  }
  if (!directory.items.length && !issue)
    return (
      <div
        data-stars-world="violet"
        data-space="lobby"
        data-tour={firstLook}
        className="star-lobby"
      >
        <Stardust x={0} y={0} />
        {firstLook && (
          <Welcome
            close={() => {
              setFirstLook(false);
              try {
                localStorage.setItem("stars.intro.18", "1");
              } catch {
                /* Private session */
              }
            }}
          />
        )}
        {!firstLook && (
          <section>
            <Link
              href="/?mode=kosmora&space=kosmora"
              onNavigate={(event) => {
                if (onHome) {
                  event.preventDefault();
                  onHome();
                }
              }}
            >
              ← В Kosmora
            </Link>
            <h1>Stars</h1>
            {busy && !pendingCreate ? (
              <p role="status">Открываем карту…</p>
            ) : (
              <>
                <p>Создайте команду, чтобы добавить первых агентов.</p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    create();
                  }}
                >
                  <input
                    required
                    aria-label="Название команды"
                    maxLength={120}
                    placeholder="Название команды"
                    value={pendingCreate?.name ?? name}
                    disabled={busy || !!pendingCreate}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <button
                    className="next-star"
                    disabled={busy || !(pendingCreate?.name ?? name.trim())}
                  >
                    {busy ? "Создаём…" : "Создать команду"}
                  </button>
                </form>
                <Link href="/stars/organizations/members">Мои приглашения</Link>
                <Link href="/agent-studio">Agent Studio</Link>
                <button
                  onClick={() =>
                    void run(
                      (signal) => refreshDirectory(signal),
                      () => setIssue("Не удалось обновить каталог.")
                    )
                  }
                >
                  Обновить каталог
                </button>
              </>
            )}
          </section>
        )}
      </div>
    );
  const Container = embedded ? "section" : "main";
  return (
    <Container data-stellar-directory="" className={styles.page} aria-label="Organization Canvas">
      <header className={styles.header}>
        <div>
          <Link
            href="/?mode=kosmora&space=kosmora"
            onNavigate={(event) => {
              if (onHome) {
                event.preventDefault();
                onHome();
              }
            }}
          >
            ← В Kosmora
          </Link>
          <Link href="/stars/organizations/members">Мои приглашения</Link>
          <Link href="/agent-studio">Agent Studio</Link>
          <h1>Stars</h1>
          <p className={styles.muted}>Создайте команду или откройте существующую.</p>
        </div>
        <button
          disabled={busy || Boolean(pendingCreate)}
          onClick={() =>
            void run(
              (signal) => refreshDirectory(signal),
              () => setIssue("Не удалось обновить каталог.")
            )
          }
        >
          Обновить каталог
        </button>
      </header>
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

      <section id="teams" className={styles.panel} aria-label="Каталог организаций">
        <h2>Ваши организации</h2>
        <form
          className={styles.bar}
          onSubmit={(event) => {
            event.preventDefault();
            create();
          }}
        >
          <label>
            Название новой организации
            <input
              maxLength={120}
              value={pendingCreate?.name ?? name}
              disabled={busy || Boolean(pendingCreate)}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <button type="submit" disabled={busy || !(pendingCreate?.name ?? name.trim())}>
            {pendingCreate ? "Повторить создание" : "Создать организацию"}
          </button>
        </form>
        <div className={styles.directory}>
          {directory.items.map((item) => (
            <button
              key={item.team_scope}
              disabled={busy || Boolean(pendingCreate)}
              onClick={() => select(item.team_scope)}
            >
              <strong>{item.name}</strong>
              <small>Версия {item.version}</small>
            </button>
          ))}
        </div>
        {!directory.items.length && !busy && (
          <p className={styles.muted}>Нет загруженных организаций.</p>
        )}
        {directory.next_cursor && (
          <button
            disabled={busy || Boolean(pendingCreate)}
            onClick={() =>
              void run(
                (signal) => refreshDirectory(signal, directory.next_cursor!),
                () => setIssue("Не удалось загрузить следующую страницу.")
              )
            }
          >
            Ещё организации
          </button>
        )}
      </section>
    </Container>
  );
}

function HandoverDialog({
  tasks,
  record,
  draft,
  cancel,
  submit
}: {
  tasks: OrganizationOpenTask[];
  record: RecordView;
  draft: StarsOrganizationInput;
  cancel: () => void;
  submit: (value: OrganizationHandover) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const [target, setTarget] = useState("");
  const choices = draft.assignments.flatMap((a) => {
    const person = draft.participants.find((p) => p.id === a.participant_id);
    if (
      !person ||
      person.kind !== "agent" ||
      person.archived ||
      (person.status ?? "active") !== "active" ||
      (a.status ?? "active") !== "active" ||
      !record.assignments.some((x) => x.assignment_id === a.id && x.available_for_future_execution)
    )
      return [];
    return [
      {
        id: a.id,
        label:
          person.name +
          " · " +
          a.title +
          " · " +
          draft.departments.find((d) => d.id === a.department_id)?.name
      }
    ];
  });
  return (
    <dialog ref={ref} aria-labelledby="handover-heading" onCancel={cancel}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (target)
            submit({
              assignment_id: target,
              confirm: true,
              tasks: tasks.map(({ plan_id, plan_version, node_id }) => ({
                plan_id,
                plan_version,
                node_id
              }))
            });
        }}
      >
        <div className="dialog-header">
          <h2 id="handover-heading">Передача поручений</h2>
        </div>
        <div className="dialog-body">
          <p>
            Открытые поручения перейдут выбранному агенту. Ручные планы обновятся вместе с составом
            команды. Завершённые работы сохранят авторство.
          </p>
          <ol style={{ maxHeight: "28vh", overflowY: "auto", overflowWrap: "anywhere" }}>
            {tasks.map((t) => (
              <li key={t.plan_id + ":" + t.node_id}>
                {t.plan_title} · {t.title}
              </li>
            ))}
          </ol>
          {choices.length ? (
            <label className="form-label">
              Новый исполнитель
              <select
                className="form-input"
                required
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              >
                <option value="">Выберите агента</option>
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p role="alert">
              Нет доступных исполнителей. Сначала добавьте или возобновите другого агента.
            </p>
          )}
        </div>
        <div className="dialog-footer">
          <button type="button" className="button" onClick={cancel}>
            Отмена
          </button>
          <button type="submit" className="button primary" disabled={!target}>
            Передать и сохранить
          </button>
        </div>
      </form>
    </dialog>
  );
}
