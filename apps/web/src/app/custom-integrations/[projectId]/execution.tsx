"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import styles from "./builder.module.css";

type ExactAuth =
  | { kind: "none" }
  | { kind: "bearer" }
  | { kind: "api_key"; name: string }
  | { kind: "oauth2"; authorization_url: string; scopes: string[] };
type Draft = {
  connector_id: string;
  draft_sha256: string;
  base_url: string;
  operations: { id: string; method: string; path: string; exact_auth: unknown }[];
};
type Grant = {
  generation: string;
  revision: number;
  operations: string[];
  expires_at: number;
  max_calls: number;
  calls_admitted: number;
  credential_configured: boolean;
  oauth_access_expires_at?: number | null;
  oauth_refresh_state?: "disabled" | "ready" | "refreshing" | "reauth_required";
  oauth_refresh_remaining?: number;
};
type Status = { connected: boolean; grant: Grant | null };
type Review = {
  proposal_id: string;
  connector_id: string;
  revision: number;
  operation_id: string;
  execution_authorized: false;
};
type Preview = {
  plan: unknown;
  reviewed_plan_sha256: string;
  request_id: string;
  grant_generation: string;
  proposal_generation: string;
};
type Outcome = {
  status: string;
  confirmation_id?: string;
  operation_id?: string;
  receipt?: unknown;
  response?: unknown;
  replayed?: boolean;
};
async function api<T>(url: string, signal: AbortSignal, data?: unknown): Promise<T> {
  const response = await fetch(url, {
    signal,
    cache: "no-store",
    ...(data === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-kosmora-integration-consent": "explicit"
          },
          body: JSON.stringify(data)
        })
  });
  if (!response.ok) throw Error(String(response.status));
  return (await response.json()) as T;
}
function exactAuth(value: unknown): ExactAuth | null {
  if (!value || typeof value !== "object" || !("kind" in value)) return null;
  if (value.kind === "none" || value.kind === "bearer") return { kind: value.kind };
  if (value.kind === "api_key" && "name" in value && typeof value.name === "string")
    return { kind: "api_key", name: value.name };
  if (
    value.kind === "oauth2" &&
    "authorization_url" in value &&
    typeof value.authorization_url === "string" &&
    "scopes" in value &&
    Array.isArray(value.scopes) &&
    value.scopes.every((scope: unknown) => typeof scope === "string")
  )
    return {
      kind: "oauth2",
      authorization_url: value.authorization_url,
      scopes: value.scopes
    };
  return null;
}

export function ConnectorGrant({
  projectId,
  saved
}: {
  projectId: string;
  saved: { revision: number; state: string; draft: Draft };
}) {
  const path =
    "/api/v1/projects/" +
    encodeURIComponent(projectId) +
    "/integrations/custom/" +
    encodeURIComponent(saved.draft.connector_id) +
    "/grant";
  const [status, setStatus] = useState<Status | null>(null);
  const [additional, setAdditional] = useState<string[]>([]);
  const [selected, setSelected] = useState("");
  const [credential, setCredential] = useState("");
  const [calls, setCalls] = useState(1);
  const [consent, setConsent] = useState(false);
  const [refreshAllowed, setRefreshAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);
  const op = saved.draft.operations.find((item) => item.id === selected);
  const auth = exactAuth(op?.exact_auth);

  useEffect(() => {
    const controller = new AbortController();
    void api<Status>(path, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setStatus(value);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setNotice("Реальное подключение пока недоступно: необходим утверждённый сетевой контур.");
      });
    return () => {
      controller.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [path]);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice("");
    try {
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(
          error instanceof Error && error.message === "403"
            ? "Требуется активная сессия MFA."
            : "Результат не подтверждён. Обновите состояние, не создавайте новый доступ автоматически."
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  const compatible =
    auth && auth.kind !== "oauth2"
      ? saved.draft.operations.filter(
          (item) =>
            item.id !== selected &&
            JSON.stringify(exactAuth(item.exact_auth)) === JSON.stringify(auth)
        )
      : [];
  const operations = [
    selected,
    ...compatible.filter((item) => additional.includes(item.id)).map((item) => item.id)
  ];
  function connect() {
    if (
      !status ||
      !op ||
      !auth ||
      !consent ||
      saved.state !== "draft" ||
      (auth.kind !== "none" && auth.kind !== "oauth2" && !credential)
    )
      return;
    const secret =
      auth.kind === "none" || auth.kind === "oauth2" ? null : { ...auth, value: credential };
    setConsent(false);
    setCredential("");
    void run(async (signal) => {
      const fields = {
        revision: saved.revision,
        draft_sha256: saved.draft.draft_sha256,
        operations,
        lifetime_seconds: 3600,
        max_calls: calls
      };
      if (auth.kind === "oauth2") {
        const result = await api<{ authorization_url: string }>(
          path.replace(/\/grant$/u, "/oauth/begin"),
          signal,
          { ...fields, allow_refresh: refreshAllowed }
        );
        signal.throwIfAborted();
        const target = new URL(result.authorization_url);
        const approved = new URL(auth.authorization_url);
        if (
          target.protocol !== "https:" ||
          target.username ||
          target.password ||
          target.origin !== approved.origin ||
          target.pathname !== approved.pathname ||
          target.hash
        )
          throw Error("Unexpected OAuth destination");
        window.location.assign(target.href);
        return;
      }
      const value = await api<Status>(path, signal, { ...fields, credential: secret });
      signal.throwIfAborted();
      setStatus(value);
      setNotice("Доступ выдан. Для каждого вызова требуется отдельное подтверждение.");
    });
  }

  return (
    <section className={styles.panel} aria-label="Доступ к внешнему API">
      <h2>Доступ к внешнему API</h2>
      <p>
        Ключ передаётся только в серверное хранилище доступа, не в модель и не в черновик. Каждая
        операция требует отдельного подтверждения. Срок разрешения — один час.
      </p>
      <p role="status">{notice}</p>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void run(async (signal) => {
            const value = await api<Status>(path, signal);
            signal.throwIfAborted();
            setStatus(value);
          })
        }
      >
        Обновить состояние подключения
      </button>
      {status?.grant && (
        <>
          <p>
            Разрешение: v{status.grant.revision}, допущено {status.grant.calls_admitted} из{" "}
            {status.grant.max_calls} вызовов.{" "}
            {status.connected ? "Активно" : "Исчерпано или истекло"}.
          </p>
          {status.grant.oauth_refresh_state === "ready" && (
            <p>
              Обновление при подтверждённом вызове разрешено. Осталось попыток:{" "}
              {status.grant.oauth_refresh_remaining}.
            </p>
          )}
          {(status.grant.oauth_refresh_state === "reauth_required" ||
            status.grant.oauth_refresh_state === "refreshing") && (
            <p>
              Обновление не подтверждено. Если оно не завершится, необходимо заново подключить
              OAuth. Повтор старого токена запрещён.
            </p>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (
                !status.grant ||
                !window.confirm("Отозвать внешний доступ и удалить сохранённый ключ?")
              )
                return;
              const generation = status.grant.generation;
              void run(async (signal) => {
                await api(path + "/revoke", signal, { generation });
                const value = await api<Status>(path, signal);
                signal.throwIfAborted();
                setStatus(value);
              });
            }}
          >
            Отозвать внешний доступ
          </button>
        </>
      )}
      {status && saved.state === "draft" && (
        <fieldset className={styles.form} disabled={busy}>
          <legend>Выберите операции</legend>
          <label>
            Операция API{" "}
            <select
              value={selected}
              onChange={(event) => {
                setSelected(event.target.value);
                setAdditional([]);
                setConsent(false);
                setCredential("");
                setRefreshAllowed(false);
              }}
            >
              <option value="">Выберите</option>
              {saved.draft.operations
                .filter((item) => exactAuth(item.exact_auth))
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.method} {item.path}
                  </option>
                ))}
            </select>
          </label>
          {compatible.length > 0 && (
            <details>
              <summary>Дополнительные действия · выбрано {additional.length}</summary>
              {compatible.map((item) => (
                <label key={item.id}>
                  <input
                    type="checkbox"
                    checked={additional.includes(item.id)}
                    disabled={operations.length >= 32 && !additional.includes(item.id)}
                    onChange={(event) => {
                      setAdditional(
                        event.target.checked
                          ? [...additional, item.id]
                          : additional.filter((id) => id !== item.id)
                      );
                      setConsent(false);
                    }}
                  />
                  {item.method} {item.path}
                </label>
              ))}
            </details>
          )}
          {op && (
            <p>
              Всего действий — {operations.length}. Из них с изменениями —{" "}
              {
                saved.draft.operations.filter(
                  (item) => operations.includes(item.id) && item.method !== "GET"
                ).length
              }
              .
            </p>
          )}
          {auth && auth.kind !== "none" && auth.kind !== "oauth2" && (
            <label>
              Ключ или токен{" "}
              <input
                type="password"
                autoComplete="off"
                maxLength={8192}
                value={credential}
                onChange={(event) => {
                  setCredential(event.target.value);
                  setConsent(false);
                }}
              />
            </label>
          )}
          {auth?.kind === "oauth2" && (
            <>
              <p>
                OAuth: переход на {auth.authorization_url}. Запрашиваемые права:{" "}
                {auth.scopes.join(", ") || "без явных scopes"}.
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={refreshAllowed}
                  onChange={(event) => {
                    setRefreshAllowed(event.target.checked);
                    setConsent(false);
                  }}
                />
                Разрешаю сохранить зашифрованный токен обновления и обновлять доступ только перед
                отдельно подтверждённым вызовом, в течение срока разрешения. Провайдер должен
                поддерживать эту возможность.
              </label>
            </>
          )}
          <label>
            Лимит попыток{" "}
            <input
              type="number"
              min={1}
              max={100}
              value={calls}
              onChange={(event) => {
                setCalls(Number(event.target.value));
                setConsent(false);
              }}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={consent}
              onChange={(event) => setConsent(event.target.checked)}
            />
            Разрешаю указанный доступ к {saved.draft.base_url}. Если уже есть разрешение, оно будет
            заменено. Запросы могут иметь стоимость или побочные эффекты.
          </label>
          <button
            type="button"
            disabled={
              !op ||
              !auth ||
              !consent ||
              (auth.kind !== "none" && auth.kind !== "oauth2" && !credential) ||
              !Number.isInteger(calls) ||
              calls < 1 ||
              calls > 100
            }
            onClick={connect}
          >
            {auth?.kind === "oauth2" ? "Подключить через OAuth" : "Выдать ограниченный доступ"}
          </button>
        </fieldset>
      )}
    </section>
  );
}

export function ProposalHandoff({
  projectId,
  generation,
  proposal
}: {
  projectId: string;
  generation: string;
  proposal: Review;
}) {
  const base = "/api/v1/projects/" + encodeURIComponent(projectId) + "/integrations";
  const path =
    base +
    "/custom-mode/proposals/" +
    encodeURIComponent(generation) +
    "/" +
    encodeURIComponent(proposal.proposal_id);
  const grantPath = base + "/custom/" + encodeURIComponent(proposal.connector_id) + "/grant";
  const [preview, setPreview] = useState<Preview | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    []
  );

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice("");
    try {
      await action(controller.signal);
    } catch {
      if (!controller.signal.aborted)
        setNotice(
          "Результат не подтверждён. Не создавайте новое предложение для повтора неизвестной операции. Повтор этой формы использует прежний ID."
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  function prepare() {
    setPreview(null);
    setConsent(false);
    setOutcome(null);
    void run(async (signal) => {
      const status = await api<Status>(grantPath, signal);
      const grant = status.grant;
      if (
        !grant ||
        grant.revision !== proposal.revision ||
        !grant.operations.includes(proposal.operation_id)
      )
        throw Error("No matching grant");
      const value = await api<Preview>(path + "/execution-preview", signal, {
        grant_generation: grant.generation
      });
      signal.throwIfAborted();
      setPreview(value);
    });
  }

  function invoke() {
    if (!preview || !consent) return;
    setConsent(false);
    void run(async (signal) => {
      const result = await api<Outcome>(path + "/execute", signal, {
        grant_generation: preview.grant_generation,
        reviewed_plan_sha256: preview.reviewed_plan_sha256
      });
      signal.throwIfAborted();
      setOutcome(result);
    });
  }

  const terminal = outcome && outcome.status !== "WAITING_CONFIRMATION";
  return (
    <section className={styles.panel} aria-label="Подтверждённое исполнение предложения">
      <h3>Передать предложение на исполнение</h3>
      <p>
        Отдельно выдайте внешний доступ к этой операции. Здесь будет использован исходный ID
        предложения: обновление страницы не создаёт новую внешнюю операцию.
      </p>
      <button type="button" disabled={busy || !!terminal} onClick={prepare}>
        Проверить внешний план
      </button>
      {preview && (
        <>
          <pre>{JSON.stringify(preview.plan, null, 2)}</pre>
          <label>
            <input
              type="checkbox"
              checked={consent}
              disabled={busy || !!terminal}
              onChange={(event) => setConsent(event.target.checked)}
            />
            Проверил точный план и разрешаю запустить процедуру подтверждения или продолжить уже
            подтверждённую операцию.
          </label>
          <button type="button" disabled={busy || !consent || !!terminal} onClick={invoke}>
            {outcome?.status === "WAITING_CONFIRMATION"
              ? "Продолжить после подтверждения"
              : "Запросить подтверждение операции"}
          </button>
        </>
      )}
      {outcome?.status === "WAITING_CONFIRMATION" && (
        <p>
          Ожидается подтверждение в{" "}
          <Link href="/control-center" target="_blank" rel="noopener noreferrer">
            центре управления
          </Link>
          . ID: {outcome.confirmation_id}. После подтверждения вернитесь к этой форме.
        </p>
      )}
      {outcome && outcome.status !== "WAITING_CONFIRMATION" && (
        <pre>{JSON.stringify(outcome, null, 2)}</pre>
      )}
      <p role="status">{notice}</p>
    </section>
  );
}
