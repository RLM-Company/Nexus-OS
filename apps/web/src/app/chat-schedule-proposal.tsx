"use client";
import { createContext, useContext, useRef, useState } from "react";
import styles from "./chat-code.module.css";

type Proposal = {
  text: string;
  kind: "chat" | "reminder";
  delay_minutes?: number;
  due_at?: string;
  repeat_minutes?: number;
};
export const ScheduleChatContext = createContext<{ chatId?: string | undefined; ready: boolean }>({
  ready: false
});

export function parseScheduleProposal(raw: string): Proposal | null {
  if (raw.length > 5000) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const p = value as Record<string, unknown>;
    if (
      Object.keys(p).some(
        (key) => !["text", "kind", "delay_minutes", "due_at", "repeat_minutes"].includes(key)
      ) ||
      typeof p.text !== "string" ||
      !p.text.trim() ||
      p.text.length > 2000 ||
      (p.kind !== "chat" && p.kind !== "reminder") ||
      (p.delay_minutes !== undefined) === (p.due_at !== undefined)
    )
      return null;
    if (
      p.delay_minutes !== undefined &&
      (typeof p.delay_minutes !== "number" ||
        !Number.isInteger(p.delay_minutes) ||
        p.delay_minutes < 1 ||
        p.delay_minutes > 525600)
    )
      return null;
    if (
      p.due_at !== undefined &&
      (typeof p.due_at !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(p.due_at) ||
        !Number.isFinite(Date.parse(p.due_at)))
    )
      return null;
    if (
      p.repeat_minutes !== undefined &&
      (typeof p.repeat_minutes !== "number" ||
        !Number.isInteger(p.repeat_minutes) ||
        p.repeat_minutes < 1 ||
        p.repeat_minutes > 43200)
    )
      return null;
    return {
      text: p.text,
      kind: p.kind,
      ...(typeof p.delay_minutes === "number" ? { delay_minutes: p.delay_minutes } : {}),
      ...(typeof p.due_at === "string" ? { due_at: p.due_at } : {}),
      ...(typeof p.repeat_minutes === "number" ? { repeat_minutes: p.repeat_minutes } : {})
    };
  } catch {
    return null;
  }
}

export function ChatScheduleProposal({ raw }: { raw: string }) {
  const context = useContext(ScheduleChatContext);
  const proposal = parseScheduleProposal(raw);
  if (!proposal || !context.ready)
    return <p>Предложение расписания доступно после завершения ответа.</p>;
  return (
    <ScheduleConfirmation
      key={raw + ":" + (context.chatId ?? "reminder")}
      proposal={proposal}
      chatId={context.chatId}
    />
  );
}
function ScheduleConfirmation({
  proposal,
  chatId
}: {
  proposal: Proposal;
  chatId?: string | undefined;
}) {
  const [text, setText] = useState(proposal.text);
  const [email, setEmail] = useState(false);
  const [search, setSearch] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{ id: string; due_at: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [manualAccepted, setManualAccepted] = useState(false);
  const manualKey = useRef<string | null>(null);
  const request = useRef<{ key: string; body: string } | null>(null);
  const submit = async () => {
    if (busy || receipt || !text.trim() || (proposal.kind === "chat" && !chatId)) return;
    setBusy(true);
    setNotice("");
    try {
      // Retain exact payload after an ambiguous failure, including the first due date.
      if (!request.current) {
        const due =
          proposal.due_at ?? new Date(Date.now() + proposal.delay_minutes! * 60000).toISOString();
        if (Date.parse(due) <= Date.now())
          throw Error("Время уже прошло. Попросите новое расписание.");
        const key = crypto.randomUUID();
        request.current = {
          key,
          body: JSON.stringify({
            client_request_id: key,
            kind: "message",
            mode: "once",
            automatic: proposal.kind,
            text: text.trim(),
            due_at: due,
            ...(proposal.kind === "chat" ? { chat_id: chatId } : {}),
            ...(proposal.repeat_minutes ? { interval_minutes: proposal.repeat_minutes } : {}),
            time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            email_notify: email,
            web_search: proposal.kind === "chat" && search
          })
        };
      }
      const result = await fetch("/api/v1/scheduled-dispatches", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: request.current.body,
        signal: AbortSignal.timeout(20000)
      });
      if (!result.ok) throw Error("Сервер не подтвердил расписание (HTTP " + result.status + ").");
      setReceipt((await result.json()) as { id: string; due_at: string });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Расписание не подтверждено.");
    } finally {
      setBusy(false);
    }
  };
  const runNow = async () => {
    if (!receipt || busy || manualAccepted) return;
    setBusy(true);
    setNotice("");
    try {
      manualKey.current ??= crypto.randomUUID();
      const result = await fetch(
        `/api/v1/scheduled-dispatches/${encodeURIComponent(receipt.id)}/run-now`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ client_request_id: manualKey.current }),
          signal: AbortSignal.timeout(20000)
        }
      );
      if (!result.ok) throw Error("Сервер не принял запуск (HTTP " + result.status + ").");
      setManualAccepted(true);
      setNotice("Внеплановый запуск в очереди. Исходное расписание сохранено.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Запуск не подтверждён.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.scheduleProposal}>
      <strong>
        {proposal.kind === "reminder"
          ? "Предложение напоминания"
          : "Предложение автоматической задачи"}
      </strong>
      <textarea
        aria-label="Текст запланированной задачи"
        value={text}
        onChange={(event) => setText(event.target.value)}
        disabled={busy || !!receipt || !!request.current}
        maxLength={2000}
      />
      <p>
        {proposal.due_at
          ? new Date(proposal.due_at).toLocaleString("ru-RU", {
              dateStyle: "medium",
              timeStyle: "short"
            })
          : "Через " + proposal.delay_minutes + " мин после подтверждения"}
        {proposal.repeat_minutes ? " · затем каждые " + proposal.repeat_minutes + " мин" : ""}
      </p>
      <label>
        <input
          type="checkbox"
          checked={email}
          onChange={(event) => setEmail(event.target.checked)}
          disabled={busy || !!receipt || !!request.current}
        />
        Уведомить по подтверждённой почте
      </label>
      {proposal.kind === "chat" && (
        <label>
          <input
            type="checkbox"
            checked={search}
            onChange={(event) => setSearch(event.target.checked)}
            disabled={busy || !!receipt || !!request.current}
          />
          Разрешить веб-поиск
        </label>
      )}
      {proposal.kind === "chat" && (
        <small>
          Автоматические запросы могут расходовать токены. Обычное напоминание не вызывает модель.
        </small>
      )}
      {proposal.kind === "chat" && !chatId && <small>Автозапросы доступны в обычном чате.</small>}
      {receipt ? (
        <p role="status">
          Расписание создано ·{" "}
          {new Date(receipt.due_at).toLocaleString("ru-RU", {
            dateStyle: "medium",
            timeStyle: "short"
          })}
        </p>
      ) : (
        <button
          type="button"
          disabled={busy || !text.trim() || (proposal.kind === "chat" && !chatId)}
          onClick={() => void submit()}
        >
          {request.current ? "Повторить подтверждение" : "Подтвердить расписание"}
        </button>
      )}
      {receipt && (
        <button type="button" disabled={busy || manualAccepted} onClick={() => void runNow()}>
          {manualAccepted ? "Запуск принят" : "Запустить сейчас"}
        </button>
      )}
      {notice && <p role="status">{notice}</p>}
      <a href="/personal-settings#scheduled-dispatches">Открыть задачи и статусы</a>
    </div>
  );
}
