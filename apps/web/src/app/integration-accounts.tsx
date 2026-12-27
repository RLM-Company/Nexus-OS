"use client";
import { useEffect, useRef, useState } from "react";
import { readTemplate } from "./integration-directory";
import styles from "./integration-tools.module.css";
export type AccountView = {
  oauth_available: boolean;
  managed: boolean;
  state: string;
  can_disconnect: boolean;
  chat_enabled?: boolean;
  write_available?: boolean;
  write_enabled?: boolean;
};
const nonce = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value);
export function IntegrationAccounts({
  project,
  services,
  stopped,
  onChange
}: {
  project: string;
  services: { id: string; app: string; configured?: boolean; account?: AccountView }[];
  stopped: boolean;
  onChange: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [chatChanges, setChatChanges] = useState<Record<string, boolean>>({});
  const clearChatChange = (id: string) =>
    setChatChanges((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => key !== id))
    );
  const finish = useRef<Promise<string> | null>(null);
  const base = `/api/v1/projects/${encodeURIComponent(project)}/integrations/accounts`;
  useEffect(() => {
    let active = true;
    if (!finish.current) {
      const params = new URLSearchParams(location.hash.slice(1)),
        state = params.get("integration_state"),
        scope = params.get("integration_project");
      if (params.get("integration_result") === "failed") {
        setMessage("Вход не завершён. Начните подключение заново.");
        history.replaceState(null, "", location.pathname + location.search);
        return;
      }
      if (scope !== project || !nonce(state)) return;
      let stored: unknown;
      try {
        stored = JSON.parse(sessionStorage.getItem(`kosmora:service-oauth:${state}`) ?? "null");
        sessionStorage.removeItem(`kosmora:service-oauth:${state}`);
      } catch {
        stored = null;
      }
      const proof = stored && typeof stored === "object" && "proof" in stored ? stored.proof : null;
      const code = params.get("integration_code"),
        denied = params.get("integration_error") === "denied";
      for (const key of [
        "integration_state",
        "integration_project",
        "integration_code",
        "integration_error"
      ])
        params.delete(key);
      const clean = new URL(location.href);
      clean.searchParams.set("integration_view", "services");
      clean.hash = params.toString();
      history.replaceState(history.state, "", clean);
      if (!nonce(proof) || (!code && !denied)) {
        setMessage("Не найдена вкладка, начавшая вход. Подключите сервис заново.");
        return;
      }
      // One-use exchange survives view unmount; StrictMode subscribes to the same promise.
      finish.current = fetch(base + "/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state, proof, ...(denied ? { denied: true } : { code }) })
      }).then(async (response) => {
        const value = (await response.json()) as { state?: string };
        if (!response.ok || !value.state) throw Error();
        return value.state;
      });
    }
    setBusy(true);
    void finish.current
      .then(
        (value) => {
          if (active) {
            setMessage(
              value === "connected"
                ? "Аккаунт подключён. Можно использовать его операции."
                : "Вход отменён."
            );
            void onChange();
          }
        },
        () => {
          if (active) {
            setMessage(
              "Результат входа не подтверждён. Обновите подключения перед повторным входом."
            );
            void onChange();
          }
        }
      )
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [base, project, onChange]);
  async function action(id: string, mode: "connect" | "disconnect", write = false) {
    if (busy || stopped) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${base}/${encodeURIComponent(id)}/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(write ? { access: "write" } : {})
      });
      const value = (await response.json()) as {
        authorization_url?: string;
        state?: string;
        proof?: string;
      };
      if (!response.ok) throw Error();
      if (mode === "connect") {
        if (!value.authorization_url || !nonce(value.state) || !nonce(value.proof)) throw Error();
        const target = new URL(value.authorization_url);
        if (
          target.protocol !== "https:" ||
          target.username ||
          target.password ||
          ![
            "accounts.google.com",
            "login.microsoftonline.com",
            "slack.com",
            "api.notion.com"
          ].includes(target.hostname)
        )
          throw Error();
        sessionStorage.setItem(
          `kosmora:service-oauth:${value.state}`,
          JSON.stringify({ proof: value.proof })
        );
        location.assign(target.href);
      } else {
        clearChatChange(id);
        setMessage(
          "Доступ Kosmora отключён. Разрешение у самого провайдера можно отозвать в его настройках."
        );
        await onChange();
      }
    } catch {
      setMessage(
        "Не удалось завершить действие. Проверьте подключения и настройку OAuth на сервере."
      );
    } finally {
      setBusy(false);
    }
  }
  async function toggleChat(id: string, enabled: boolean) {
    if (busy || stopped) return;
    setChatChanges((current) => ({ ...current, [id]: enabled }));
    setBusy(true);
    try {
      const response = await fetch(`${base}/${encodeURIComponent(id)}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled })
      });
      if (!response.ok) throw Error();
      const refreshed = await onChange();
      if (refreshed) clearChatChange(id);
      setMessage(
        refreshed
          ? "Настройка доступа сохранена."
          : "Настройка сохранена, но список не обновился. Обновите подключения."
      );
    } catch {
      clearChatChange(id);
      setMessage("Не удалось подтвердить изменение доступа. Обновите подключения.");
    } finally {
      setBusy(false);
    }
  }
  async function refreshAccounts() {
    if (busy) return;
    setBusy(true);
    try {
      if (await onChange()) setChatChanges({});
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.root} aria-label="Аккаунты сервисов">
      <h3>Подключение аккаунтов</h3>
      <p>
        Выберите сервис и подтвердите доступ на его сайте. Пароль и токены в Kosmora вводить не
        нужно.
      </p>
      {services.map((service) => (
        <div className={styles.account} key={service.id}>
          <div>
            <strong>{service.app}</strong>
            <small>
              {service.account?.state === "connected"
                ? "Вход подтверждён"
                : service.account?.state === "refreshing"
                  ? "Обновление доступа. После прерывания переподключите аккаунт."
                  : service.account?.state === "reauth_required"
                    ? "Требуется повторный вход"
                    : service.configured
                      ? "Доступ задан на сервере"
                      : readTemplate(service.id)?.server
                        ? "Настраивает администратор проекта"
                        : service.account?.oauth_available
                          ? "Аккаунт не подключён"
                          : "OAuth не настроен администратором"}
            </small>
            {readTemplate(service.id) && <small>{readTemplate(service.id)?.access}</small>}
          </div>
          <div className={styles.actions}>
            {service.account?.state === "connected" && (
              <label className={styles.permission}>
                <input
                  type="checkbox"
                  aria-label={`Использовать ${service.app} в чате проекта`}
                  checked={chatChanges[service.id] ?? Boolean(service.account.chat_enabled)}
                  disabled={busy || stopped}
                  onChange={(event) => void toggleChat(service.id, event.target.checked)}
                />
                Использовать в чате проекта
              </label>
            )}
            {!readTemplate(service.id)?.server && (
              <button
                type="button"
                disabled={busy || stopped || !service.account?.oauth_available}
                onClick={() => void action(service.id, "connect")}
              >
                {service.account?.write_enabled
                  ? "Оставить только чтение"
                  : service.account?.can_disconnect
                    ? "Переподключить"
                    : "Подключить"}{" "}
                {service.app}
              </button>
            )}
            {service.account?.write_available && !service.account.write_enabled && (
              <button
                type="button"
                disabled={busy || stopped}
                onClick={() => void action(service.id, "connect", true)}
              >
                Подключить {service.app} с правом изменений
              </button>
            )}
            {service.account?.can_disconnect && (
              <button
                type="button"
                disabled={busy || stopped}
                onClick={() => void action(service.id, "disconnect")}
              >
                Отключить {service.app} в Kosmora
              </button>
            )}
          </div>
        </div>
      ))}
      <button type="button" disabled={busy} onClick={() => void refreshAccounts()}>
        Обновить подключения
      </button>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
