"use client";
import { useCallback, useEffect, useState } from "react";
import styles from "./voice-assistant.module.css";

type MeetingParticipant = {
  id: string;
  role: "host" | "agent" | "human";
  capabilities: string[];
};
type Meeting = {
  id: string;
  title: string;
  status: "active" | "ended";
  version: number;
  participants: MeetingParticipant[];
  transcript: Array<{ participant_id: string; capability: string; text: string; at: string }>;
  tasks: Array<{ from: string; text: string; at: string }>;
  minutes: Array<{ at: string; kind: string; text: string }>;
};

const api = async <T,>(url: string, method: string, body?: unknown): Promise<T> => {
  const response = await fetch(url, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: body === undefined ? {} : { "content-type": "application/json" },
    cache: "no-store",
    credentials: "same-origin"
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as {
      error?: { code?: string } | string;
    } | null;
    const code =
      detail?.error && typeof detail.error === "object"
        ? detail.error.code
        : (detail?.error as string | undefined);
    throw new Error(code ?? `HTTP ${response.status}`);
  }
  return response.json() as Promise<T>;
};

/** Local test-call workspace for the meeting agent. It drives the real meeting
 * API against a synthetic adapter (explicitly `real: false`): grant/revoke,
 * transcript and minutes are live, but no external meeting is joined and no
 * real participation is claimed. */
export function MeetingPanel() {
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [title, setTitle] = useState("Локальная тестовая встреча");
  const [notice, setNotice] = useState("");
  const [utterance, setUtterance] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async (id: string) => {
    try {
      setMeeting(await api<Meeting>(`/api/v1/meetings/${encodeURIComponent(id)}`, "GET"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "MEETING_UNAVAILABLE");
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/meetings", { cache: "no-store", signal: controller.signal })
      .then((response) => response.json() as Promise<{ items?: Meeting[] }>)
      .then((data) => {
        const active = data.items?.find((item) => item.status === "active");
        if (active) void reload(active.id);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [reload]);

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const created = await api<Meeting>("/api/v1/meetings", "POST", {
        client_request_id: crypto.randomUUID(),
        title,
        participants: [
          {
            id: "owner",
            role: "host",
            capabilities: ["listen", "write", "transcribe", "speak", "create_task"]
          },
          { id: "agent", role: "agent", capabilities: ["listen", "transcribe"] },
          { id: "tester", role: "human", capabilities: ["listen", "write"] }
        ]
      });
      setMeeting(created);
      setNotice("Локальная тестовая встреча создана (synthetic adapter, не реальный звонок).");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось создать встречу.");
    } finally {
      setBusy(false);
    }
  };

  const act = async (body: Record<string, unknown>) => {
    if (!meeting) return;
    setBusy(true);
    setError("");
    try {
      const next = await api<Meeting>(
        `/api/v1/meetings/${encodeURIComponent(meeting.id)}/events`,
        "POST",
        { ...body, expected_version: meeting.version }
      );
      setMeeting(next);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Действие отклонено.";
      setError(
        message === "CAPABILITY_REVOKED"
          ? "Право отозвано: действие запрещено немедленно."
          : message === "MEETING_ENDED"
            ? "Встреча завершена: поздние реплики не принимаются."
            : message
      );
    } finally {
      setBusy(false);
    }
  };

  const speak = async () => {
    if (!utterance.trim() || !meeting) return;
    await act({
      type: "speak",
      participant_id: "owner",
      text: utterance.trim(),
      at: new Date().toISOString()
    });
    setUtterance("");
  };

  return (
    <section aria-label="Тестовый созвон с агентом" className={styles.meeting}>
      <h2>Тестовый созвон с агентом</h2>
      <p className={styles.meetingNote}>
        Локальная запись через synthetic adapter: это не реальный звонок и не участие во встрече
        людей. Разрешения меняются немедленно.
      </p>
      {!meeting && (
        <div className={styles.actions}>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="Название встречи"
          />
          <button type="button" disabled={busy || !title.trim()} onClick={() => void create()}>
            Начать запись
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {meeting && (
        <>
          <p>
            Версия {meeting.version} · статус {meeting.status}
          </p>
          <ul aria-label="Разрешения участников">
            {meeting.participants.map((participant) => (
              <li key={participant.id}>
                <strong>{participant.id}</strong> ({participant.role}):{" "}
                {participant.capabilities.length ? participant.capabilities.join(", ") : "нет прав"}
              </li>
            ))}
          </ul>
          <div className={styles.actions}>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act({ type: "grant", participant_id: "agent", capability: "speak" })
              }
            >
              Разрешить агенту говорить
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act({ type: "revoke", participant_id: "agent", capability: "speak" })
              }
            >
              Отозвать право говорить
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act({ type: "revoke", participant_id: "agent", capability: "transcribe" })
              }
            >
              Отозвать расшифровку
            </button>
          </div>
          <div className={styles.actions}>
            <input
              value={utterance}
              onChange={(e) => setUtterance(e.target.value)}
              placeholder="Реплика владельца встречи"
              aria-label="Реплика владельца встречи"
            />
            <button type="button" disabled={busy || !utterance.trim()} onClick={() => void speak()}>
              Записать реплику
            </button>
          </div>
          {meeting.transcript.length > 0 && (
            <ul aria-label="Транскрипт встречи">
              {meeting.transcript.map((turn, index) => (
                <li key={index}>
                  [{new Date(turn.at).toLocaleTimeString()}] {turn.participant_id} (
                  {turn.capability}): {turn.text}
                </li>
              ))}
            </ul>
          )}
          {meeting.tasks.length > 0 && (
            <ul aria-label="Задачи из встречи">
              {meeting.tasks.map((task, index) => (
                <li key={index}>
                  Задача от {task.from}: {task.text}
                </li>
              ))}
            </ul>
          )}
          <div className={styles.actions}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void act({ type: "end", at: new Date().toISOString() })}
            >
              Завершить и сформировать итог
            </button>
          </div>
        </>
      )}
    </section>
  );
}
