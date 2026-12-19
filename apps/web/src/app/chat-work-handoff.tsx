"use client";

import { useEffect, useRef, useState } from "react";
import { ChatWorkProgress } from "./chat-work-progress";
import { WorkspaceIcon } from "./workspace-icons";
import "./work-inline.css";
import { shouldReplayHandoff } from "./chat-work-handoff-retry";

const errors: Record<string, string> = {
  WORK_CHAT_SOURCE_NOT_FOUND: "Сообщение больше недоступно для передачи.",
  WORK_CHAT_SOURCE_UNSUPPORTED: "Для передачи нужны текст до 8000 символов и текстовые вложения.",
  WORK_CHAT_MATERIAL_CONFLICT: "В проекте есть одноимённый файл с другим содержимым.",
  WORK_CHAT_MATERIAL_LIMIT: "Вложения вместе с файлами проекта превышают допустимый объём.",
  PROJECT_INACTIVE: "Проект недоступен для новых поручений."
};

export function ChatWorkHandoff({
  owner,
  chatId,
  messageId,
  disabled
}: {
  owner?: string | null;
  chatId: string;
  messageId: string;
  disabled: boolean;
}) {
  const key = owner ? "kosmora:handoff:" + JSON.stringify([owner, chatId, messageId]) : null;
  const [link, remember] = useState<{ message: string; work: string; project: string } | null>(
    () => {
      try {
        if (!key) return null;
        const v = JSON.parse(localStorage.getItem(key) || "null") as {
          message: string;
          work: string;
          project: string;
        } | null;
        return v?.message === messageId &&
          typeof v.work === "string" &&
          typeof v.project === "string" &&
          [v.work, v.project].every((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id))
          ? v
          : null;
      } catch {
        return null;
      }
    }
  );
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
          const next = { message: messageId, work: value.id, project: value.project_id };
          remember(next);
          try {
            if (key) localStorage.setItem(key, JSON.stringify(next));
          } catch {
            /* still available for this session */
          }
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

  if (link) return <ChatWorkProgress chatId={chatId} inline={link} disabled={disabled} />;
  return (
    <div className="work-offer">
      <button
        type="button"
        className="kosmora-actions-trigger"
        disabled={disabled || busy}
        onClick={() => void transfer()}
      >
        <WorkspaceIcon name="work" />
        {busy ? "Передаём в Koswork…" : "Передать поручение в Koswork"}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
