"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  consumeServiceCallback,
  rememberServiceFlow,
  takeServiceFlow,
  type ServiceFlow
} from "./google-services-flow";

type ServiceKind = "gmail" | "calendar";
const SERVICES: Array<{ id: ServiceKind; title: string }> = [
  { id: "gmail", title: "Google Mail (Gmail)" },
  { id: "calendar", title: "Google Calendar" }
];

type ServiceView = {
  service: string;
  configured: boolean;
  connected: boolean;
  connection_id: string | null;
  updated_at: string | null;
  journal: Array<{
    operationId: string;
    kind: string;
    summary: string;
    state: string;
    createdAt: string;
    updatedAt: string;
  }>;
};

type MailView = { messages: Array<{ id: string; subject: string | null; snippet: string | null }> };
type CalendarView = {
  calendar: string;
  events: Array<{ id: string; summary: string | null; start: string | null; end: string | null }>;
};

const endpoint = (service: string, path = "") =>
  `/api/v1/integrations/google-services/${service}${path}`;

async function request<T>(service: string, path = "", body?: object): Promise<T> {
  const result = await fetch(endpoint(service, path), {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (!result.ok) {
    const data = (await result.json().catch(() => null)) as { error?: { code?: string } } | null;
    throw Error(data?.error?.code ?? "SERVICE_REQUEST_FAILED");
  }
  return result.json() as Promise<T>;
}

const errorText = (error: unknown): string => {
  const code = error instanceof Error ? error.message : "";
  const messages: Record<string, string> = {
    SERVICE_NOT_CONNECTED: "Сервис не подключен. Сначала пройдите подключение Google.",
    SERVICE_AUTH_REQUIRED: "Доступ Google истёк или отозван. Подключите сервис заново.",
    SERVICE_TOKEN_EXPIRED: "Токен истёк и не обновился. Подключите сервис заново.",
    SERVICE_RECIPIENT_NOT_ALLOWED: "Отправка разрешена только назначенному тестовому адресату.",
    SERVICE_RECIPIENT_NOT_CONFIGURED: "Тестовый адресат не настроен владельцем сервера.",
    SERVICE_OPERATION_NOT_FOUND: "Операция не найдена в журнале.",
    SERVICE_TRANSPORT_UNCERTAIN:
      "Ответ сервиса потерян; операция помечена неопределённой, повтор после проверки.",
    SERVICE_INVALID_RESPONSE: "Некорректный ответ сервера при запуске подключения.",
    SERVICE_AUTH_FAILED: "Подключение не завершено. Начните подключение заново.",
    SERVICE_ORIGIN_DENIED: "Запрос отклонён: неверный источник."
  };
  return (
    messages[code] ?? "Действие не выполнено. Повторите попытку или проверьте настройки сервера."
  );
};

function ServicePanel({ service, title }: { service: ServiceKind; title: string }) {
  const [view, setView] = useState<ServiceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mail, setMail] = useState<MailView | null>(null);
  const [events, setEvents] = useState<CalendarView | null>(null);
  const [draft, setDraft] = useState<{ to: string; subject: string; body: string }>({
    to: "",
    subject: "",
    body: ""
  });
  const [event, setEvent] = useState<{ summary: string; start: string; end: string }>({
    summary: "",
    start: "",
    end: ""
  });
  const [pending, setPending] = useState<{ operationId: string; label: string } | null>(null);
  const finishing = useRef(false);

  const reload = useCallback(async () => {
    try {
      const next = await request<ServiceView>(service);
      setView(next);
    } catch (cause) {
      setError(errorText(cause));
    }
  }, [service]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Callback landing: finish the remembered flow exactly once.
  useEffect(() => {
    if (finishing.current) return;
    const fragment = window.location.hash;
    let callback: ReturnType<typeof consumeServiceCallback>;
    try {
      callback = consumeServiceCallback(fragment);
    } catch (cause) {
      setError(errorText(cause));
      return;
    }
    if (!callback) return;
    if (callback.kind !== "callback") {
      setError("Google вернул отказ: " + callback.message);
      return;
    }
    finishing.current = true;
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + window.location.search + "#google-services"
    );
    const flow: ServiceFlow | null = takeServiceFlow(window.sessionStorage, service);
    if (!flow || flow.state !== callback.state) {
      setError("Подключение не совпадает с текущей вкладкой. Начните заново.");
      return;
    }
    void (async () => {
      setBusy(true);
      try {
        const result = await request<{ identity: string | null }>(service, "/finish", {
          state: callback.state,
          code: callback.code,
          connection_id: flow.connectionId
        });
        setNotice(
          result.identity
            ? `Подключено: ${result.identity}.`
            : "Подключено. Проверка доступа пройдена."
        );
        await reload();
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setBusy(false);
      }
    })();
  }, [service, reload]);

  const startConnect = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const started = await request<{
        authorization_url: string;
        state: string;
        connection_id: string;
      }>(service, "/connect", {});
      const url = rememberServiceFlow(window.sessionStorage, {
        service,
        authorizationUrl: started.authorization_url,
        state: started.state,
        connectionId: started.connection_id
      });
      window.location.assign(url);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await request<{ remote_revoked: boolean }>(service, "/disconnect", {});
      setNotice(
        result.remote_revoked
          ? "Отозвано: доступ у Google отозван и локальное подключение удалено."
          : "Локальное подключение удалено; отзыв на стороне Google не подтвердился."
      );
      setMail(null);
      setEvents(null);
      setPending(null);
      await reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const read = async () => {
    setBusy(true);
    setError("");
    try {
      if (service === "gmail") setMail(await request<MailView>(service, "/mail"));
      else setEvents(await request<CalendarView>(service, "/calendar"));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const prepare = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (service === "gmail") {
        const result = await request<{ operation_id: string; draft_id: string; digest: string }>(
          service,
          "/mail/prepare",
          {
            to: draft.to,
            subject: draft.subject,
            body: draft.body,
            client_request_id: `web-${crypto.randomUUID()}`
          }
        );
        setPending({ operationId: result.operation_id, label: "Отправить черновик" });
        setNotice(`Черновик создан в Gmail (${result.draft_id}). Отправка требует подтверждения.`);
      } else {
        const result = await request<{ operation_id: string; digest: string }>(
          service,
          "/calendar/prepare",
          {
            calendar_id: "primary",
            summary: event.summary,
            start: event.start,
            end: event.end,
            description: "",
            client_request_id: `web-${crypto.randomUUID()}`
          }
        );
        setPending({ operationId: result.operation_id, label: "Создать событие" });
        setNotice("Событие подготовлено. Создание требует подтверждения.");
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const execute = async () => {
    if (!pending) return;
    setBusy(true);
    setError("");
    try {
      if (service === "gmail") {
        const result = await request<{ state: string; message_id: string | null }>(
          service,
          "/mail/send",
          {
            operation_id: pending.operationId
          }
        );
        setNotice(
          result.state === "completed"
            ? `Письмо отправлено назначенному адресату (id ${result.message_id ?? "—"}).`
            : "Отправка не подтверждена; операция осталась неопределённой."
        );
      } else {
        const result = await request<{ state: string; event_id: string | null }>(
          service,
          "/calendar/execute",
          { operation_id: pending.operationId }
        );
        setNotice(
          result.state === "completed"
            ? `Событие создано (id ${result.event_id ?? "—"}); проверьте его чтением.`
            : "Создание не подтверждено; операция осталась неопределённой."
        );
      }
      setPending(null);
      await reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const connected = Boolean(view?.connected);
  return (
    <div>
      <p>
        {view === null
          ? "Проверяю состояние…"
          : !view.configured
            ? "Сервис недоступен: владелец сервера не включил интеграцию."
            : connected
              ? "Подключено. Токен хранится в шифрованном виде на сервере."
              : "Не подключено."}
      </p>
      <div>
        {!connected ? (
          <button
            type="button"
            disabled={busy || (view !== null && !view.configured)}
            onClick={() => void startConnect()}
          >
            Подключить {title}
          </button>
        ) : (
          <button type="button" disabled={busy} onClick={() => void disconnect()}>
            Отключить и отозвать доступ
          </button>
        )}
        {connected && (
          <button type="button" disabled={busy} onClick={() => void read()}>
            {service === "gmail" ? "Прочитать письма" : "Прочитать события"}
          </button>
        )}
      </div>
      {connected && service === "gmail" && (
        <fieldset>
          <legend>Черновик письма (только назначенный адресат)</legend>
          <label>
            Кому
            <input value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          </label>
          <label>
            Тема
            <input
              value={draft.subject}
              onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
            />
          </label>
          <label>
            Текст
            <textarea
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </label>
          <button
            type="button"
            disabled={busy || !draft.to || !draft.subject || !draft.body}
            onClick={() => void prepare()}
          >
            Подготовить черновик
          </button>
        </fieldset>
      )}
      {connected && service === "calendar" && (
        <fieldset>
          <legend>Тестовое событие</legend>
          <label>
            Название
            <input
              value={event.summary}
              onChange={(e) => setEvent({ ...event, summary: e.target.value })}
            />
          </label>
          <label>
            Начало (UTC, 2026-11-30T10:00:00Z)
            <input
              value={event.start}
              onChange={(e) => setEvent({ ...event, start: e.target.value })}
            />
          </label>
          <label>
            Конец (UTC)
            <input
              value={event.end}
              onChange={(e) => setEvent({ ...event, end: e.target.value })}
            />
          </label>
          <button
            type="button"
            disabled={busy || !event.summary || !event.start || !event.end}
            onClick={() => void prepare()}
          >
            Подготовить событие
          </button>
        </fieldset>
      )}
      {pending && (
        <div>
          <p>Требуется подтверждение: {pending.label}.</p>
          <button type="button" disabled={busy} onClick={() => void execute()}>
            Подтвердить и выполнить
          </button>
        </div>
      )}
      {mail && mail.messages.length > 0 && (
        <ul aria-label="Письма">
          {mail.messages.map((message) => (
            <li key={message.id}>
              {message.subject ?? "(без темы)"} — {message.snippet ?? ""}
            </li>
          ))}
        </ul>
      )}
      {events && (
        <ul aria-label="События">
          {events.events.length === 0 ? (
            <li>Событий в выбранном окне нет.</li>
          ) : (
            events.events.map((item) => (
              <li key={item.id}>
                {item.summary ?? "(без названия)"} — {item.start ?? "?"}…{item.end ?? "?"}
              </li>
            ))
          )}
        </ul>
      )}
      {view && view.journal.length > 0 && (
        <div aria-label="Журнал операций">
          <p>Журнал операций:</p>
          <ul>
            {view.journal.map((entry) => (
              <li key={entry.operationId}>
                {entry.kind} — {entry.state} — {entry.summary}
              </li>
            ))}
          </ul>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function GoogleServicesSettings() {
  return (
    <section id="google-services" aria-label="Google Mail и Calendar">
      <h2>Google Mail и Calendar</h2>
      <p className="muted">
        Реальное подключение через Google OAuth: чтение, подготовка изменения, подтверждение,
        реальная операция и отзыв доступа. Отправка письма возможна только назначенному тестовому
        адресату.
      </p>
      {SERVICES.map((service) => (
        <div key={service.id}>
          <h3>{service.title}</h3>
          <ServicePanel service={service.id} title={service.title} />
        </div>
      ))}
    </section>
  );
}
