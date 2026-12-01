"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./integration-tools.module.css";

type Status =
  "preview" | "running" | "uncertain" | "completed" | "observed" | "rejected" | "cancelled";
type Receipt = {
  operation_id: string;
  receipt_url: string;
  request_id: string;
  argument_version: number;
  status: Status;
  arguments: { target_id: string; value: boolean };
  previous_value: boolean;
  reason: string | null;
  automation_inbox_id: string | null;
};

const statuses: Record<Status, string> = {
  preview: "Ожидает подтверждения",
  running: "Выполняется",
  uncertain: "Результат требует сверки",
  completed: "Подтверждено",
  observed: "Нужное состояние наблюдается, ответ провайдера потерян",
  rejected: "Провайдер отклонил изменение",
  cancelled: "Отменено"
};

const receiptIdFromLocation = () => {
  const id = new URLSearchParams(location.hash.slice(1)).get("service_write");
  return id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(id) ? id : null;
};

export function ServiceWriteJournal({
  project,
  service,
  enabled
}: {
  project: string;
  service: string;
  enabled: boolean;
}) {
  const path = `/api/v1/projects/${encodeURIComponent(project)}/integrations/accounts/${service}/writes`;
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
    void fetch(path, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const journal = (await response.json()) as { operations: Receipt[] };
        const target = receiptIdFromLocation();
        if (target && !journal.operations.some((row) => row.operation_id === target)) {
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
  }, [path]);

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
    const id = requestId ?? crypto.randomUUID();
    if (action === "preview") setRequestId(id);
    try {
      const response = await fetch(
        row ? `${path}/${row.operation_id}/${action}` : `${path}/preview`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            row
              ? { argument_version: row.argument_version }
              : { request_id: id, arguments: { target_id: target.trim(), value } }
          )
        }
      );
      const result = (await response.json()) as Receipt & { error?: { code: string } };
      if (!response.ok) {
        setMessage(
          result.error?.code === "SERVICE_PREVIEW_STALE"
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
            <select
              value={String(value)}
              disabled={busy}
              onChange={(event) => setValue(event.target.value === "true")}
            >
              <option value="true">{effect(true)}</option>
              <option value="false">{effect(false)}</option>
            </select>
          </label>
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
            (row.arguments.target_id !== target.trim() || row.arguments.value !== value);
          return (
            <li key={row.operation_id} id={`service-write-${row.operation_id}`}>
              <p>
                {row.arguments.target_id} · {effect(row.previous_value)} →{" "}
                {effect(row.arguments.value)} · {statuses[row.status]}
              </p>
              <small>
                <a href={row.receipt_url}>Операция {row.operation_id}</a>
              </small>
              {row.automation_inbox_id && <p>Квитанция автоматизации {row.automation_inbox_id}</p>}
              {row.status === "preview" && (
                <div className={styles.actions}>
                  <button
                    type="button"
                    disabled={!enabled || busy || edited}
                    onClick={() => void submit("confirm", row)}
                  >
                    Подтвердить изменение
                  </button>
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
