"use client";

import { useState } from "react";
import { TabExcerpt } from "./tab-excerpt";
import styles from "./stars.module.css";

export type StarsNodeMessage = {
  id: string;
  node_id: string;
  graph_version: number;
  author_id: string;
  text: string;
};

export function StarsNodeMessages({
  browserMission,
  path,
  nodeId,
  version,
  messages,
  writable,
  onApply
}: {
  browserMission?: string;
  path: string;
  nodeId: string;
  version: number;
  messages: StarsNodeMessage[];
  writable: boolean;
  onApply?: (message: StarsNodeMessage) => void;
}) {
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<{ id: string; version: number } | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const recorded = draft && messages.some(({ id }) => id === draft.id);
  const value = recorded ? "" : text;

  const send = async () => {
    if (!value.trim() || pending) return;
    const attempt = draft ?? { id: crypto.randomUUID(), version };
    setDraft(attempt);
    setPending(true);
    setNotice("");
    try {
      const response = await fetch(path + "/node-messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          node_id: nodeId,
          graph_version: attempt.version,
          client_request_id: attempt.id,
          text: value.trim()
        })
      });
      if (response.ok) {
        setText("");
        return;
      }
      if (response.status < 500) setDraft(null);
      setNotice(
        response.status === 409
          ? "Шаг изменился или завершился. Проверьте текущее состояние."
          : response.status === 403 || response.status === 404
            ? "Отправка недоступна."
            : "Подтверждение потеряно. Можно проверить запись повтором."
      );
    } catch {
      setNotice("Подтверждение потеряно. Можно проверить запись повтором.");
    } finally {
      setPending(false);
    }
  };

  return (
    <section className={styles.work} aria-label="Сообщения шага">
      <h4>Сообщения шага</h4>
      {messages.length > 0 && (
        <ul>
          {messages.map((message) => (
            <li key={message.author_id + "/" + message.id}>
              {message.author_id} · план v{message.graph_version} · {message.text}
              {onApply && (
                <button type="button" onClick={() => onApply(message)}>
                  Добавить в поручение
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {writable && (
        <>
          {browserMission && !pending && (!draft || recorded) && (
            <TabExcerpt
              mission={browserMission}
              agent={nodeId}
              goal={value}
              remaining={4000 - value.length - (value ? 1 : 0)}
              append={(excerpt) => {
                setText(value ? value + " " + excerpt : excerpt);
                setDraft(null);
                setNotice("");
              }}
            />
          )}
          <label>
            Сообщение для шага
            <textarea
              maxLength={4000}
              value={value}
              disabled={pending}
              onChange={(event) => {
                setText(event.target.value);
                setDraft(null);
                setNotice("");
              }}
            />
          </label>
          <button type="button" disabled={pending || !value.trim()} onClick={() => void send()}>
            {draft && !recorded ? "Проверить отправку" : "Записать сообщение"}
          </button>
        </>
      )}
      {notice && !recorded && <p role="status">{notice}</p>}
    </section>
  );
}
