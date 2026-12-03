"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./voice-assistant.module.css";
import { MeetingRecording } from "./meeting-recording";

const meetingPurposes = {
  transcription: { label: "Расшифровка", capabilities: ["listen", "transcribe"] },
  minutes: { label: "Протокол встречи", capabilities: ["listen", "transcribe", "write"] },
  follow_up: {
    label: "Протокол и поручения",
    capabilities: ["listen", "transcribe", "write", "create_task"]
  }
};
type Purpose = keyof typeof meetingPurposes;

type MeetingParticipant = {
  id: string;
  role: "host" | "agent" | "human";
  capabilities: string[];
};
type Meeting = {
  id: string;
  title: string;
  purpose?: Purpose;
  status: "active" | "ended";
  version: number;
  participants: MeetingParticipant[];
  transcript: Array<{
    participant_id: string;
    capability: string;
    text: string;
    at: string;
    recording?: { job_id: string; sha256: string };
  }>;
  tasks: Array<{ from: string; text: string; at: string }>;
  minutes: Array<{ at: string; kind: string; text: string }>;
};

const api = async <T,>(url: string, method: string, body?: unknown): Promise<T> => {
  const response = await fetch(url, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: body === undefined ? {} : { "content-type": "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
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

const agentCapabilities = [
  ["listen", "Получать реплики"],
  ["transcribe", "Расшифровывать"],
  ["write", "Делать заметки"],
  ["create_task", "Формировать задачи"],
  ["speak", "Участвовать голосом"]
] as const;

export function MeetingPanel({
  onPrepareTask,
  onPrepareStars
}: {
  onPrepareTask?: ((task: string) => void) | undefined;
  onPrepareStars?: ((meetingId: string, taskIndex: number) => boolean) | undefined;
}) {
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [title, setTitle] = useState("Локальная тестовая встреча");
  const [purpose, setPurpose] = useState<Purpose>("transcription");
  const [capabilities, setCapabilities] = useState(meetingPurposes.transcription.capabilities);
  const [notice, setNotice] = useState("");
  const [utterance, setUtterance] = useState("");
  const [source, setSource] = useState("");
  const [outcome, setOutcome] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [history, setHistory] = useState<Array<Pick<Meeting, "id" | "title">>>([]);
  const creation = useRef<{ id: string; key: string } | null>(null);

  const reload = useCallback(async (id: string) => {
    try {
      setMeeting(await api<Meeting>(`/api/v1/meetings/${encodeURIComponent(id)}`, "GET"));
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "MEETING_UNAVAILABLE");
      return false;
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/meetings", {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
    })
      .then(async (response) => {
        if (!response.ok) throw Error(`HTTP ${response.status}`);
        const { items } = (await response.json()) as { items: Meeting[] };
        if (controller.signal.aborted) return;
        setHistory(items.map(({ id, title }) => ({ id, title })));
        const latest = items.find((item) => item.status === "active") ?? items[0];
        if (latest) await reload(latest.id);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Не удалось загрузить сохранённые встречи.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [reload]);

  const create = async () => {
    setBusy(true);
    setError("");
    const key = JSON.stringify([title, purpose, capabilities]);
    if (creation.current?.key !== key) creation.current = { id: crypto.randomUUID(), key };
    try {
      const created = await api<Meeting>("/api/v1/meetings", "POST", {
        client_request_id: creation.current.id,
        title,
        purpose,
        participants: [
          {
            id: "owner",
            role: "host",
            capabilities: ["listen", "write", "transcribe", "speak", "create_task"]
          },
          { id: "agent", role: "agent", capabilities },
          { id: "tester", role: "human", capabilities: ["listen", "write"] }
        ]
      });
      setMeeting(created);
      setHistory((items) => [{ id: created.id, title: created.title }, ...items]);
      creation.current = null;
      setNotice("Тестовая встреча началась.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось создать встречу.");
    } finally {
      setBusy(false);
    }
  };

  const act = async (body: Record<string, unknown>, operation = "events") => {
    if (!meeting) return;
    setBusy(true);
    setError("");
    try {
      const next = await api<Meeting>(
        `/api/v1/meetings/${encodeURIComponent(meeting.id)}/${operation}`,
        "POST",
        { ...body, expected_version: meeting.version }
      );
      setMeeting(next);
      return true;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Действие отклонено.";
      if (
        cause instanceof TypeError ||
        (cause instanceof DOMException && cause.name === "TimeoutError")
      ) {
        const recovered = await reload(meeting.id);
        setError(
          recovered
            ? "Ответ на действие потерян. Состояние обновлено, проверьте итог встречи."
            : "Исход действия неизвестен. Обновите встречу перед повтором."
        );
        return false;
      }
      if (["STALE_MEETING_VERSION", "CAPABILITY_REVOKED", "MEETING_ENDED"].includes(message))
        await reload(meeting.id);
      setError(
        message === "CAPABILITY_REVOKED"
          ? "Право отозвано: действие запрещено немедленно."
          : message === "MEETING_ENDED"
            ? "Встреча завершена: поздние реплики не принимаются."
            : message === "STALE_MEETING_VERSION"
              ? "Права или реплики изменились. Проверьте обновлённую встречу."
              : message === "TRANSCRIPTION_NOT_AVAILABLE"
                ? "Выберите готовую расшифровку длиной до 8000 знаков."
                : message
      );
      return false;
    } finally {
      setBusy(false);
    }
  };

  const speak = async () => {
    if (!utterance.trim() || !meeting) return;
    if (
      await act({
        type: "write",
        participant_id: "owner",
        text: utterance.trim(),
        at: new Date().toISOString()
      })
    )
      setUtterance("");
  };

  const selectedTurn = source ? meeting?.transcript[Number(source)] : null;
  const fragmentId = (index: number) => `${meeting?.id}-fragment-${index + 1}`;
  function sourceLink(at: string) {
    const matches =
      meeting?.transcript.flatMap((turn, index) => (turn.at === at ? [index] : [])) ?? [];
    return matches.length === 1 ? (
      <a href={`#${fragmentId(matches[0]!)}`}>Фрагмент {matches[0]! + 1}</a>
    ) : null;
  }

  async function saveOutcome(type: "decision" | "question" | "task") {
    if (!selectedTurn || !outcome.trim()) return;
    if (
      await act({
        type,
        ...(type === "task" ? { participant_id: "owner" } : {}),
        text: outcome.trim(),
        at: selectedTurn.at
      })
    )
      setOutcome("");
  }

  async function openMeeting(id: string) {
    setBusy(true);
    setError("");
    setNotice("");
    if (await reload(id)) {
      setSource("");
      setOutcome("");
      setUtterance("");
    }
    setBusy(false);
  }

  return (
    <section aria-label="Тестовый созвон с агентом" className={styles.meeting}>
      <h2>Тестовый созвон с агентом</h2>
      <p className={styles.meetingNote}>
        Синтетический созвон с ручным вводом реплик. Внешний сервис и захват аудио недоступны.
      </p>
      {history.length > 0 && (
        <label>
          Сохранённые встречи
          <select
            value={meeting?.id ?? ""}
            disabled={busy}
            onChange={(event) => void openMeeting(event.target.value)}
          >
            <option value="" disabled>
              Выберите встречу
            </option>
            {history.map(({ id, title }) => (
              <option key={id} value={id}>
                {title}
              </option>
            ))}
          </select>
        </label>
      )}
      {!meeting && (
        <div className={styles.actions}>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="Название встречи"
            placeholder="Название или цель встречи"
            maxLength={200}
          />
          <label>
            Назначение агента
            <select
              value={purpose}
              disabled={busy}
              onChange={(event) => {
                const next = event.target.value as Purpose;
                setPurpose(next);
                setCapabilities(meetingPurposes[next].capabilities);
              }}
            >
              {Object.entries(meetingPurposes).map(([id, { label }]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <fieldset disabled={busy}>
            <legend>Разрешения агента перед началом</legend>
            {agentCapabilities.map(([capability, label]) => (
              <label key={capability}>
                <input
                  type="checkbox"
                  checked={capabilities.includes(capability)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setCapabilities((current) =>
                      checked
                        ? [...current, capability]
                        : current.filter((value) => value !== capability)
                    );
                  }}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <button type="button" disabled={busy || !title.trim()} onClick={() => void create()}>
            Начать тестовую встречу
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {meeting?.status === "ended" && (
        <button
          type="button"
          onClick={() => {
            setMeeting(null);
            setSource("");
            setOutcome("");
            setNotice("");
          }}
        >
          Новая тестовая встреча
        </button>
      )}
      {meeting && (
        <>
          <button type="button" disabled={busy} onClick={() => void openMeeting(meeting.id)}>
            Обновить встречу
          </button>
          <p>
            Версия {meeting.version} · статус {meeting.status}
          </p>
          {meeting.purpose && <p>Назначение агента · {meetingPurposes[meeting.purpose].label}</p>}
          <ul aria-label="Разрешения участников">
            {meeting.participants.map((participant) => (
              <li key={participant.id}>
                <strong>{participant.id}</strong> ({participant.role}):{" "}
                {participant.capabilities.length ? participant.capabilities.join(", ") : "нет прав"}
              </li>
            ))}
          </ul>
          {meeting.status === "active" && (
            <fieldset disabled={busy}>
              <legend>Разрешения агента</legend>
              {agentCapabilities.map(([capability, label]) => (
                <label key={capability}>
                  <input
                    type="checkbox"
                    checked={Boolean(
                      meeting.participants
                        .find(({ id }) => id === "agent")
                        ?.capabilities.includes(capability)
                    )}
                    onChange={(event) =>
                      void act({
                        type: event.target.checked ? "grant" : "revoke",
                        participant_id: "agent",
                        capability
                      })
                    }
                  />
                  {label}
                </label>
              ))}
            </fieldset>
          )}
          <div className={styles.actions}>
            <input
              value={utterance}
              onChange={(e) => setUtterance(e.target.value)}
              placeholder="Реплика владельца встречи"
              aria-label="Реплика владельца встречи"
            />
            <button
              type="button"
              disabled={busy || meeting.status !== "active" || !utterance.trim()}
              onClick={() => void speak()}
            >
              Записать реплику
            </button>
          </div>
          {meeting.status === "active" &&
            meeting.participants.some(
              ({ id, capabilities }) => id === "agent" && capabilities.includes("transcribe")
            ) && (
              <MeetingRecording
                busy={busy}
                onImport={(jobId) => act({ job_id: jobId, confirmed: true }, "transcriptions")}
              />
            )}
          {meeting.transcript.length > 0 && (
            <ul aria-label="Транскрипт встречи">
              {meeting.transcript.map((turn, index) => (
                <li key={index} id={fragmentId(index)}>
                  {turn.recording ? (
                    <>
                      <span>
                        Расшифровка записи · говорящий не установлен · обработка{" "}
                        {new Date(turn.at).toLocaleString("ru-RU")}
                      </span>
                      <blockquote>{turn.text}</blockquote>
                      <small>
                        Запись {turn.recording.job_id} · SHA-256{" "}
                        <code>{turn.recording.sha256}</code>
                      </small>
                    </>
                  ) : (
                    <>
                      [{new Date(turn.at).toLocaleTimeString()}] {turn.participant_id} (
                      {turn.capability}): {turn.text}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {meeting.status === "active" && meeting.transcript.length > 0 && (
            <div className={styles.actions}>
              <label>
                Фрагмент для итога
                <select value={source} onChange={(event) => setSource(event.target.value)}>
                  <option value="">Выберите фрагмент</option>
                  {meeting.transcript.map((turn, index) => (
                    <option key={index} value={index}>
                      {index + 1} · {turn.text.slice(0, 100)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Текст итога
                <input
                  value={outcome}
                  maxLength={2000}
                  onChange={(event) => setOutcome(event.target.value)}
                />
              </label>
              <button
                type="button"
                disabled={busy || !selectedTurn || !outcome.trim()}
                onClick={() => void saveOutcome("decision")}
              >
                Сохранить решение
              </button>
              <button
                type="button"
                disabled={busy || !selectedTurn || !outcome.trim()}
                onClick={() => void saveOutcome("question")}
              >
                Сохранить вопрос
              </button>
              <button
                type="button"
                disabled={busy || !selectedTurn || !outcome.trim()}
                onClick={() => void saveOutcome("task")}
              >
                Сохранить задачу встречи
              </button>
            </div>
          )}
          {(
            [
              ["decision", "Решения встречи"],
              ["question", "Вопросы встречи"]
            ] as const
          ).map(([kind, label]) => {
            const entries = meeting.minutes.filter((entry) => entry.kind === kind);
            return (
              entries.length > 0 && (
                <ul aria-label={label} key={kind}>
                  {entries.map((entry, index) => (
                    <li key={index}>
                      {entry.text} {sourceLink(entry.at)}
                    </li>
                  ))}
                </ul>
              )
            );
          })}
          {meeting.tasks.length > 0 && (
            <ul aria-label="Задачи из встречи">
              {meeting.tasks.map((task, index) => (
                <li key={index}>
                  Задача от {task.from}: {task.text} {sourceLink(task.at)}
                  {onPrepareTask && meeting.status === "ended" && (
                    <button type="button" onClick={() => onPrepareTask(task.text)}>
                      Подготовить поручение Koswork
                    </button>
                  )}
                  {onPrepareStars && meeting.status === "ended" && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!onPrepareStars(meeting.id, index))
                          setError("Не удалось открыть поручение Stars.");
                      }}
                    >
                      Подготовить поручение Stars
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className={styles.actions}>
            <button
              type="button"
              disabled={busy || meeting.status === "ended"}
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
