"use client";
import { OrbitSelect } from "../ui/orbit-select";
import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./personal-settings.module.css";

type Dispatch = {
  id: string;
  kind: "message" | "work_task" | "koscode_task" | "team_task";
  mode: "once" | "daily" | "weekdays" | "weekly";
  due_at: string;
  status: "scheduled" | "ready" | "dispatched" | "cancelled";
  chat_id: string | null;
  project_id: string | null;
  mission_id?: string;
  payload: {
    text: string;
    title?: string;
    automatic?: "chat" | "reminder";
    interval_minutes?: number;
    until_at?: string;
    time_zone?: string;
    web_search?: boolean;
    email_notify?: boolean;
    github_run_id?: number;
    github_head_sha?: string;
    manual_parent_id?: string;
  };
};
type Occurrence = {
  id: string;
  schedule_id: string;
  mission_id?: string;
  due_at: string;
  state: "pending" | "dispatched" | "reminded" | "failed";
  error_code: string | null;
  run_status?: string | null;
  mail_state?: "submitting" | "submitted" | "uncertain" | "unavailable" | null;
};
const OCCURRENCE_LABEL: Record<Occurrence["state"], string> = {
  pending: "Ожидает отправки",
  dispatched: "Запрос передан в чат",
  reminded: "Напоминание создано",
  failed: "Не выполнено"
};
const RUN_LABEL: Record<string, string> = {
  queued: "В очереди",
  running: "Выполняется",
  succeeded: "Завершено",
  failed: "Ошибка выполнения",
  cancelled: "Отменено"
};
const KIND_LABEL: Record<Dispatch["kind"], string> = {
  message: "Сообщение в чат",
  work_task: "Задача Koswork",
  koscode_task: "Задача Koscode",
  team_task: "Задача команды"
};
const MODE_LABEL: Record<Dispatch["mode"], string> = {
  once: "Один раз",
  daily: "Каждый день",
  weekdays: "По будням",
  weekly: "Раз в неделю"
};
const STATUS_LABEL: Record<Dispatch["status"], string> = {
  scheduled: "Запланировано",
  ready: "Готово к отправке",
  dispatched: "Передано",
  cancelled: "Отменено"
};

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1/scheduled-dispatches${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    ...options,
    headers: { "content-type": "application/json", ...options?.headers }
  });
  if (!response.ok) throw new Error(`Ошибка HTTP ${response.status}`);
  if (response.status === 204) return null as T;
  return (await response.json()) as T;
}
const toLocalInput = () => {
  const at = new Date(Date.now() + 3_600_000);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function ScheduledDispatches() {
  const [items, setItems] = useState<Dispatch[]>([]);
  const [occurrences, setOccurrences] = useState<Occurrence[]>([]);
  const [automatic, setAutomatic] = useState<"manual" | "chat" | "reminder">("manual");
  const [interval, setIntervalMinutes] = useState(60);
  const [repeatInterval, setRepeatInterval] = useState(false);
  const [until, setUntil] = useState("");
  const [webSearch, setWebSearch] = useState(false);
  const [email, setEmail] = useState(false);
  const [watchCI, setWatchCI] = useState(false);
  const [githubRun, setGithubRun] = useState("");
  const [githubSha, setGithubSha] = useState("");
  const [text, setText] = useState("");
  const [kind, setKind] = useState<Dispatch["kind"]>("message");
  const [mode, setMode] = useState<Dispatch["mode"]>("once");
  const [due, setDue] = useState(toLocalInput);
  const [target, setTarget] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const requests = useRef(new Map<string, string>());

  const reload = useCallback(async () => {
    try {
      const result = await api<{ items: Dispatch[]; occurrences?: Occurrence[] }>("");
      setItems(result.items);
      setOccurrences(result.occurrences ?? []);
    } catch {
      setNotice("Расписание недоступно.");
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setNotice("");
    try {
      await task();
      await reload();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Не удалось выполнить действие.");
    } finally {
      setBusy(false);
    }
  };
  const runNow = (id: string) =>
    run(async () => {
      const key = requests.current.get(id) ?? crypto.randomUUID();
      requests.current.set(id, key);
      await api(`/${encodeURIComponent(id)}/run-now`, {
        method: "POST",
        body: JSON.stringify({ client_request_id: key })
      });
      requests.current.delete(id);
      setNotice("Внеплановый запуск поставлен в очередь. Расписание не изменено.");
    });
  const create = () =>
    run(async () => {
      if (!text.trim() || !due) throw new Error("Укажите текст и время.");
      const automaticMode = kind === "message" && automatic !== "manual";
      if (
        automaticMode &&
        watchCI &&
        (!/^[1-9][0-9]{0,15}$/.test(githubRun) || !/^[a-f0-9]{40}$/.test(githubSha) || !until)
      )
        throw Error("Укажите run ID, полный SHA и срок наблюдения.");
      if (kind === "team_task" && until && new Date(until).getTime() <= new Date(due).getTime())
        throw Error("Укажите окончание после первого срабатывания.");
      const body = {
        ...(kind === "team_task"
          ? {
              time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              ...(until ? { until_at: new Date(until).toISOString() } : {})
            }
          : {}),
        kind,
        mode: automaticMode && (repeatInterval || watchCI) ? "once" : mode,
        ...(automaticMode
          ? {
              automatic,
              time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              ...(repeatInterval && !watchCI ? { interval_minutes: interval } : {}),
              ...(email ? { email_notify: true } : {}),
              ...(watchCI ? { github_run_id: Number(githubRun), github_head_sha: githubSha } : {}),
              ...(until ? { until_at: new Date(until).toISOString() } : {}),
              ...(automatic === "chat" && webSearch ? { web_search: true } : {})
            }
          : {}),
        due_at: new Date(due).toISOString(),
        text: text.trim(),
        ...(kind === "message"
          ? automaticMode && automatic === "reminder"
            ? {}
            : { chat_id: target }
          : { project_id: target })
      };
      const key = JSON.stringify(body);
      const client_request_id = requests.current.get(key) ?? crypto.randomUUID();
      requests.current.set(key, client_request_id);
      await api("", { method: "POST", body: JSON.stringify({ ...body, client_request_id }) });
      requests.current.delete(key);
      setText("");
      setNotice("Добавлено в расписание.");
    });

  return (
    <section id="scheduled-dispatches" aria-label="Планировка задач и отправки">
      <h2>Планировка</h2>
      <p className={styles.muted}>
        Расстановка задач для Koswork, Koscode и команды по дням, а также отправка сообщения в
        заданное время. Для команды по расписанию сохраняется черновик миссии Stars. Состав и запуск
        подтверждаются отдельно. Автоматический запрос в чат может расходовать токены; обычное
        напоминание не вызывает модель. Другие типы используют ручную отправку.
      </p>
      <div className={styles.scheduleForm}>
        <label>
          Тип
          <OrbitSelect value={kind} onChange={(e) => setKind(e.target.value as Dispatch["kind"])}>
            {(Object.keys(KIND_LABEL) as Dispatch["kind"][]).map((key) => (
              <option key={key} value={key}>
                {KIND_LABEL[key]}
              </option>
            ))}
          </OrbitSelect>
        </label>
        {kind === "message" && (
          <label>
            Исполнение
            <OrbitSelect
              value={automatic}
              onChange={(e) => setAutomatic(e.target.value as typeof automatic)}
            >
              <option value="manual">Подготовить к ручной отправке</option>
              <option value="chat">Автоматический запрос к ИИ</option>
              <option value="reminder">Напоминание без ИИ</option>
            </OrbitSelect>
          </label>
        )}
        {kind === "message" && automatic !== "manual" && (
          <>
            <label>
              <input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} />
              Уведомить также по подтверждённой почте
            </label>
            <label>
              <input
                type="checkbox"
                checked={watchCI}
                onChange={(e) => setWatchCI(e.target.checked)}
              />
              Только после успешного GitHub Actions
            </label>
            {watchCI && (
              <>
                <label>
                  GitHub run ID
                  <input
                    value={githubRun}
                    onChange={(e) => setGithubRun(e.target.value)}
                    inputMode="numeric"
                  />
                </label>
                <label>
                  Ожидаемый полный SHA
                  <input
                    value={githubSha}
                    onChange={(e) => setGithubSha(e.target.value)}
                    maxLength={40}
                  />
                </label>
                <small>
                  Проверяется подключённый репозиторий. При неуспехе или другом SHA продолжение не
                  запускается.
                </small>
              </>
            )}
            <label>
              <input
                type="checkbox"
                disabled={watchCI}
                checked={!watchCI && repeatInterval}
                onChange={(e) => setRepeatInterval(e.target.checked)}
              />
              Повтор через интервал
            </label>
            {repeatInterval && !watchCI && (
              <label>
                Интервал, минут
                <input
                  type="number"
                  min={1}
                  max={43200}
                  value={interval}
                  onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                />
              </label>
            )}
            <label>
              Завершить расписание (необязательно)
              <input
                type="datetime-local"
                value={until}
                onChange={(e) => setUntil(e.target.value)}
              />
            </label>
            {automatic === "chat" && (
              <label>
                <input
                  type="checkbox"
                  checked={webSearch}
                  onChange={(e) => setWebSearch(e.target.checked)}
                />
                Искать в интернете
              </label>
            )}
          </>
        )}
        {kind === "team_task" && (
          <label>
            Завершить расписание (необязательно)
            <input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
          </label>
        )}
        <label>
          Повтор
          <OrbitSelect
            disabled={kind === "message" && automatic !== "manual" && (repeatInterval || watchCI)}
            value={mode}
            onChange={(e) => setMode(e.target.value as Dispatch["mode"])}
          >
            {(Object.keys(MODE_LABEL) as Dispatch["mode"][]).map((key) => (
              <option key={key} value={key}>
                {MODE_LABEL[key]}
              </option>
            ))}
          </OrbitSelect>
        </label>
        <label>
          Когда
          <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        {!(kind === "message" && automatic === "reminder") && (
          <label>
            {kind === "message" ? "ID чата" : "ID проекта"}
            <input
              value={target}
              placeholder={kind === "message" ? "uuid чата" : "uuid проекта"}
              onChange={(e) => setTarget(e.target.value)}
            />
          </label>
        )}
        <label className={styles.wide}>
          Текст сообщения или задачи
          <textarea
            value={text}
            maxLength={2000}
            onChange={(e) => setText(e.target.value)}
            aria-label="Текст сообщения или задачи"
          />
        </label>
      </div>
      <div className={styles.scheduleActions}>
        <button type="button" disabled={busy} onClick={() => void create()}>
          Запланировать
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => api("/tick", { method: "POST", body: "{}" }))}
        >
          Проверить время
        </button>
        <button type="button" disabled={busy} onClick={() => void reload()}>
          Обновить статусы
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {items.length === 0 ? (
        <p className={styles.muted}>Записей пока нет.</p>
      ) : (
        <ul className={styles.scheduleList}>
          {items.map((item) => (
            <li key={item.id}>
              <strong>{item.payload.title ?? item.payload.text.slice(0, 60)}</strong>
              <small>
                {item.payload.automatic === "reminder"
                  ? "Напоминание"
                  : item.payload.automatic === "chat"
                    ? "Автозапрос к ИИ"
                    : KIND_LABEL[item.kind]}{" "}
                ·{" "}
                {item.payload.interval_minutes
                  ? `Каждые ${item.payload.interval_minutes} мин`
                  : MODE_LABEL[item.mode]}{" "}
                ·{" "}
                {new Date(item.due_at).toLocaleString("ru-RU", {
                  dateStyle: "medium",
                  timeStyle: "short"
                })}{" "}
                · {STATUS_LABEL[item.status]}
                {item.payload.manual_parent_id ? " · Внеплановый запуск" : ""}
              </small>
              {item.payload.github_run_id && (
                <small>
                  CI run {item.payload.github_run_id} · SHA{" "}
                  {item.payload.github_head_sha?.slice(0, 12)}
                </small>
              )}
              <div>
                {item.mission_id && (
                  <a href={"/stars?mission=" + encodeURIComponent(item.mission_id)}>
                    Открыть миссию Stars
                  </a>
                )}
                {item.status === "scheduled" &&
                  item.payload.automatic &&
                  !item.payload.manual_parent_id &&
                  !item.payload.github_run_id && (
                    <button type="button" disabled={busy} onClick={() => void runNow(item.id)}>
                      Запустить сейчас
                    </button>
                  )}
                {item.status === "ready" && !item.payload.automatic && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(() => api(`/${item.id}/dispatch`, { method: "POST", body: "{}" }))
                    }
                  >
                    Отправить / поставить задачу
                  </button>
                )}
                {(item.status === "scheduled" || item.status === "ready") && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(() => api(`/${item.id}`, { method: "DELETE" }))}
                  >
                    Отменить
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {occurrences.length > 0 && (
        <>
          <h3>История срабатываний</h3>
          <ul className={styles.scheduleList}>
            {occurrences.map((entry) => (
              <li key={entry.id}>
                <strong>
                  {items.find((item) => item.id === entry.schedule_id)?.payload.text.slice(0, 60) ??
                    "Задача"}
                </strong>
                <small>
                  {new Date(entry.due_at).toLocaleString("ru-RU", {
                    dateStyle: "medium",
                    timeStyle: "short"
                  })}{" "}
                  ·{" "}
                  {entry.mission_id
                    ? "Миссия Stars подготовлена"
                    : entry.state === "dispatched" &&
                        items.some(
                          (item) => item.id === entry.schedule_id && item.kind === "team_task"
                        )
                      ? "Миссия Stars недоступна"
                      : OCCURRENCE_LABEL[entry.state]}
                  {entry.run_status
                    ? " · " + (RUN_LABEL[entry.run_status] ?? entry.run_status)
                    : ""}
                </small>
                {entry.mission_id &&
                  !items.some((item) => item.mission_id === entry.mission_id) && (
                    <a href={"/stars?mission=" + encodeURIComponent(entry.mission_id)}>
                      Открыть миссию Stars
                    </a>
                  )}
                {entry.error_code && (
                  <small>
                    {entry.error_code === "SCHEDULE_EXPIRED"
                      ? "Срок расписания истёк. Миссия не создавалась."
                      : entry.error_code}
                  </small>
                )}
                {entry.mail_state && (
                  <small>
                    Почта:{" "}
                    {entry.mail_state === "submitted"
                      ? "передано почтовому серверу"
                      : entry.mail_state === "unavailable"
                        ? "недоступно"
                        : "результат отправки не подтверждён"}
                  </small>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
