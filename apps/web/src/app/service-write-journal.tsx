"use client";

import { OrbitSelect } from "./ui/orbit-select";
import { useEffect, useRef, useState } from "react";
import styles from "./integration-tools.module.css";

type Status =
  "preview" | "running" | "uncertain" | "completed" | "observed" | "rejected" | "cancelled";
type VersionedRef = { id: string; version: number };
type WorkflowChoice = VersionedRef & { name: string; archived_at?: string | null };
type Receipt = {
  operation_id: string;
  receipt_url: string;
  request_id: string;
  argument_version: number;
  status: Status;
  arguments: {
    target_id: string;
    value: boolean;
    work_result?: VersionedRef;
    workflow?: VersionedRef;
  };
  readback?: { value: boolean; observed_at: string; revision?: string } | null;
  provider_acknowledged?: boolean;
  previous_value: boolean;
  reason: string | null;
  automation_inbox_id: string | null;
};

const statuses: Record<Status, string> = {
  preview: "Ожидает подтверждения",
  running: "Выполняется",
  uncertain: "Результат неизвестен · требуется сверка",
  completed: "Подтверждено",
  observed: "Нужное состояние наблюдается, ответ провайдера потерян",
  rejected: "Изменение отклонено",
  cancelled: "Отменено"
};

const accessLost = (reason?: string | null) =>
  reason === "SERVICE_RECONNECT_REQUIRED" ||
  reason === "SERVICE_CONNECTION_CHANGED" ||
  reason === "SERVICE_WRITE_SCOPE_REQUIRED";

function receiptStatus(row: Receipt) {
  if (row.status === "rejected") {
    if (accessLost(row.reason)) return "Доступ отозван · изменение не отправлено";
    if (row.reason === "SERVICE_PROVIDER_REFUSED") return "Провайдер отклонил изменение";
  }
  if (row.status === "uncertain" && accessLost(row.reason))
    return "Результат неизвестен · доступ к сверке отозван";
  if (row.status === "completed" && row.provider_acknowledged === false)
    return "Подтверждено · состояние уже было установлено";
  return statuses[row.status];
}

export function WorkServiceActions({
  project,
  workResult
}: {
  project: string;
  workResult: VersionedRef;
}) {
  const [services, setServices] = useState<{ id: string; enabled: boolean }[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowChoice[]>([]);
  const base = `/api/v1/projects/${encodeURIComponent(project)}`;
  useEffect(() => {
    const controller = new AbortController();
    const init = { cache: "no-store" as const, signal: controller.signal };
    void fetch(base + "/integrations/services", init)
      .then(async (response) => {
        if (!response.ok) return;
        const data = (await response.json()) as {
          stopped: boolean;
          services: {
            id: string;
            account?: { write_available?: boolean; write_enabled?: boolean };
          }[];
        };
        if (!controller.signal.aborted)
          setServices(
            data.services
              .filter(
                ({ id, account }) =>
                  (id === "gmail" || id === "google-calendar") &&
                  (account?.write_available || account?.write_enabled)
              )
              .map(({ id, account }) => ({
                id,
                enabled: Boolean(account?.write_enabled && !data.stopped)
              }))
          );
      })
      .catch(() => undefined);
    void fetch(base + "/workflows", init)
      .then(async (response) => {
        if (!response.ok) return;
        const { items } = (await response.json()) as { items: WorkflowChoice[] };
        if (!controller.signal.aborted)
          setWorkflows(items.filter(({ archived_at }) => !archived_at));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [base]);
  return services.map(({ id, enabled }) => (
    <ServiceWriteJournal
      key={project + ":" + workResult.id + ":" + id}
      project={project}
      service={id}
      enabled={enabled}
      workResult={workResult}
      workflows={workflows}
    />
  ));
}

const receiptIdFromLocation = () => {
  const id = new URLSearchParams(location.hash.slice(1)).get("service_write");
  return id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(id) ? id : null;
};

export function ServiceWriteJournal({
  project,
  service,
  enabled,
  workResult,
  workflows = []
}: {
  project: string;
  service: string;
  enabled: boolean;
  workResult?: VersionedRef;
  workflows?: WorkflowChoice[];
}) {
  const path = `/api/v1/projects/${encodeURIComponent(project)}/integrations/accounts/${service}/writes`;
  const workId = workResult?.id;
  const [workflowId, setWorkflowId] = useState("");
  const workflow = workflows.find(({ id }) => id === workflowId);
  const gmail = service === "gmail";
  const [rows, setRows] = useState<Receipt[]>([]);
  const [target, setTarget] = useState("");
  const [value, setValue] = useState(true);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(path + (workId ? "?work_id=" + encodeURIComponent(workId) : ""), {
      cache: "no-store",
      signal: controller.signal
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const journal = (await response.json()) as { operations: Receipt[] };
        const target = receiptIdFromLocation();
        if (!workId && target && !journal.operations.some((row) => row.operation_id === target)) {
          const receipt = await fetch(`${path}/${target}`, {
            cache: "no-store",
            signal: controller.signal
          });
          if (receipt.ok) journal.operations.unshift((await receipt.json()) as Receipt);
        }
        if (!controller.signal.aborted)
          setRows((current) => [
            ...current,
            ...journal.operations.filter(
              (operation) => !current.some((item) => item.operation_id === operation.operation_id)
            )
          ]);
      })
      .catch(() => {
        if (!controller.signal.aborted) setMessage("Журнал изменений недоступен.");
      });
    return () => controller.abort();
  }, [path, workId]);

  useEffect(() => {
    const operation = rows.find((row) => receiptIdFromLocation() === row.operation_id);
    if (!operation || !details.current) return;
    details.current.open = true;
    document.getElementById(`service-write-${operation.operation_id}`)?.scrollIntoView();
  }, [rows]);

  async function submit(action: "preview" | "confirm" | "cancel" | "reconcile", row?: Receipt) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    const id = row?.request_id ?? requestId ?? crypto.randomUUID();
    if (action === "preview") setRequestId(id);
    try {
      const response = await fetch(
        action === "preview" ? `${path}/preview` : `${path}/${row?.operation_id}/${action}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            action !== "preview"
              ? { argument_version: row?.argument_version }
              : {
                  request_id: id,
                  arguments: row?.arguments ?? {
                    target_id: target.trim(),
                    value,
                    ...(workResult ? { work_result: workResult } : {}),
                    ...(workflow
                      ? { workflow: { id: workflow.id, version: workflow.version } }
                      : {})
                  }
                }
          )
        }
      );
      const result = (await response.json()) as Receipt & { error?: { code: string } };
      if (!response.ok) {
        const code = result.error?.code;
        if (row && action === "confirm" && code && accessLost(code)) {
          setRows((current) =>
            current.map((item) =>
              item.operation_id === row.operation_id
                ? { ...item, status: "rejected", reason: code }
                : item
            )
          );
        }
        if (row && code === "SERVICE_PREVIEW_STALE") {
          setRows((current) =>
            current.map((item) =>
              item.operation_id === row.operation_id
                ? { ...item, reason: "SERVICE_PREVIEW_STALE" }
                : item
            )
          );
        }
        setMessage(
          result.error?.code === "SERVICE_PREVIEW_STALE" ||
            result.error?.code === "SERVICE_WORK_RESULT_CHANGED"
            ? "Данные изменились. Обновите предпросмотр перед подтверждением."
            : "Действие недоступно. Проверьте права и подключение."
        );
        return;
      }
      setRows((current) => [
        result,
        ...current.filter((item) => item.operation_id !== result.operation_id)
      ]);
      if (result.status !== "preview" && result.request_id === id) setRequestId(null);
    } catch {
      setMessage("Ответ потерян. Обновите страницу для сверки с журналом.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const effect = (selected: boolean) =>
    gmail ? (selected ? "со звездой" : "без звезды") : selected ? "занят" : "свободен";
  return (
    <details ref={details}>
      <summary>
        {gmail ? "Gmail · Установить или снять звезду" : "Google Calendar · Изменить занятость"}
      </summary>
      {!enabled && workResult && <p>Подключите права на изменение в «Приложениях».</p>}
      {enabled && (
        <form
          className={styles.root}
          onSubmit={(event) => {
            event.preventDefault();
            void submit("preview");
          }}
        >
          <label>
            {gmail ? "Идентификатор письма" : "Идентификатор события"}
            <input
              required
              pattern="[a-zA-Z0-9_\\-]{1,256}"
              maxLength={256}
              value={target}
              disabled={busy}
              onChange={(event) => setTarget(event.target.value)}
            />
          </label>
          <label>
            Новое состояние
            <OrbitSelect
              value={String(value)}
              disabled={busy}
              onChange={(event) => setValue(event.target.value === "true")}
            >
              <option value="true">{effect(true)}</option>
              <option value="false">{effect(false)}</option>
            </OrbitSelect>
          </label>
          {workResult && <p>Результат Work · версия {workResult.version}</p>}
          {workflows.length > 0 && (
            <label>
              Сценарий для события автоматизации
              <OrbitSelect
                value={workflowId}
                disabled={busy}
                onChange={(event) => setWorkflowId(event.target.value)}
              >
                <option value="">Не связывать со сценарием</option>
                {workflows.map(({ id, name, version }) => (
                  <option key={id} value={id}>
                    {name} · версия {version}
                  </option>
                ))}
              </OrbitSelect>
            </label>
          )}
          <button type="submit" disabled={busy || !target.trim()}>
            Предпросмотр изменения
          </button>
        </form>
      )}
      <h4>Журнал изменений</h4>
      {message && <p role="status">{message}</p>}
      <ul>
        {rows.map((row) => {
          const edited =
            row.request_id === requestId &&
            (row.arguments.target_id !== target.trim() ||
              row.arguments.value !== value ||
              row.arguments.workflow?.id !== workflow?.id ||
              row.arguments.workflow?.version !== workflow?.version);
          const stale =
            workResult &&
            (row.arguments.work_result?.id !== workResult.id ||
              row.arguments.work_result.version !== workResult.version);
          const conflict = row.status === "preview" && row.reason === "SERVICE_PREVIEW_STALE";
          return (
            <li key={row.operation_id} id={`service-write-${row.operation_id}`}>
              <p>
                {row.arguments.target_id} · {effect(row.previous_value)} →{" "}
                {effect(row.arguments.value)} · {receiptStatus(row)}
              </p>
              <small>
                <a href={row.receipt_url}>Операция {row.operation_id}</a>
                {" · предпросмотр "}
                {row.argument_version}
                {row.arguments.work_result && (
                  <>
                    {" · "}
                    <a
                      href={`/?project=${encodeURIComponent(project)}&view=plan&work=${encodeURIComponent(row.arguments.work_result.id)}`}
                    >
                      Work, версия {row.arguments.work_result.version}
                    </a>
                  </>
                )}
              </small>
              {row.readback && (
                <p>
                  Считано из сервиса: {effect(row.readback.value)} ·{" "}
                  {new Date(row.readback.observed_at).toLocaleString("ru-RU")}
                  {row.readback.revision && (
                    <>
                      {" "}
                      · версия объекта <code>{row.readback.revision}</code>
                    </>
                  )}
                </p>
              )}
              {stale && row.status === "preview" && (
                <p>Версия результата изменилась. Нужен новый предпросмотр.</p>
              )}
              {conflict && <p>Объект изменился или предпросмотр устарел.</p>}
              {row.automation_inbox_id && <p>Квитанция автоматизации {row.automation_inbox_id}</p>}
              {row.status === "preview" && (
                <div className={styles.actions}>
                  <button
                    type="button"
                    disabled={!enabled || busy || edited || stale || conflict}
                    onClick={() => void submit("confirm", row)}
                  >
                    Подтвердить изменение
                  </button>
                  {conflict && (
                    <button
                      type="button"
                      disabled={!enabled || busy || stale}
                      onClick={() => {
                        setTarget(row.arguments.target_id);
                        setValue(row.arguments.value);
                        setWorkflowId(row.arguments.workflow?.id ?? "");
                        void submit("preview", row);
                      }}
                    >
                      Обновить предпросмотр
                    </button>
                  )}
                  <button type="button" disabled={busy} onClick={() => void submit("cancel", row)}>
                    Отменить
                  </button>
                </div>
              )}
              {(row.status === "running" || row.status === "uncertain") && (
                <button
                  type="button"
                  disabled={!enabled || busy}
                  onClick={() => void submit("reconcile", row)}
                >
                  Сверить с сервисом
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
