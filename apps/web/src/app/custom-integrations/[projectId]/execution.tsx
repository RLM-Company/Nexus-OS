"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import styles from "./builder.module.css";
import { ProposalComparison, type RequestPlan, type Variant } from "./comparison";
import { modeLabels, type ProposalEntry } from "./proposal-review";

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
  check_account?: boolean;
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
type Account = { provider: "GitHub" | "GitLab"; login: string; id: number };
type AccountCheck = {
  provider: Account["provider"];
  status: string;
  confirmation_id?: string;
  account?: Account;
};
type Status = { connected: boolean; grant: Grant | null; account_check?: AccountCheck };
function accountEndpoint(base: string) {
  if (
    /^https:\/\/api\.github\.com\/repos\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/u.test(
      base
    )
  )
    return { provider: "GitHub", url: "https://api.github.com/user" };
  if (/^https:\/\/gitlab\.com\/api\/v4\/projects\/[1-9]\d{0,15}$/u.test(base))
    return { provider: "GitLab", url: "https://gitlab.com/api/v4/user" };
  return null;
}
function VerifiedAccount({ account }: { account: Account }) {
  return (
    <p role="status">
      Аккаунт проверен · {account.provider} <strong>@{account.login}</strong> · ID {account.id}
    </p>
  );
}
type Snapshot = {
  status: string;
  version_available?: boolean;
  before?: Record<string, string | number | boolean | null>;
  confirmation_id?: string;
};
export type Review = {
  project_id: string;
  project_title?: string;
  generation: string;
  mode: ProposalEntry["mode"];
  subject_id: string;
  readback_operation_id?: string;
  readback?: Readback;
  conflict_check?: Readback;
  snapshot?: Snapshot;
  decision?: {
    account?: Account;
    gitlab_issue_iid?: number;
    created_record_id?: number | string;
    github_issue_number?: number;
    variant: Variant | "single";
    status:
      | "WAITING_CONFIRMATION"
      | "READY"
      | "RESERVED"
      | "SUCCEEDED"
      | "FAILED"
      | "DENIED"
      | "PAUSED"
      | "VERSION_CONFLICT";
    confirmation_id?: string;
  };
  plan?: RequestPlan;
  alternative_plan?: RequestPlan;
  proposal_id: string;
  connector_id: string;
  revision: number;
  operation_id: string;
  execution_authorized: false;
};
type Preview = {
  account?: Account;
  snapshot?: boolean;
  conflict_check?: boolean;
  protected_write?: boolean;
  variant?: Variant | "single";
  plan: RequestPlan;
  reviewed_plan_sha256: string;
  request_id: string;
  grant_generation: string;
  proposal_generation: string;
};
type Outcome = {
  created_record_id?: number | string;
  gitlab_issue_iid?: number;
  github_issue_number?: number;
  response_comparison?: {
    state: "different" | "partial" | "matching" | "unavailable";
    missing?: string[];
    different?: string[];
  };
  status: string;
  confirmation_id?: string;
  operation_id?: string;
  receipt?: unknown;
  response?: unknown;
  replayed?: boolean;
};
type Readback = Outcome & {
  receipt?: {
    readback?: {
      state: "matching" | "different" | "partial" | "unavailable";
      missing: number;
      different: number;
      identity_unconfirmed?: boolean;
    };
  };
};

// Only the approved repository and the validated issue number identify the target.
function gitlabIssue(plan: RequestPlan | undefined, created?: number) {
  if (!plan || !["POST", "PUT"].includes(plan.method)) return null;
  const match =
    /^https:\/\/gitlab\.com\/api\/v4\/projects\/([1-9]\d*)\/issues(?:\/([1-9]\d*))?$/u.exec(
      plan.url
    );
  if (
    !match ||
    !Number.isSafeInteger(Number(match[1])) ||
    (plan.method === "POST" ? !!match[2] : !match[2])
  )
    return null;
  const number = plan.method === "POST" ? created : Number(match[2]);
  if (!number || !Number.isSafeInteger(number) || number < 1) return null;
  return {
    provider: "GitLab",
    number,
    project: match[1],
    api: plan.method === "POST" ? plan.url + "/" + number : plan.url,
    href: null
  };
}
function githubIssue(plan: RequestPlan | undefined, created?: number) {
  if (!plan || (plan.method !== "POST" && plan.method !== "PATCH")) return null;
  const match =
    /^https:\/\/api\.github\.com\/repos\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9_.-]{1,100})\/issues(?:\/([1-9]\d*))?$/u.exec(
      plan.url
    );
  if (!match || match[2] === "." || match[2] === "..") return null;
  const create = plan.method === "POST";
  if (create ? match[3] : !match[3]) return null;
  const number = create ? created : Number(match[3]);
  if (!number || !Number.isSafeInteger(number) || number < 1) return null;
  return {
    number,
    api: create ? plan.url + "/" + number : plan.url,
    provider: "GitHub",
    project: match[1] + "/" + match[2],
    href: "https://github.com/" + match[1] + "/" + match[2] + "/issues/" + number
  };
}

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
  if (response.status === 409) {
    // Surface only known retry conditions. Never display a remote error body.
    const details = (await response.json().catch(() => null)) as {
      error?: { code?: unknown };
    } | null;
    const code = details?.error?.code;
    if (code === "CUSTOM_CONCURRENCY_LIMIT" || code === "CUSTOM_GRANT_LIMIT") throw Error(code);
  }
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
  const [checkAccount, setCheckAccount] = useState(false);
  const endpoint = accountEndpoint(saved.draft.base_url);
  const check = status?.account_check;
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
        ...(checkAccount && endpoint && auth.kind === "bearer" ? { check_account: true } : {}),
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
      setCheckAccount(false);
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
          {endpoint &&
            status.grant.check_account &&
            check &&
            endpoint.provider === check.provider && (
              <section aria-label="Проверка аккаунта" className={styles.form}>
                {check.status === "VERIFIED" && check.account ? (
                  <VerifiedAccount account={check.account} />
                ) : ["UNVERIFIED", "WAITING_CONFIRMATION", "READY"].includes(check.status) ? (
                  <>
                    <p>
                      Проверка аккаунта · GET {endpoint.url}. До подтверждения личности запись
                      заблокирована.
                    </p>
                    {check.confirmation_id && (
                      <Link
                        href={
                          "/control-center?project=" +
                          encodeURIComponent(projectId) +
                          "#confirmation-" +
                          encodeURIComponent(check.confirmation_id)
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Подтвердить чтение профиля
                      </Link>
                    )}
                    <button
                      type="button"
                      disabled={busy || !status.connected}
                      onClick={() => {
                        const grant = status.grant;
                        if (!grant) return;
                        void run(async (signal) => {
                          await api(path + "/account", signal, {
                            generation: grant.generation,
                            revision: grant.revision,
                            provider: check.provider
                          });
                          const fresh = await api<Status>(path, signal);
                          signal.throwIfAborted();
                          setStatus(fresh);
                        });
                      }}
                    >
                      {check.status === "UNVERIFIED"
                        ? "Запросить проверку аккаунта"
                        : "Продолжить проверку аккаунта"}
                    </button>
                  </>
                ) : (
                  <p role="status">
                    Аккаунт не подтверждён. Для новой проверки подключите его заново.
                  </p>
                )}
              </section>
            )}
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
                setCheckAccount(false);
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
          {auth?.kind === "bearer" && endpoint && (
            <label>
              <input
                type="checkbox"
                checked={checkAccount}
                onChange={(event) => {
                  setCheckAccount(event.target.checked);
                  setConsent(false);
                }}
              />
              Проверить аккаунт {endpoint.provider} перед записью. Разрешаю отдельное чтение профиля
              по адресу {endpoint.url} после подтверждения. Сохранятся только логин и ID. Проверка
              занимает один вызов. Для проверки и записи нужны минимум два вызова, для сверки
              результата — три.
            </label>
          )}
          <label>
            Лимит попыток{" "}
            <input
              type="number"
              min={checkAccount ? 2 : 1}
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
              calls < (checkAccount ? 2 : 1) ||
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

// Scoped to the accepted manager step in Stars. Other inboxes offer copy only.
export const ConflictDraftContext = createContext<((text: string) => void) | null>(null);

function ConflictHandoff({
  proposalId,
  variant,
  different,
  missing
}: {
  proposalId: string;
  variant: Variant | null;
  different: number;
  missing: number;
}) {
  const draft = useContext(ConflictDraftContext);
  const [message, setMessage] = useState("");
  const choice = variant ? (variant === "alternative" ? " (вариант Б)" : " (вариант А)") : "";
  // Do not turn untrusted service data or field names into agent instructions.
  const text = `Пересмотри предложение ${proposalId}${choice}. Сервис отклонил запись из-за смены версии. Расхождений — ${different}, отсутствующих полей — ${missing}. Проверь свежие данные, сохрани чужие изменения и подготовь отдельное предложение с проверкой версии. Передай его владельцу для подтверждения. Не повторяй прежнюю команду.`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMessage("Поручение скопировано. Вставьте его в новую задачу.");
    } catch {
      setMessage("Выделите и скопируйте текст вручную.");
    }
  }
  return (
    <details>
      <summary>Текст для нового поручения</summary>
      <p className={styles.target}>{text}</p>
      <div className={styles.choices}>
        <button type="button" onClick={() => void copy()}>
          Скопировать поручение
        </button>
        {draft && (
          <button type="button" onClick={() => draft(text)}>
            В черновик Koswork
          </button>
        )}
      </div>
      <small role="status">{message || "Автоматически ничего не отправляется."}</small>
    </details>
  );
}

function CurrentValues({
  before,
  plan
}: {
  before: NonNullable<Snapshot["before"]>;
  plan: RequestPlan;
}) {
  let next: Record<string, unknown>;
  try {
    const body: unknown = JSON.parse(plan.body ?? "");
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    next = body as Record<string, unknown>;
  } catch {
    return null;
  }
  const keys = Object.keys(before).filter(
    (key) => Object.hasOwn(next, key) && before[key] !== next[key]
  );
  if (!keys.length) return null;
  return (
    <details open>
      <summary>Изменения относительно сохранённой версии</summary>
      {keys.map((key) => (
        <p key={key} className={styles.target}>
          <strong>{key}</strong> <code>{JSON.stringify(before[key])}</code>
          {" → "}
          <code>{JSON.stringify(next[key])}</code>
        </p>
      ))}
    </details>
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
  const [variant, setVariant] = useState<Variant | null>(
    proposal.decision?.variant === "single" ? null : (proposal.decision?.variant ?? null)
  );
  const [readPlan, setReadPlan] = useState<Preview | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(proposal.snapshot ?? null);
  const [snapshotPlan, setSnapshotPlan] = useState<Preview | null>(null);
  const [readResult, setReadResult] = useState<Readback | null>(
    (proposal.decision?.status === "VERSION_CONFLICT"
      ? proposal.conflict_check
      : proposal.readback) ?? null
  );
  const [locked, setLocked] = useState(Boolean(proposal.decision));
  const selection = variant ? { variant } : {};
  const [preview, setPreview] = useState<Preview | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(proposal.decision ?? null);
  const versionConflict = outcome?.status === "VERSION_CONFLICT";
  const checkPath = path + (versionConflict ? "/conflict" : "/readback");
  const chosen = variant === "alternative" ? proposal.alternative_plan : proposal.plan;
  const service = chosen?.url.startsWith("https://api.github.com/repos/")
    ? "GitHub"
    : chosen?.url.startsWith("https://gitlab.com/api/v4/projects/")
      ? "GitLab"
      : null;
  const account = preview?.account ?? proposal.decision?.account;
  const issue =
    githubIssue(chosen, outcome?.github_issue_number) ??
    gitlabIssue(chosen, outcome?.gitlab_issue_iid);
  const recordId = outcome?.created_record_id;
  const hasRecord =
    chosen?.method === "POST" &&
    !service &&
    !!proposal.readback_operation_id &&
    ((typeof recordId === "number" && Number.isSafeInteger(recordId) && recordId >= 0) ||
      (typeof recordId === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(recordId)));
  const readUrl =
    chosen?.method === "POST"
      ? hasRecord
        ? chosen.url + "/" + String(recordId)
        : issue?.api
      : chosen?.url;
  const fields = (keys?: string[]) =>
    keys
      ?.map((key) => {
        if (issue && ["assignees", "assignee_ids"].includes(key)) return "исполнители";
        if (issue && ["labels", "add_labels", "remove_labels"].includes(key)) return "метки";
        if (issue && key === "state_event") return "статус";
        return key;
      })
      .join(", ");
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
    if ((proposal.alternative_plan && !variant) || (snapshot && !snapshot.version_available))
      return;
    setPreview(null);
    setConsent(false);
    void run(async (signal) => {
      const status = await api<Status>(grantPath, signal);
      const grant = status.grant;
      if (
        !grant ||
        grant.revision !== proposal.revision ||
        !grant.operations.includes(proposal.operation_id)
      )
        return setNotice(
          "Нет действующего доступа к этой операции. Проверьте подключение в интеграциях."
        );
      if (
        grant.check_account &&
        proposal.plan?.method !== "GET" &&
        status.account_check?.status !== "VERIFIED"
      )
        return setNotice("Сначала завершите проверку аккаунта в настройках подключения.");
      const value = await api<Preview>(path + "/execution-preview", signal, {
        ...selection,
        grant_generation: grant.generation
      });
      signal.throwIfAborted();
      const expected = variant === "alternative" ? proposal.alternative_plan : proposal.plan;
      if (
        (grant.check_account &&
          proposal.plan?.method !== "GET" &&
          (!value.account ||
            value.account.id !== status.account_check?.account?.id ||
            value.account.provider !== status.account_check?.provider)) ||
        value.request_id !== proposal.proposal_id ||
        value.proposal_generation !== generation ||
        value.grant_generation !== grant.generation ||
        !!value.protected_write !== !!snapshot?.version_available ||
        value.variant !== (variant ?? undefined) ||
        !expected ||
        value.plan.method !== expected.method ||
        value.plan.url !== expected.url ||
        value.plan.body !== expected.body
      ) {
        setNotice("План изменился. Откройте предложение заново.");
        return;
      }
      setPreview(value);
    });
  }

  function invoke() {
    if (!preview || !consent) return;
    setLocked(true);
    setConsent(false);
    void run(async (signal) => {
      const result = await api<Outcome>(path + "/execute", signal, {
        ...selection,
        grant_generation: preview.grant_generation,
        reviewed_plan_sha256: preview.reviewed_plan_sha256
      }).catch((error: unknown) => {
        if (!signal.aborted) setOutcome({ status: "RECOVERY_REQUIRED" });
        throw error;
      });
      signal.throwIfAborted();
      setOutcome(result);
    });
  }

  function protect() {
    setPreview(null);
    setConsent(false);
    void run(async (signal) => {
      const { grant } = await api<Status>(grantPath, signal);
      if (
        !grant ||
        grant.revision !== proposal.revision ||
        !proposal.readback_operation_id ||
        !grant.operations.includes(proposal.readback_operation_id) ||
        !grant.operations.includes(proposal.operation_id)
      )
        return setNotice("Для защиты нужны права на чтение и изменение одной записи.");
      const plan =
        snapshotPlan ??
        (await api<Preview>(path + "/snapshot-preview", signal, {
          grant_generation: grant.generation
        }));
      signal.throwIfAborted();
      if (
        !plan.snapshot ||
        plan.plan.method !== "GET" ||
        plan.plan.body !== undefined ||
        plan.plan.url !== proposal.plan?.url ||
        plan.request_id !== proposal.proposal_id ||
        plan.proposal_generation !== generation ||
        plan.grant_generation !== grant.generation
      )
        return setNotice("Адрес или доступ изменился. Откройте предложение заново.");
      if (!snapshotPlan && !snapshot) {
        setSnapshotPlan(plan);
        return;
      }
      setSnapshot({ status: "READING" });
      const result = await api<Snapshot>(path + "/snapshot", signal, {
        grant_generation: plan.grant_generation,
        reviewed_plan_sha256: plan.reviewed_plan_sha256
      }).catch((error: unknown) => {
        if (!signal.aborted) setSnapshot({ status: "UNKNOWN" });
        throw error;
      });
      signal.throwIfAborted();
      setSnapshot(result);
    });
  }

  // Handle failures the same way before and after the read is approved.
  // Busy requests never reached the service. Keep the approved plan for manual continuation.
  function runRead(action: (signal: AbortSignal) => Promise<void>) {
    void run(async (signal) => {
      try {
        await action(signal);
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof Error ? error.message : "";
        if (code === "CUSTOM_CONCURRENCY_LIMIT") {
          setNotice(
            "Слишком много одновременных запросов. Продолжите сверку, когда один из них завершится."
          );
          return;
        }
        setReadPlan(null);
        if (code === "CUSTOM_GRANT_LIMIT") {
          setReadResult({ status: "LIMIT" });
          return;
        }
        const changed = ["401", "403", "404", "409"].includes(code);
        setReadResult({ status: changed ? "REVIEW_CHANGED" : "FAILED" });
      }
    });
  }
  function prepareReadback() {
    runRead(async (signal) => {
      const { grant } = await api<Status>(grantPath, signal);
      if (
        !grant ||
        grant.revision !== proposal.revision ||
        !proposal.readback_operation_id ||
        !grant.operations.includes(proposal.readback_operation_id)
      ) {
        setNotice("Нет доступа к чтению этой записи. Изменение повторно не отправлено.");
        return;
      }
      if (grant.calls_admitted >= grant.max_calls) {
        setReadPlan(null);
        setReadResult({ status: "LIMIT" });
        return;
      }
      const next = await api<Preview>(checkPath + "-preview", signal, {
        grant_generation: grant.generation
      });
      signal.throwIfAborted();
      if (
        !!next.conflict_check !== versionConflict ||
        next.plan.method !== "GET" ||
        next.plan.body !== undefined ||
        !readUrl ||
        next.plan.url !== readUrl ||
        next.request_id !== proposal.proposal_id ||
        next.proposal_generation !== generation ||
        next.grant_generation !== grant.generation ||
        next.variant !== (variant ?? "single")
      ) {
        setNotice("Адрес или вариант изменился. Откройте предложение заново.");
        return;
      }
      if (retryRead) setReadResult(null);
      setReadPlan(next);
    });
  }
  function checkRecord() {
    if (!readPlan || !!readPlan.conflict_check !== versionConflict) return;
    runRead(async (signal) => {
      const checked = await api<Readback>(checkPath, signal, {
        grant_generation: readPlan.grant_generation,
        reviewed_plan_sha256: readPlan.reviewed_plan_sha256
      });
      signal.throwIfAborted();
      setReadResult(checked);
    });
  }
  const terminal = outcome && !["WAITING_CONFIRMATION", "READY"].includes(outcome.status);
  const readSummary = readResult?.receipt?.readback;
  const retryRead = readResult?.status === "FAILED" || readSummary?.state === "unavailable";
  const canCheck =
    proposal.readback_operation_id &&
    readUrl &&
    (versionConflict
      ? chosen?.method === "PUT" || chosen?.method === "PATCH"
      : ["SUCCEEDED", "EXECUTED", "RECOVERY_REQUIRED", "FAILED", "RESERVED"].includes(
          outcome?.status ?? ""
        ));
  const comparison = outcome?.response_comparison;
  const needsVersion = !!snapshot && !snapshot.version_available;
  const canProtect = proposal.readback_operation_id && chosen?.method !== "POST";
  const showIssue = issue && terminal && !["DENIED", "PAUSED"].includes(outcome?.status ?? "");
  const showRecord = hasRecord && ["SUCCEEDED", "EXECUTED"].includes(outcome?.status ?? "");
  const noRecord =
    chosen?.method === "POST" &&
    proposal.readback_operation_id &&
    !readUrl &&
    ["SUCCEEDED", "EXECUTED"].includes(outcome?.status ?? "");
  const showResult = showIssue || showRecord || noRecord;
  return (
    <section className={styles.panel} aria-label="Подтверждённое исполнение предложения">
      <h3>
        {versionConflict
          ? "Конфликт версий"
          : showRecord || noRecord
            ? "Результат операции"
            : showIssue
              ? "Результат операции в " + issue.provider
              : proposal.alternative_plan
                ? "Два варианта изменения"
                : "Передать предложение на исполнение"}
      </h3>
      <dl className={styles.provenance} aria-label="Источник предложения">
        <dt>Проект</dt>
        <dd>
          <bdi>{proposal.project_title || projectId}</bdi>
        </dd>
        <dt>Инициатор</dt>
        <dd>
          {modeLabels[proposal.mode]}
          {proposal.subject_id && (
            <>
              {" "}
              · <bdi>{proposal.subject_id}</bdi>
            </>
          )}
        </dd>
        <dt>Сервис</dt>
        <dd>
          <bdi>{service ?? proposal.connector_id}</bdi>
          {chosen && (
            <>
              {" "}
              · <bdi>{new URL(chosen.url).hostname}</bdi>
            </>
          )}
        </dd>
      </dl>
      {account ? (
        <VerifiedAccount account={account} />
      ) : (
        (preview || outcome) && (
          <p>
            {service
              ? `Аккаунт ${service} не проверен.`
              : "У этого подключения нет подтверждённого аккаунта."}
          </p>
        )
      )}
      {proposal.alternative_plan && proposal.plan && (
        <ProposalComparison
          first={proposal.plan}
          second={proposal.alternative_plan}
          selected={variant}
          disabled={busy}
          locked={locked}
          onSelect={(choice) => {
            setVariant(choice);
            setPreview(null);
            setConsent(false);
            setNotice("");
          }}
        />
      )}
      {!showResult &&
        !versionConflict &&
        (proposal.alternative_plan ? (
          <p>Для отправки нужен доступ к этой операции и подтверждение владельца.</p>
        ) : (
          <p>
            Отдельно выдайте внешний доступ к этой операции. Здесь будет использован исходный ID
            предложения: обновление страницы не создаёт новую внешнюю операцию.
          </p>
        ))}
      {canProtect && !terminal && (!locked || snapshot?.version_available) && (
        <section className={styles.form} aria-label="Защита от перезаписи">
          {snapshot?.version_available ? (
            <>
              <strong role="status">Версия зафиксирована</strong>
              <small>
                Запрос будет отправлен с условием If-Match. Сервис с поддержкой этого условия
                отклонит запись, если данные уже изменились.
              </small>
              {snapshot.before && chosen && (!proposal.alternative_plan || variant) && (
                <CurrentValues plan={chosen} before={snapshot.before} />
              )}
            </>
          ) : snapshot &&
            !["WAITING_CONFIRMATION", "READY", "READING"].includes(snapshot.status) ? (
            <p role="alert">
              {["EXECUTED", "SUCCEEDED"].includes(snapshot.status)
                ? "Сервис не предоставил надёжную версию записи. Изменение заблокировано."
                : "Не удалось подтвердить версию. Обновите предложение и проверьте состояние доступа."}
            </p>
          ) : (
            <>
              {!snapshot && !snapshotPlan && (
                <small>
                  Обычная отправка может перезаписать чужие правки. Можно заранее запросить версию
                  записи.
                </small>
              )}
              {(snapshotPlan || snapshot) && (
                <>
                  <code className={styles.target}>GET {proposal.plan?.url}</code>
                  <small>
                    Отдельное чтение с подтверждением. После запроса подтверждения это поручение
                    можно отправить только с проверкой версии. Если сервис не выдаёт строгий ETag,
                    запись будет заблокирована.
                  </small>
                </>
              )}
              {snapshot?.confirmation_id && (
                <p>
                  Подтвердите чтение в{" "}
                  <Link
                    target="_blank"
                    rel="noopener noreferrer"
                    href={
                      "/control-center?project=" +
                      encodeURIComponent(projectId) +
                      "#confirmation-" +
                      encodeURIComponent(snapshot.confirmation_id)
                    }
                  >
                    центре управления
                  </Link>
                  .
                </p>
              )}
              <button type="button" disabled={busy} onClick={protect}>
                {snapshot
                  ? "Продолжить проверку версии"
                  : snapshotPlan
                    ? "Запросить подтверждение версии"
                    : "Защитить от перезаписи"}
              </button>
              {snapshotPlan && !snapshot && (
                <button type="button" disabled={busy} onClick={() => setSnapshotPlan(null)}>
                  Отмена
                </button>
              )}
            </>
          )}
        </section>
      )}
      {versionConflict && (
        <p role="alert">
          Версия изменилась. Сервис отклонил запись. Повторной отправки не будет.
          {!canCheck && " Проверьте данные в сервисе вручную."}
        </p>
      )}
      {!showResult && !versionConflict && (
        <button
          type="button"
          disabled={
            busy ||
            !!terminal ||
            needsVersion ||
            (!!snapshotPlan && !snapshot) ||
            (!!proposal.alternative_plan && !variant)
          }
          onClick={prepare}
        >
          Проверить внешний план
        </button>
      )}
      {preview && !versionConflict && !showResult && (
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
            {outcome?.status === "WAITING_CONFIRMATION" || outcome?.status === "READY"
              ? "Продолжить после подтверждения"
              : "Запросить подтверждение операции"}
          </button>
        </>
      )}
      {outcome?.status === "WAITING_CONFIRMATION" && (
        <p>
          Ожидается подтверждение в{" "}
          <Link
            href={
              "/control-center?project=" +
              encodeURIComponent(projectId) +
              "#confirmation-" +
              encodeURIComponent(outcome.confirmation_id ?? "")
            }
            target="_blank"
            rel="noopener noreferrer"
          >
            центре управления
          </Link>
          . ID: {outcome.confirmation_id}. После подтверждения вернитесь к этой форме.
        </p>
      )}
      {outcome?.status === "READY" && (
        <p role="status">Владелец подтвердил выбор. Сверьте план перед отправкой.</p>
      )}
      {issue && showIssue && (
        <p role="status">
          {issue.href ? (
            <a href={issue.href} target="_blank" rel="noopener noreferrer">
              Открыть задачу #{issue.number} на GitHub
            </a>
          ) : (
            <>
              Проект GitLab {issue.project} · задача #{issue.number}
            </>
          )}
        </p>
      )}
      {showRecord && <p className={styles.target}>ID записи · {recordId}</p>}
      {noRecord && (
        <p role="alert">
          Нет проверенного номера для сверки. Проверьте запись в сервисе вручную. Повторной отправки
          не будет.
        </p>
      )}
      {!noRecord && outcome?.status === "SUCCEEDED" && !readResult && (
        <p role="status">
          Запрос уже отправлен. Проверьте результат в сервисе. Повторной отправки не будет.
        </p>
      )}
      {!readSummary &&
        ["RESERVED", "FAILED", "RECOVERY_REQUIRED"].includes(outcome?.status ?? "") && (
          <p role="alert">Результат операции неизвестен. Сначала проверьте запись в сервисе.</p>
        )}
      {(outcome?.status === "PAUSED" || outcome?.status === "DENIED") && (
        <p role="status">
          Действие приостановлено. Проверьте прежний выбор и права в центре управления.
        </p>
      )}
      {comparison && !readSummary && (
        <div role="status">
          <strong>
            {
              {
                matching: "Поля в ответе совпали",
                different: "Сервис вернул другие значения",
                partial: "Ответ сервиса совпал с запросом частично",
                unavailable: "Сверить изменения по ответу не удалось"
              }[comparison.state]
            }
          </strong>
          {!!comparison.different?.length && (
            <p>Расхождения по полям {fields(comparison.different)}.</p>
          )}
          {!!comparison.missing?.length && (
            <p>В ответе отсутствуют поля {fields(comparison.missing)}.</p>
          )}
          <p>
            {canCheck
              ? "Сверьте сохранённые поля отдельным запросом. Повторной записи не будет."
              : "Сохранение на стороне сервиса не подтверждено. Проверьте запись в сервисе."}
          </p>
        </div>
      )}
      {canCheck && (
        <section aria-label="Сверка с сервисом" className={styles.form}>
          {!readPlan &&
            (!readResult || ["READY", "WAITING_CONFIRMATION"].includes(readResult.status)) && (
              <button type="button" disabled={busy} onClick={prepareReadback}>
                {readResult
                  ? "Открыть план чтения"
                  : versionConflict
                    ? "Сверить актуальные поля"
                    : "Сверить сохранённые поля"}
              </button>
            )}
          {readPlan && (
            <>
              <strong>Проверка без повторной записи</strong>
              <code className={styles.target}>GET {readPlan.plan.url}</code>
              {(!readResult || ["READY", "WAITING_CONFIRMATION"].includes(readResult.status)) && (
                <button type="button" disabled={busy} onClick={checkRecord}>
                  {readResult ? "Продолжить сверку" : "Запросить подтверждение чтения"}
                </button>
              )}
            </>
          )}
          {readResult?.status === "READY" && (
            <p role="status">Чтение подтверждено. Проверьте адрес перед продолжением.</p>
          )}
          {readResult?.status === "WAITING_CONFIRMATION" && (
            <p>
              Подтвердите чтение в{" "}
              <Link
                href={
                  "/control-center?project=" +
                  encodeURIComponent(projectId) +
                  "#confirmation-" +
                  encodeURIComponent(readResult.confirmation_id ?? "")
                }
                target="_blank"
                rel="noopener noreferrer"
              >
                центре управления
              </Link>
              . Номер запроса {readResult.confirmation_id}.
            </p>
          )}
          {readSummary ? (
            <div role="status">
              {readResult?.replayed && (
                <p>Показана последняя сверка. Новый запрос не отправлялся.</p>
              )}
              <strong>
                {
                  {
                    matching: versionConflict
                      ? "На момент сверки поля уже совпадали с предложением. Отклонённая запись не применялась."
                      : "Все поля совпадают с записью в сервисе",
                    different: "Значения в сервисе отличаются",
                    partial: versionConflict
                      ? "Сервис вернул только часть полей для сравнения"
                      : "Запись подтверждена частично",
                    unavailable: readSummary.identity_unconfirmed
                      ? "Не удалось подтвердить ID записи. Поля не сравнивались."
                      : "Сервис не вернул данные для сравнения"
                  }[readSummary.state]
                }
              </strong>
              {!!readSummary.different && (
                <p>
                  Различаются поля —{" "}
                  {fields(readResult?.response_comparison?.different) ?? readSummary.different}.
                </p>
              )}
              {!!readSummary.missing && (
                <p>
                  Отсутствуют поля —{" "}
                  {fields(readResult?.response_comparison?.missing) ?? readSummary.missing}.
                </p>
              )}
            </div>
          ) : (
            readResult &&
            !["READY", "WAITING_CONFIRMATION"].includes(readResult.status) && (
              <p role="status">
                {readResult.status === "REVIEW_CHANGED"
                  ? "Состояние операции или доступ изменились. Закройте и заново откройте предложение. Повторной записи не было."
                  : readResult.status === "LIMIT"
                    ? "Лимит запросов подключения исчерпан. Сверка не запущена."
                    : "Не удалось прочитать запись. Изменение повторно не отправлено."}
              </p>
            )
          )}
          {versionConflict &&
            readResult?.status === "EXECUTED" &&
            readSummary &&
            /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(proposal.proposal_id) &&
            [readSummary.different, readSummary.missing].every(
              (count) => Number.isSafeInteger(count) && count >= 0
            ) &&
            (readSummary.state === "different" || readSummary.state === "partial") && (
              <ConflictHandoff
                proposalId={proposal.proposal_id}
                variant={variant}
                different={readSummary.different}
                missing={readSummary.missing}
              />
            )}
          {retryRead && (
            <button type="button" disabled={busy} onClick={prepareReadback}>
              Повторить только чтение
            </button>
          )}
        </section>
      )}
      {outcome &&
        terminal &&
        outcome.status !== "SUCCEEDED" &&
        !versionConflict &&
        !issue &&
        !showResult && (
          <details open={!proposal.alternative_plan}>
            <summary>Данные операции</summary>
            <pre>{JSON.stringify(outcome, null, 2)}</pre>
          </details>
        )}
      <p role="status">{notice}</p>
    </section>
  );
}
