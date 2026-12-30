"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./integration-tools.module.css";
import { OrbitSelect } from "./ui/orbit-select";

type Summary = {
  id: string;
  status: string;
  version: string;
  detached: boolean;
  zone: string;
  start: number;
  end: number;
  expires_at: number;
  task: null | { due: number; state: string };
};
type Draft = Summary & {
  can_invite: boolean;
  policy_allows_invite: boolean;
  message: string;
  wall: string;
  guestZone: string;
  minutes: number;
  title: string;
  reply: string;
  guests: string[];
  file: string;
  from: string;
  sha256: string;
};
const states: Record<string, string> = {
  preview: "На проверке",
  checking: "Отправка требует сверки",
  uncertain: "Результат неизвестен",
  verified: "Встреча проверена в календаре",
  conflict: "Время уже занято",
  cancelled: "Отменено"
};
const errors: Record<string, string> = {
  SERVICE_MAIL_INCOMPLETE:
    "Нужен полный текст письма в формате text/plain. Вложения и HTML не читаются.",
  SERVICE_INVALID_GUESTS:
    "Укажите от одного до десяти разных адресов электронной почты через запятую.",
  SERVICE_INVALID_INVITE:
    "Проверьте тему и текст. Введите простой текст без HTML и переносов строк.",
  SERVICE_INVALID_TIME:
    "Выберите будущее время в пределах года. Пропущенный или повторяющийся час при переводе часов не подходит.",
  SERVICE_INVALID_ZONE: "Выберите часовой пояс из списка или укажите его в формате Europe/Moscow.",
  SERVICE_CALENDAR_BUSY: "Время занято. Измените начало поиска и подготовьте новую версию.",
  SERVICE_CALENDAR_INCOMPLETE: "Не удалось проверить все события. Выберите другой период.",
  SERVICE_PREVIEW_STALE:
    "Письмо или версия изменились, либо время подтверждения истекло. Подготовьте документ заново.",
  SERVICE_MEETING_EXISTS: "По этому письму уже есть встреча. Обновите список и откройте её.",
  SERVICE_RECONNECT_REQUIRED:
    "Проверьте подключение Gmail и Google Calendar в разделе «Интеграции».",
  SERVICE_CONNECTION_CHANGED: "Аккаунт изменился. Предыдущий доступ больше не действует.",
  SERVICE_WRITE_SCOPE_REQUIRED: "Для отправки подключите Google Calendar с правом изменений.",
  SERVICE_INVITE_FORBIDDEN:
    "Правила проекта не разрешают отправку приглашений. Памятку можно скачать.",
  SERVICE_READ_NOT_APPROVED: "Чтение не выполнено. Проверьте доступ проекта и подключения.",
  SERVICE_READ_WAITING:
    "Подтвердите запросы на чтение в центре управления. Затем повторите действие с теми же данными.",
  SERVICE_UNVERIFIED:
    "Календарь не подтвердил данные встречи. Не отправляйте приглашение повторно.",
  SERVICE_PROVIDER_REFUSED: "Календарь отклонил запрос. Проверьте права на создание встреч.",
  SERVICE_OTHER_DEVICE: "Откройте памятку в браузере, в котором создали напоминание.",
  SERVICE_STOPPED: "Операции проекта остановлены.",
  SERVICE_SCHEDULE_FAILED: "Напоминание не создано. Проверьте время встречи и расписание."
};
const when = (time: number, zone: string) =>
  new Date(time).toLocaleString("ru-RU", {
    timeZone: zone,
    dateStyle: "medium",
    timeStyle: "short"
  });
const empty = {
  message: "",
  title: "",
  guests: "",
  reply: "Предлагаю обсудить вопросы из переписки и согласовать следующие шаги.",
  wall: "",
  zone: "Europe/Moscow",
  guestZone: "Europe/Moscow",
  minutes: 30
};
const editable = (s: string) => s === "preview" || s === "conflict";
function device() {
  const key = "kosmora:work-device-v1";
  let value = localStorage.getItem(key);
  if (!value) {
    value = crypto.randomUUID();
    localStorage.setItem(key, value);
  }
  return value;
}
async function verifiedFile(draft: Draft) {
  const bytes = new TextEncoder().encode(draft.file);
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (x) =>
    x.toString(16).padStart(2, "0")
  ).join("");
  if (sha !== draft.sha256) throw Error("Файл не прошёл проверку SHA-256.");
  return new Blob([bytes], { type: "text/plain;charset=utf-8" });
}
export function MailMeeting({ project }: { project: string }) {
  const base = "/api/v1/projects/" + encodeURIComponent(project) + "/integrations/meetings";
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [search, setSearch] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [history, setHistory] = useState<Summary[]>([]);
  const [form, setForm] = useState(empty);
  const [dirty, setDirty] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [clock, setClock] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const active = useRef<AbortController | null>(null);
  const listId = "zones-" + project;
  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    setForm((old) => ({ ...old, zone, guestZone: zone }));
    return () => active.current?.abort();
  }, []);
  useEffect(() => {
    if (!open) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [open]);
  async function run(
    work: (call: <T>(path: string, body?: unknown) => Promise<T>) => Promise<void>
  ) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setNote("");
    try {
      await work(async <T,>(path: string, body?: unknown) => {
        const res = await fetch(base + path, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]),
          ...(body === undefined
            ? {}
            : {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body)
              })
        });
        if (!res.ok) {
          const reason = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
          throw Error(
            errors[reason.error?.code ?? ""] ??
              (res.status === 404
                ? "Сценарий недоступен. Проверьте интеграции проекта."
                : "Обновите список и проверьте состояние операции.")
          );
        }
        const value = (await res.json()) as T;
        controller.signal.throwIfAborted();
        return value;
      });
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error && /^[А-ЯЁ]/u.test(cause.message)
            ? cause.message
            : "Нет подтверждения операции. Обновите список. Автоматического повтора нет."
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  function refresh() {
    void run(async (call) => {
      setAccepted(false);
      try {
        const { items } = await call<{ items: Summary[] }>("");
        setHistory(items);
        if (draft) {
          const latest = items.find((item) => item.id === draft.id);
          if (!latest) reset();
          else {
            const current = await call<Draft>("/" + draft.id);
            if (!dirty || !editable(current.status)) await show(current);
          }
        }
      } catch (cause) {
        if (active.current?.signal.aborted === false && draft) reset();
        throw cause;
      }
    });
  }
  function reset() {
    setForm({ ...empty, zone: form.zone, guestZone: form.guestZone });
    setDraft(null);
    setDirty(false);
    setBlocked(false);
    setAccepted(false);
    setIds([]);
    setError("");
    setNote("");
  }
  function update(patch: Partial<typeof form>) {
    setForm((old) => ({ ...old, ...patch }));
    setDirty(true);
    setAccepted(false);
    setError("");
    setNote("");
  }
  async function show(item: Draft, replacing = false) {
    const request = active.current;
    await verifiedFile(item);
    if (!request || request.signal.aborted) return;
    setDraft(item);
    setHistory((old) => [
      {
        id: item.id,
        status: item.status,
        version: item.version,
        detached: item.detached,
        zone: item.zone,
        start: item.start,
        end: item.end,
        expires_at: item.expires_at,
        task: item.task
      },
      ...old.filter((s) => s.id !== item.id && (!replacing || s.version !== draft?.version))
    ]);
    setForm({
      wall: item.wall,
      message: item.message,
      zone: item.zone,
      guestZone: item.guestZone,
      title: item.title,
      reply: item.reply,
      guests: item.guests.join(", "),
      minutes: item.minutes
    });
    setDirty(false);
    setAccepted(false);
    setBlocked(false);
    setClock(Date.now());
  }
  function discard(item: Summary) {
    void run(async (call) => {
      await call("/" + item.id + "/cancel", { version: item.version });
      setHistory((old) => old.filter((entry) => entry.id !== item.id));
      if (item.id === draft?.id) reset();
      setNote("Отменено. Приглашение не отправлялось.");
    });
  }
  function perform(action: "confirm" | "reconcile" | "schedule" | "opened") {
    if (!draft) return;
    void run(async (call) => {
      const ref = { version: draft.version };
      const path = "/" + draft.id + "/" + action;
      setAccepted(false);
      await verifiedFile(draft);
      if (action === "confirm") setBlocked(true);
      await show(
        await call<Draft>(
          path,
          action === "reconcile"
            ? ref
            : {
                ...ref,
                sha256: draft.sha256,
                ...(action === "confirm" ? { confirm: true } : { device: device() })
              }
        )
      );
    });
  }
  function download() {
    if (!draft) return;
    void run(async () => {
      const blob = await verifiedFile(draft);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "Koswork-" + draft.id + ".txt";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    });
  }
  const canEdit = !draft || editable(draft.status);
  const task = draft?.task;
  const due =
    task && (task.state === "waiting_device" || (task.state === "scheduled" && task.due <= clock));
  return (
    <div className={styles.root}>
      <details
        onToggle={(event) => {
          const visible = event.currentTarget.open;
          setOpen(visible);
          if (visible) refresh();
          else {
            active.current?.abort();
            active.current = null;
            setBusy(false);
            reset();
            setSearch("");
            setHistory([]);
          }
        }}
      >
        <summary>Koswork · Из письма во встречу</summary>
        {open && (
          <>
            <p>
              Подключите Gmail и Google Calendar в{" "}
              <a href="/?surface=apps&integration_view=services">интеграциях</a>. Памятка останется
              у вас. Гости получат только приглашение Google Calendar. Ищем окно в основном
              календаре на ближайшие 8 часов от выбранного времени, в пределах дня.
            </p>
            <div className={styles.actions}>
              <button disabled={busy} onClick={refresh}>
                Обновить встречи
              </button>
              {draft && (
                <button disabled={busy} onClick={reset}>
                  Другое письмо
                </button>
              )}
            </div>
            {history.length > 0 && (
              <div className={styles.actions}>
                {history.map((item) =>
                  item.detached ? (
                    <div key={item.id}>
                      <p>{when(item.start, item.zone)} · Доступ к прежнему подключению закрыт.</p>
                      {editable(item.status) && (
                        <button disabled={busy} onClick={() => discard(item)}>
                          Отменить прежний черновик
                        </button>
                      )}
                    </div>
                  ) : (
                    <button
                      disabled={busy}
                      key={item.id}
                      onClick={() =>
                        void run(async (call) => show(await call<Draft>("/" + item.id)))
                      }
                    >
                      {when(item.start, item.zone)} · {states[item.status]}
                      {item.task?.state === "waiting_device" ? " · Ждёт ПК" : ""}
                    </button>
                  )
                )}
              </div>
            )}
            {canEdit && (
              <fieldset disabled={busy} className={styles.mailFields}>
                {!draft && (
                  <>
                    <label>
                      Поиск в Gmail
                      <input
                        type="search"
                        value={search}
                        placeholder="Тема или отправитель"
                        onChange={(e) => {
                          setSearch(e.target.value);
                          setIds([]);
                        }}
                      />
                    </label>
                    <div className={styles.actions}>
                      <button
                        disabled={!search.trim()}
                        onClick={() =>
                          void run(async (call) => {
                            const found = await call<string[]>("/search", { query: search.trim() });
                            setIds(found);
                            if (!found.length) setNote("Писем не найдено.");
                          })
                        }
                      >
                        Найти письма
                      </button>
                      {ids.map((id) => (
                        <button key={id} onClick={() => update({ message: id })}>
                          {id}
                        </button>
                      ))}
                    </div>
                    <label>
                      ID письма Gmail
                      <input
                        value={form.message}
                        onChange={(e) => update({ message: e.target.value.trim() })}
                      />
                    </label>
                  </>
                )}
                <div className={styles.mailGrid}>
                  <label>
                    Искать свободное время с
                    <input
                      type="datetime-local"
                      value={form.wall}
                      onChange={(e) => update({ wall: e.target.value })}
                    />
                  </label>
                  <label>
                    Длительность
                    <OrbitSelect
                      value={String(form.minutes)}
                      onChange={(e) => update({ minutes: Number(e.target.value) })}
                    >
                      {[15, 30, 45, 60, 90].map((t) => (
                        <option key={t} value={String(t)}>
                          {t} мин
                        </option>
                      ))}
                    </OrbitSelect>
                  </label>
                  <label>
                    Ваш часовой пояс
                    <input
                      list={listId}
                      value={form.zone}
                      onChange={(e) => update({ zone: e.target.value })}
                    />
                  </label>
                  <label>
                    Часовой пояс гостей
                    <input
                      list={listId}
                      value={form.guestZone}
                      onChange={(e) => update({ guestZone: e.target.value })}
                    />
                  </label>
                  <datalist id={listId}>
                    {[
                      "UTC",
                      "Europe/Moscow",
                      "Europe/Berlin",
                      "Asia/Yekaterinburg",
                      "Asia/Dubai",
                      "Asia/Almaty",
                      "Asia/Tokyo",
                      "America/New_York",
                      "America/Los_Angeles"
                    ].map((zone) => (
                      <option key={zone} value={zone} />
                    ))}
                  </datalist>
                </div>
                <label>
                  Адреса гостей через запятую
                  <input
                    value={form.guests}
                    placeholder="По умолчанию — отправитель письма"
                    onChange={(e) => update({ guests: e.target.value })}
                  />
                </label>
                <label>
                  Тема встречи
                  <input
                    maxLength={160}
                    value={form.title}
                    placeholder="По умолчанию — тема письма"
                    onChange={(e) => update({ title: e.target.value })}
                  />
                </label>
                <label>
                  Текст приглашения
                  <input
                    maxLength={800}
                    value={form.reply}
                    onChange={(e) => update({ reply: e.target.value })}
                  />
                </label>
                <div className={styles.actions}>
                  <button
                    disabled={!form.message || !form.wall || !form.reply.trim()}
                    onClick={() =>
                      void run(async (call) => {
                        setAccepted(false);
                        await show(
                          await call<Draft>("/preview", {
                            ...form,
                            ...(draft ? { previous: draft.version } : {})
                          }),
                          true
                        );
                      })
                    }
                  >
                    {draft ? "Пересчитать встречу" : "Подготовить памятку и время"}
                  </button>
                </div>
              </fieldset>
            )}
            {draft && (
              <div className={styles.mailFields}>
                <strong>{states[draft.status]}</strong>
                {dirty ? (
                  <p>Параметры изменились. Пересчитайте встречу перед подтверждением.</p>
                ) : (
                  <>
                    <p>
                      Письмо от {draft.from} · {draft.message}
                    </p>
                    <p>
                      {when(draft.start, draft.zone)} — {when(draft.end, draft.zone)} · {draft.zone}
                      <br />
                      {when(draft.start, draft.guestZone)} — {when(draft.end, draft.guestZone)} ·{" "}
                      {draft.guestZone}
                    </p>
                    <strong>Гостям · {draft.guests.join(", ")}</strong>
                    <p>
                      {draft.title}
                      <br />
                      {draft.reply}
                    </p>
                    <details>
                      <summary>Личная памятка · TXT</summary>
                      <pre>{draft.file}</pre>
                      <small>SHA-256 · {draft.sha256}</small>
                    </details>
                    <div className={styles.actions}>
                      <button disabled={busy} onClick={download}>
                        Скачать памятку
                      </button>
                    </div>
                    {draft.status === "preview" &&
                      (!draft.policy_allows_invite ? (
                        <p>{errors.SERVICE_INVITE_FORBIDDEN}</p>
                      ) : !draft.can_invite ? (
                        <p>
                          Памятку можно скачать. Для отправки подключите Google Calendar с правом
                          изменений и подготовьте новую версию.
                        </p>
                      ) : blocked ? (
                        <p>Откройте актуальную встречу из списка перед продолжением.</p>
                      ) : clock >= draft.expires_at ? (
                        <p>Срок подтверждения истёк. Пересчитайте встречу.</p>
                      ) : (
                        <>
                          <label className={styles.permission}>
                            <input
                              type="checkbox"
                              checked={accepted}
                              disabled={busy}
                              onChange={(e) => setAccepted(e.target.checked)}
                            />
                            Проверил адреса, текст и время. Разрешаю отправить приглашение без
                            памятки.
                          </label>
                          <div className={styles.actions}>
                            <button disabled={busy || !accepted} onClick={() => perform("confirm")}>
                              Создать встречу и пригласить гостей
                            </button>
                          </div>
                        </>
                      ))}
                    {["uncertain", "checking", "verified"].includes(draft.status) && (
                      <div className={styles.actions}>
                        <button disabled={busy} onClick={() => perform("reconcile")}>
                          Сверить с календарём
                        </button>
                      </div>
                    )}
                    {draft.status === "verified" && !task && draft.start > clock + 900000 && (
                      <div className={styles.actions}>
                        <button disabled={busy} onClick={() => perform("schedule")}>
                          Напомнить на этом ПК за 15 минут
                        </button>
                      </div>
                    )}
                    {draft.status === "uncertain" && (
                      <p>
                        Перед продолжением сверьте гостей и время в календаре. Повторной отправки не
                        будет.
                      </p>
                    )}
                    {task && draft.status === "verified" && (
                      <p>
                        {task.state === "opened"
                          ? "Памятка открыта на выбранном ПК"
                          : task.state === "cancelled"
                            ? "Напоминание отменено"
                            : due
                              ? "Задание ждёт открытия на выбранном ПК"
                              : "Напоминание · " + when(task.due, draft.zone)}
                      </p>
                    )}
                    {due && draft.status === "verified" && (
                      <div className={styles.actions}>
                        <button disabled={busy} onClick={() => perform("opened")}>
                          Открыть памятку на этом ПК
                        </button>
                      </div>
                    )}
                    {task?.state === "opened" && <pre>{draft.file}</pre>}
                  </>
                )}
                {canEdit && (
                  <div className={styles.actions}>
                    <button disabled={busy} onClick={() => discard(draft)}>
                      Отказаться от отправки
                    </button>
                  </div>
                )}
              </div>
            )}
            {busy && <p role="status">Проверяем данные…</p>}
            {note && <p role="status">{note}</p>}
            {error && (
              <p role="alert">
                {error}
                {error === errors.SERVICE_READ_WAITING && (
                  <>
                    {" "}
                    <a
                      href={"/control-center?project=" + encodeURIComponent(project)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Открыть центр управления
                    </a>
                  </>
                )}
              </p>
            )}
          </>
        )}
      </details>
    </div>
  );
}
