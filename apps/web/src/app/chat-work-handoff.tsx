"use client";

import { useEffect, useRef, useState } from "react";
import { shouldReplayHandoff } from "./chat-work-handoff-retry";

const errors: Record<string, string> = {
  WORK_CHAT_SOURCE_NOT_FOUND: "Сообщение больше недоступно для передачи.",
  WORK_CHAT_SOURCE_UNSUPPORTED: "Для передачи нужны текст до 8000 символов и текстовые вложения.",
  WORK_CHAT_MATERIAL_CONFLICT: "В проекте есть одноимённый файл с другим содержимым.",
  WORK_CHAT_MATERIAL_LIMIT: "Вложения вместе с файлами проекта превышают допустимый объём.",
  PROJECT_INACTIVE: "Проект недоступен для новых поручений."
};

export function ChatWorkHandoff({
  chatId,
  messageId,
  disabled
}: {
  chatId: string;
  messageId: string;
  disabled: boolean;
}) {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => () => active.current?.abort(), []);

  const transfer = async () => {
    if (active.current || disabled) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(undefined);
    const fallback = "Не удалось подтвердить передачу. Повторите её из этого сообщения.";
    const url = `/api/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/work`;
    try {
      let attempts = 0;
      // One replay of the exact same idempotent request after an uncertain
      // transport failure: the server derives the same key and returns the
      // original Work instead of creating a duplicate.
      while (true) {
        let outcome: "network" | "http" = "network";
        let status: number | undefined;
        let value: { id?: string; project_id?: string; error?: string } | null = null;
        try {
          const response = await fetch(url, {
            method: "POST",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])
          });
          outcome = "http";
          status = response.status;
          value = (await response.json()) as {
            id?: string;
            project_id?: string;
            error?: string;
          };
        } catch {
          outcome = "network";
        }
        if (controller.signal.aborted) return;
        if (value && status !== undefined && status < 400 && value.id && value.project_id) {
          const query = new URLSearchParams({
            project: value.project_id,
            view: "plan",
            work: value.id
          });
          window.location.assign(`/?${query}`);
          return;
        }
        if (shouldReplayHandoff(outcome, status, attempts)) {
          attempts += 1;
          continue;
        }
        setError(errors[value?.error ?? ""] ?? fallback);
        return;
      }
    } catch {
      if (!controller.signal.aborted) setError(fallback);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="kosmora-actions-trigger"
        disabled={disabled || busy}
        onClick={() => void transfer()}
      >
        {busy ? "Передаём в Koswork…" : "Передать поручение в Koswork"}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
