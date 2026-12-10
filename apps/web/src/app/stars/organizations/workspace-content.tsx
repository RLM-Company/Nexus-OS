"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type {
  AutonomyLevel,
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
import { OrganizationStarMap } from "./organization-star-map";
import { newId } from "./organization-layout";
import styles from "./organization.module.css";

const endpoint = "/api/v1/stars/organizations";
type RecordView = StarsOrganization & { assignments: AssignmentView[]; execution_enabled: false };
type DirectoryItem = { team_scope: string; version: number; name: string; changed_at: string };
type Directory = { items: DirectoryItem[]; next_cursor: string | null };
class RequestError extends Error {
  constructor(readonly status: number) {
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
  if (!response.ok) throw new RequestError(response.status);
  return response.json() as Promise<T>;
}
const unavailable = (error: unknown) =>
  error instanceof RequestError && [401, 403, 404, 410, 423].includes(error.status);
const same = (a: StarsOrganizationInput, b: StarsOrganizationInput) =>
  JSON.stringify(a) === JSON.stringify(b);

export default function OrganizationsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [directory, setDirectory] = useState<Directory>({ items: [], next_cursor: null });
  const [record, setRecord] = useState<RecordView | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const controlsButton = useRef<HTMLButtonElement>(null);
  const [management, setManagement] = useState<{
    input: ManagementProposalInput;
    proposal: ManagementProposal;
  } | null>(null);
  const [draft, setDraft] = useState<StarsOrganizationInput | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(true);
  const [issue, setIssue] = useState("");
  const [receipt, setReceipt] = useState("");
  const [mustRefresh, setMustRefresh] = useState(false);
  const [pendingCreate, setPendingCreate] = useState<{ id: string; name: string } | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const dirty = Boolean(record && draft && !same(record.configuration, draft));

  const open = (next: RecordView) => {
    setManagement(null);
    setRecord(next);
    setDraft(structuredClone(next.configuration));
    setMustRefresh(false);
    const url = new URL(window.location.href);
    url.searchParams.set("team", next.team_scope);
    window.history.replaceState(window.history.state, "", url.pathname + url.search);
  };
  const clear = () => {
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
        if (!id || controller.signal.aborted) return;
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
  useEffect(() => {
    if (!controlsOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setControlsOpen(false);
        controlsButton.current?.focus();
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [controlsOpen]);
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
  const save = () => {
    if (!record || !draft || !dirty || mustRefresh) return;
    const id = record.team_scope;
    const expected = record.version;
    void run(
      async (signal) => {
        const next = await request<RecordView>(
          endpoint + "/" + encodeURIComponent(id),
          signal,
          "PUT",
          { expected_version: expected, configuration: draft }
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
        setReceipt("Структура сохранена. Версия " + next.version + ".");
      },
      (error) => {
        if (error instanceof RequestError && [400, 422].includes(error.status)) {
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
  const Container = embedded ? "section" : "main";
  return (
    <Container
      className={`${styles.page} ${record ? styles.canvasPage : ""}`}
      aria-label="Organization Canvas"
    >
      <header className={styles.header}>
        <div>
          <Link href="/stars">← Stars</Link>
          <Link href="/stars/organizations/members">Мои приглашения и должности</Link>
          <Link href="/agent-studio">Agent Studio</Link>
          <Link href="/">Kosmora</Link>
          <h1>Stars</h1>
          <p className={styles.muted}>
            {record ? record.configuration.name : "Команды агентов · космическая карта"}
          </p>
        </div>
        {record && (
          <button
            ref={controlsButton}
            type="button"
            aria-controls="stars-controls"
            aria-expanded={controlsOpen}
            onClick={() => setControlsOpen((value) => !value)}
          >
            Управление Stars
          </button>
        )}
        <button
          type="button"
          disabled={busy || Boolean(pendingCreate)}
          onClick={() => {
            if (dirty && !window.confirm("Отказаться от несохранённых изменений?")) return;
            void run(
              async (signal) => {
                setRecord(null);
                setDraft(null);
                setMustRefresh(false);
                await refreshDirectory(signal);
              },
              () => setIssue("Не удалось обновить каталог.")
            );
          }}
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
      {!record || !draft ? (
        <section className={styles.panel} aria-label="Каталог организаций">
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
                onChange={(e) => setName(e.target.value)}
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
                type="button"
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
              type="button"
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
      ) : (
        <>
          <div className={styles.mapStage}>
            <OrganizationStarMap
              key={record.team_scope + ":" + record.version}
              organization={record}
              draft={draft}
              change={setDraft}
              disabled={busy || dirty || mustRefresh}
              onAccessLost={() => {
                clear();
                setIssue("Доступ к организации недоступен. Данные в окне очищены.");
              }}
            />
          </div>
          <aside
            id="stars-controls"
            className={styles.controlPanel}
            aria-label="Управление организацией Stars"
            hidden={!controlsOpen}
          >
            <button
              type="button"
              className={styles.closeControls}
              onClick={() => {
                setControlsOpen(false);
                controlsButton.current?.focus();
              }}
            >
              Закрыть панель управления
            </button>
            <section className={styles.panel} aria-label="Настройки организации">
              <fieldset className={styles.form} disabled={busy}>
                <div className={styles.bar}>
                  <label>
                    Название организации
                    <input
                      maxLength={120}
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </label>
                  <label>
                    Автономность организации
                    <select
                      value={draft.autonomy}
                      onChange={(e) =>
                        setDraft({ ...draft, autonomy: e.target.value as AutonomyLevel })
                      }
                    >
                      {["A0", "A1", "A2", "A3", "A4", "A5", "A6"].map((level) => (
                        <option key={level}>{level}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className={styles.primary}
                    onClick={save}
                    disabled={!dirty || mustRefresh}
                  >
                    Сохранить структуру
                  </button>
                  <button type="button" onClick={() => select(record.team_scope)}>
                    Загрузить сохранённую версию
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (dirty && !window.confirm("Отказаться от несохранённых изменений?"))
                        return;
                      setRecord(null);
                      setDraft(null);
                      setMustRefresh(false);
                      setIssue("");
                      setReceipt("");
                    }}
                  >
                    К каталогу
                  </button>
                </div>
                <p className={styles.muted}>
                  Сохранённая версия {record.version} ·{" "}
                  {dirty ? "Есть несохранённые изменения" : "Нет несохранённых изменений"} ·
                  Исполнение выключено
                </p>
              </fieldset>
            </section>
            <ManagementPanel
              key={record.team_scope + ":" + record.version}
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
            <OrganizationMessages
              key={record.team_scope + ":" + record.version}
              organization={record}
              disabled={busy || dirty || mustRefresh}
              onAccessLost={() => {
                clear();
                setIssue("Доступ к организации недоступен. Данные в окне очищены.");
              }}
            />
            <OrganizationTasks
              key={record.team_scope + ":" + record.version}
              organization={record}
              disabled={busy || dirty || mustRefresh}
              onAccessLost={() => {
                clear();
                setIssue("Доступ к организации недоступен. Данные в окне очищены.");
              }}
            />
            <OrganizationMeetings
              key={record.team_scope + ":" + record.version}
              organization={record}
              disabled={busy || dirty || mustRefresh}
              onAccessLost={() => {
                clear();
                setIssue("Доступ к организации недоступен. Данные в окне очищены.");
              }}
            />
            <OrganizationMembers
              key={record.team_scope + ":" + record.version}
              organization={record}
              disabled={busy || dirty || mustRefresh}
              onAccessLost={() => {
                clear();
                setIssue("Доступ к организации недоступен. Данные в окне очищены.");
              }}
            />
            <OrganizationMemory
              key={record.team_scope + ":" + record.version}
              organization={record}
              disabled={busy || dirty || mustRefresh}
              onAccessLost={() => {
                clear();
                setIssue("Доступ к организации недоступен. Данные в окне очищены.");
              }}
            />
            <OrganizationInitiatives
              key={record.team_scope + ":" + record.version}
              organization={record}
              disabled={busy || dirty || mustRefresh}
              onAccessLost={() => {
                clear();
                setIssue("Доступ к организации недоступен. Данные в окне очищены.");
              }}
            />
            <OrganizationRuntime
              key={record.team_scope + ":" + record.version}
              organization={record}
            />
            <OrganizationEditor
              key={record.team_scope}
              draft={draft}
              change={setDraft}
              observations={record.assignments}
              dirty={dirty}
              disabled={busy}
            />
          </aside>
        </>
      )}
    </Container>
  );
}
