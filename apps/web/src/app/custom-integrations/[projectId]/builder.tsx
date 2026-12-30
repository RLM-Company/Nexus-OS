"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { QuickStart } from "./quick-start";
import type { Template } from "./quick-api";
import styles from "./builder.module.css";
import { PublicationPreview } from "./publication";
import { ModeProposals } from "./mode-proposals";
import { ConnectorGrant } from "./execution";
import { RecordReadbackEditor } from "./record-readback";
import { recordMapping, type RecordMapping } from "@cosmora/core/integrations-browser";
import { Compatibility, saveBlocker, type Draft, type Preview } from "./compatibility";
import { RevisionChanges } from "./revision-changes";
import { OrderInboxPanel } from "./order-inbox";

type Item = {
  connector_id: string;
  revision: number;
  state: "draft" | "revoked";
  draft_sha256: string;
};
type Saved = { revision: number; state: string; draft: Draft };
type CatalogEntry = {
  id: string;
  version: number;
  title: string;
  summary: string;
  connector_id: string;
  base_url: string;
  operation_count: number;
  package_sha256: string;
};
type Catalog = { available: boolean; catalog_sha256?: string; items: CatalogEntry[] };

async function json<T>(
  url: string,
  signal: AbortSignal,
  method = "GET",
  data?: unknown
): Promise<T> {
  const response = await fetch(url, {
    method,
    cache: "no-store",
    signal,
    ...(data === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) })
  });
  if (!response.ok) throw Error(String(response.status));
  return (await response.json()) as T;
}

export function ConnectorBuilder({
  projectId,
  initialGitLab = false
}: {
  projectId: string;
  initialGitLab?: boolean;
}) {
  const path = "/api/v1/projects/" + encodeURIComponent(projectId) + "/integrations/custom";
  const [items, setItems] = useState<Item[] | null>(null);
  const [http, setHttp] = useState<boolean | null>(null);
  const [ordersEnabled, setOrdersEnabled] = useState(false);
  const [available, setAvailable] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogQuery, setCatalogQuery] = useState("");
  const catalogPath = path.replace(/custom$/u, "custom-catalog");
  const [mode, setMode] = useState<"import" | "ai" | "portable">("import");
  const [id, setId] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [source, setSource] = useState("");
  const [auth, setAuth] = useState("unknown");
  const [header, setHeader] = useState("");
  const [consent, setConsent] = useState(false);
  const [editingRecord, setEditingRecord] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = useRef<AbortController | null>(null);
  const alive = useRef(false);

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    void json<{ items: Item[] }>(path, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setItems(value.items);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setMessage("Библиотека недоступна. Проверьте проект и права доступа.");
      });
    void json<{ wiring?: { http?: boolean; order_inbox?: boolean } }>(
      "/api/v1/integrations/custom-readiness",
      controller.signal
    )
      .then((result) => {
        if (!controller.signal.aborted) setOrdersEnabled(result.wiring?.order_inbox === true);
        if (!controller.signal.aborted && typeof result.wiring?.http === "boolean")
          setHttp(result.wiring.http);
      })
      .catch(() => undefined);
    const query = new URLSearchParams(window.location.search);
    const returnedConnector = query.get("connector");
    const oauthResult = query.get("custom_oauth");
    if (
      oauthResult &&
      returnedConnector &&
      /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(returnedConnector)
    ) {
      void json<Saved>(path + "/" + encodeURIComponent(returnedConnector), controller.signal)
        .then((value) => {
          if (!controller.signal.aborted) {
            setSaved(value);
            setMessage(
              oauthResult === "connected"
                ? "OAuth завершён. Проверьте состояние ограниченного доступа."
                : "OAuth отменён."
            );
          }
        })
        .catch(() => undefined);
    }
    void json<Catalog>(catalogPath, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setCatalog(value);
      })
      .catch(() => undefined);
    void json<{ available: boolean }>(path + "/builder", controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setAvailable(value.available);
      })
      .catch(() => undefined);
    return () => {
      alive.current = false;
      controller.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [path, catalogPath]);

  function invalidate() {
    setEditingRecord(null);
    setPreview(null);
    setReviewed(false);
    setConsent(false);
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setMessage("");
    try {
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted && alive.current)
        setMessage(
          error instanceof Error && error.message === "409"
            ? "Версия или состояние изменились. Обновите список и проверьте черновик заново."
            : "Действие не завершено. Проверьте параметры, права и состояние сервиса. Автоматического повтора нет."
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (alive.current) setBusy(false);
      }
    }
  }

  async function refresh(signal: AbortSignal) {
    const list = await json<{ items: Item[] }>(path, signal);
    signal.throwIfAborted();
    setItems(list.items);
  }

  async function showPreview(result: Preview, signal: AbortSignal) {
    let previous: Draft | null = null;
    if (result.expectedRevision > 0) {
      const current = await json<Saved>(
        path + "/" + encodeURIComponent(result.draft.connector_id),
        signal
      ).catch(() => null);
      if (
        current?.revision === result.expectedRevision &&
        current.draft?.connector_id === result.draft.connector_id
      )
        previous = current.draft;
    }
    signal.throwIfAborted();
    setReviewed(false);
    setEditingRecord(null);
    const compared = { ...result, previous };
    setPreview(compared);
    return compared;
  }

  function prepare() {
    if (!items) return;
    setEditingRecord(null);
    setPreview(null);
    setReviewed(false);
    if (mode === "ai") setConsent(false);
    const expectedRevision = items.find((item) => item.connector_id === id)?.revision ?? 0;
    void run(async (signal) => {
      let result: Preview;
      if (mode === "ai") {
        const response = await json<{
          draft: Draft;
          document: string;
          evidence: Preview["evidence"];
        }>(path + "/builder", signal, "POST", {
          connector_id: id,
          base_url: baseUrl,
          documentation: source,
          auth: auth === "api_key" ? { kind: auth, name: header } : { kind: auth },
          consent: true,
          public_documentation_only: true
        });
        result = { ...response, expectedRevision };
      } else if (mode === "portable") {
        const response = await json<{ draft: Draft; document: string; publisher_verified: false }>(
          path + "/portable-preview",
          signal,
          "POST",
          { package_json: source }
        );
        result = {
          draft: response.draft,
          document: response.document,
          evidence: [],
          expectedRevision:
            items.find((item) => item.connector_id === response.draft.connector_id)?.revision ?? 0
        };
      } else {
        const draft = await json<Draft>(path + "/preview", signal, "POST", {
          connector_id: id,
          base_url: baseUrl,
          document: source
        });
        result = { draft, document: source, expectedRevision, evidence: [] };
      }
      signal.throwIfAborted();
      await showPreview(result, signal);
    });
  }

  function quickPreview(template: Template) {
    if (!items) return;
    invalidate();
    void run(async (signal) => {
      const draft = await json<Draft>(path + "/preview", signal, "POST", {
        connector_id: template.connectorId,
        base_url: template.baseUrl,
        document: template.document
      });
      signal.throwIfAborted();
      setMode("import");
      setId(template.connectorId);
      setBaseUrl(template.baseUrl);
      setSource(template.document);
      const rev = items.find((item) => item.connector_id === template.connectorId)?.revision ?? 0;
      const result = {
        draft,
        document: template.document,
        expectedRevision: rev,
        evidence: [],
        quick: true
      };
      const compared = await showPreview(result, signal);
      if (!saveBlocker(compared, true))
        setMessage(
          rev
            ? "Такое имя уже используется. Сохранение заменит версию и отзовёт прежний доступ."
            : "Действия готовы к проверке."
        );
      requestAnimationFrame(() =>
        document.getElementById("action-preview")?.scrollIntoView({ block: "start" })
      );
    });
  }
  function selectCatalog(entry: CatalogEntry) {
    if (!items || !catalog?.catalog_sha256) return;
    const digest = catalog.catalog_sha256;
    invalidate();
    void run(async (signal) => {
      const result = await json<{ draft: Draft; document: string }>(
        catalogPath + "/preview",
        signal,
        "POST",
        {
          id: entry.id,
          version: entry.version,
          catalog_sha256: digest,
          package_sha256: entry.package_sha256
        }
      );
      signal.throwIfAborted();
      setMode("portable");
      setSource("");
      await showPreview(
        {
          ...result,
          evidence: [],
          expectedRevision:
            items.find((item) => item.connector_id === result.draft.connector_id)?.revision ?? 0
        },
        signal
      );
      setMessage(
        "Пакет из каталога подготовлен к проверке. Подключение и выдача доступа не выполнены."
      );
    });
  }

  const blocker = preview ? saveBlocker(preview, mode === "import") : "";
  const reviewOnly = preview?.draft.operations.some((operation) => !operation.exact_auth);

  function updateReadback(op: Draft["operations"][number], mapping?: RecordMapping) {
    if (!preview || mode !== "import" || editingRecord !== op.id || blocker) return;
    void run(async (signal) => {
      const spec = JSON.parse(preview.document) as {
        paths: Record<string, { post?: Record<string, unknown> }>;
      };
      const post = spec.paths[op.path]?.post;
      if (!post || op.method !== "POST") throw Error("missing post");
      if (mapping) post["x-kosmora-readback"] = mapping;
      else delete post["x-kosmora-readback"];
      const document = JSON.stringify(spec);
      const draft = await json<Draft>(path + "/preview", signal, "POST", {
        connector_id: preview.draft.connector_id,
        base_url: preview.draft.base_url,
        document
      });
      signal.throwIfAborted();
      const verified = draft.operations.find((item) => item.id === op.id);
      if (
        !verified ||
        !draft.record_readers?.some((pair) => pair.operation_id === op.id) ||
        JSON.stringify(recordMapping(verified.record_readback)) !==
          JSON.stringify(recordMapping(mapping))
      )
        throw Error("unverified mapping");
      await showPreview({ ...preview, draft, document }, signal);
      setSource(document);
      setMessage("Схема проверена. Проверьте изменения и подтвердите сохранение черновика.");
    });
  }

  function save() {
    if (!preview || !reviewed || blocker || editingRecord) return;
    void run(async (signal) => {
      const result = await json<Saved>(
        path + "/" + encodeURIComponent(preview.draft.connector_id),
        signal,
        "PUT",
        {
          expected_revision: preview.expectedRevision,
          reviewed_draft_sha256: preview.draft.draft_sha256,
          base_url: preview.draft.base_url,
          document: preview.document
        }
      );
      signal.throwIfAborted();
      setSaved(result);
      setPreview(null);
      setReviewed(false);
      setMessage("Черновик сохранён. Выполнение внешних запросов не включено.");
      await refresh(signal);
    });
  }

  const canPrepare =
    !busy &&
    !!items &&
    (mode === "portable" ||
      (/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(id) && baseUrl.startsWith("https://"))) &&
    source.trim().length > 0 &&
    (mode !== "ai" || (available && consent && (auth !== "api_key" || header.trim().length > 0)));

  return (
    <main className={styles.workspace}>
      <Link href={"/?surface=apps#integration_project=" + encodeURIComponent(projectId)}>
        ← К интеграциям проекта
      </Link>
      <h1>Конструктор интеграций</h1>
      <p>
        Создайте проверяемый черновик из документации API. Никаких внешних запросов, сохранения
        ключей или активации при импорте.
      </p>
      <div role="status" aria-live="polite">
        {message}
      </div>
      {http === false && (
        <p>
          Доступны подготовка и сохранение действий. Внешние вызовы из конструктора отключены на
          сервере.
        </p>
      )}
      <QuickStart
        initialGitLab={initialGitLab}
        busy={busy || !items}
        preview={quickPreview}
        reset={invalidate}
      />
      <section className={styles.panel} aria-label="Каталог интеграций">
        <h2>Каталог интеграций</h2>
        <p>
          Общий каталог опубликованных оператором пакетов. Перед сохранением проверьте операции и
          адрес. Публикация не подтверждает личность стороннего автора и не выдаёт доступ.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(async (signal) => {
              const value = await json<Catalog>(catalogPath, signal);
              signal.throwIfAborted();
              setCatalog(value);
            })
          }
        >
          Обновить каталог
        </button>
        {!catalog?.available ? (
          <p>Каталог ещё не опубликован.</p>
        ) : (
          <>
            <label>
              Поиск в каталоге
              <input
                value={catalogQuery}
                maxLength={100}
                onChange={(event) => setCatalogQuery(event.target.value)}
              />
            </label>
            {catalog.items
              .filter((entry) =>
                (entry.title + " " + entry.summary + " " + entry.connector_id)
                  .toLowerCase()
                  .includes(catalogQuery.trim().toLowerCase())
              )
              .map((entry) => (
                <article key={entry.id} className={styles.panel}>
                  <strong>
                    {entry.title} · v{entry.version}
                  </strong>
                  <p>{entry.summary}</p>
                  <p>
                    {entry.base_url} · операций: {entry.operation_count}
                  </p>
                  <button
                    type="button"
                    disabled={busy || !items}
                    onClick={() => selectCatalog(entry)}
                  >
                    Проверить пакет из каталога
                  </button>
                </article>
              ))}
          </>
        )}
      </section>
      <section className={styles.panel} aria-label="Новый коннектор">
        <h2>Новый коннектор или ревизия</h2>
        <fieldset disabled={busy} className={styles.form}>
          {mode !== "portable" && (
            <>
              <label>
                Идентификатор{" "}
                <input
                  value={id}
                  maxLength={64}
                  onChange={(event) => {
                    setId(event.target.value);
                    invalidate();
                  }}
                  placeholder="my-crm"
                />
              </label>
              <label>
                Базовый HTTPS URL{" "}
                <input
                  value={baseUrl}
                  maxLength={512}
                  onChange={(event) => {
                    setBaseUrl(event.target.value);
                    invalidate();
                  }}
                  placeholder="https://api.example.com/v1"
                />
              </label>
            </>
          )}
          <label>
            Источник
            <select
              value={mode}
              onChange={(event) => {
                setMode(
                  event.target.value === "ai"
                    ? "ai"
                    : event.target.value === "portable"
                      ? "portable"
                      : "import"
                );
                setSource("");
                invalidate();
              }}
            >
              <option value="import">OpenAPI / Swagger (JSON)</option>
              <option value="portable">Пакет Kosmora (JSON)</option>
              <option value="ai">ИИ: текст публичной документации</option>
            </select>
          </label>
          {mode !== "ai" && (
            <label>
              Файл спецификации
              <input
                type="file"
                accept=".json,application/json"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (!file) return;
                  invalidate();
                  setSource("");
                  if (file.size > (mode === "portable" ? 512000 : 256000)) {
                    setMessage("Превышен допустимый размер файла.");
                    return;
                  }
                  void run(async (signal) => {
                    const value = await file.text();
                    signal.throwIfAborted();
                    setSource(value);
                  });
                }}
              />
            </label>
          )}
          <label>
            {mode === "ai"
              ? "Публичная документация"
              : mode === "portable"
                ? "JSON пакета"
                : "JSON спецификации"}
            <textarea
              rows={9}
              value={source}
              maxLength={mode === "ai" ? 24000 : mode === "portable" ? 512000 : 256000}
              onChange={(event) => {
                setSource(event.target.value);
                invalidate();
              }}
            />
          </label>
          {mode === "ai" && (
            <>
              <label>
                Авторизация (не секрет)
                <select
                  value={auth}
                  onChange={(event) => {
                    setAuth(event.target.value);
                    invalidate();
                  }}
                >
                  <option value="unknown">Не определена — только просмотр</option>
                  <option value="none">Не требуется</option>
                  <option value="bearer">Bearer</option>
                  <option value="api_key">API Key в заголовке</option>
                </select>
              </label>
              {auth === "api_key" && (
                <label>
                  Имя заголовка{" "}
                  <input
                    value={header}
                    maxLength={64}
                    onChange={(event) => {
                      setHeader(event.target.value);
                      invalidate();
                    }}
                  />
                </label>
              )}
              <p>
                {available
                  ? "Модель получает только введённую документацию; запрос учитывается в лимите."
                  : "ИИ-конструктор не включён или недоступен по политике проекта."}
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(event) => setConsent(event.target.checked)}
                />{" "}
                Документация публичная, без ключей и личных данных. Разрешаю один запрос к модели.
              </label>
            </>
          )}
        </fieldset>
        <button type="button" disabled={!canPrepare} onClick={prepare}>
          {mode === "ai"
            ? "Подготовить черновик с ИИ"
            : mode === "portable"
              ? "Проверить пакет"
              : "Проверить спецификацию"}
        </button>
        {busy && (
          <button
            type="button"
            onClick={() => {
              active.current?.abort();
              setMessage(
                "Запрос отменён локально. Если он уже отправлен, расход может быть учтён."
              );
            }}
          >
            Отменить ожидание
          </button>
        )}
      </section>
      {preview && (
        <section
          id="action-preview"
          className={styles.panel + " " + styles.preview}
          aria-label="Предпросмотр"
        >
          <h2>Предпросмотр — {preview.draft.connector_id}</h2>
          {mode === "portable" && (
            <p>
              Контрольная сумма пакета не подтверждает личность автора. Проверьте происхождение,
              адрес и операции самостоятельно.
            </p>
          )}
          <p>
            {preview.draft.base_url} ·{" "}
            <span className={styles.operationCount}>
              Всего операций — {preview.draft.operations.length + preview.draft.skipped.length}
            </span>
          </p>
          {blocker ? (
            <p role="alert">{blocker}</p>
          ) : (
            <p role="status">
              Версия для сохранения: {preview.expectedRevision + 1}. Доступ не предоставлен.
              Проверьте поля и авторизацию по оригиналу.
            </p>
          )}
          <RevisionChanges preview={preview} />
          {ordersEnabled &&
            preview.previous &&
            preview.previous.draft_sha256 !== preview.draft.draft_sha256 && (
              <p>
                Если для этой версии открыт приём заказов, перед заменой скачайте файлы. Смена
                версии удалит канал и его содержимое.
              </p>
            )}
          <Compatibility draft={preview.draft} evidence={preview.evidence} />
          {mode === "import" && !blocker && (
            <RecordReadbackEditor
              draft={preview.draft}
              busy={busy}
              editing={editingRecord}
              select={(id) => {
                setReviewed(false);
                setEditingRecord(id);
              }}
              apply={updateReadback}
            />
          )}
          <label>
            <input
              type="checkbox"
              checked={reviewed}
              disabled={busy || !!blocker || !!editingRecord}
              onChange={(event) => setReviewed(event.target.checked)}
            />{" "}
            {reviewOnly
              ? "Проверил операции и адрес. Понимаю, что операции с пометкой «Только просмотр» нельзя вызвать."
              : "Проверил операции и адрес. Сохраняю только черновик."}
          </label>
          <button
            type="button"
            disabled={busy || !reviewed || !!blocker || !!editingRecord}
            onClick={save}
          >
            Сохранить черновик
          </button>
        </section>
      )}
      <section className={styles.panel} aria-label="Библиотека интеграций">
        <h2>Библиотека</h2>
        <button type="button" disabled={busy} onClick={() => void run(refresh)}>
          Обновить
        </button>
        {items?.length === 0 && <p>Пока нет черновиков.</p>}
        {items?.map((item) => (
          <div key={item.connector_id} className={styles.row}>
            <span>
              {item.connector_id} · v{item.revision} ·{" "}
              {item.state === "revoked" ? "отозван" : "черновик"}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async (signal) => {
                  const result = await json<Saved>(
                    path + "/" + encodeURIComponent(item.connector_id),
                    signal
                  );
                  signal.throwIfAborted();
                  setSaved(result);
                })
              }
            >
              Открыть
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (
                  !window.confirm(
                    "Экспортировать описание адресов и операций без ключей? Проверьте, что описание не содержит приватных данных."
                  )
                )
                  return;
                void run(async (signal) => {
                  const value = await json<unknown>(
                    path +
                      "/" +
                      encodeURIComponent(item.connector_id) +
                      "/portable?revision=" +
                      String(item.revision),
                    signal
                  );
                  signal.throwIfAborted();
                  const href = URL.createObjectURL(
                    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" })
                  );
                  const link = document.createElement("a");
                  link.href = href;
                  link.download = item.connector_id + ".kosmora.json";
                  try {
                    link.click();
                  } finally {
                    setTimeout(() => URL.revokeObjectURL(href), 1000);
                  }
                });
              }}
            >
              Экспорт пакета
            </button>
            <button
              type="button"
              disabled={busy || item.state === "revoked"}
              onClick={() => {
                if (
                  !window.confirm(
                    "Отозвать черновик и связанный доступ? Если подключён канал заказов, его файлы будут удалены."
                  )
                )
                  return;
                void run(async (signal) => {
                  await json(
                    path + "/" + encodeURIComponent(item.connector_id) + "/revoke",
                    signal,
                    "POST",
                    { expected_revision: item.revision }
                  );
                  signal.throwIfAborted();
                  setSaved(null);
                  await refresh(signal);
                });
              }}
            >
              Отозвать
            </button>
          </div>
        ))}
        {saved && (
          <details open>
            <summary>
              {saved.draft.connector_id} · ревизия {saved.revision}
            </summary>
            <pre>{JSON.stringify(saved.draft, null, 2)}</pre>
          </details>
        )}
      </section>
      {ordersEnabled && saved?.state === "draft" && (
        <OrderInboxPanel
          key={projectId + ":" + saved.draft.connector_id + ":" + String(saved.revision)}
          projectId={projectId}
          draft={saved.draft}
          revision={saved.revision}
        />
      )}
      {saved && http !== false && (
        <ConnectorGrant
          key={saved.draft.connector_id + ":" + String(saved.revision) + ":" + saved.state}
          projectId={projectId}
          saved={saved}
        />
      )}
      {saved?.state === "draft" && (
        <PublicationPreview
          key={saved.draft.connector_id + ":" + String(saved.revision)}
          projectId={projectId}
          revision={saved.revision}
          draft={saved.draft}
        />
      )}
      <ModeProposals
        key={JSON.stringify([projectId, saved?.draft.connector_id, saved?.revision, saved?.state])}
        projectId={projectId}
        saved={saved}
      />
    </main>
  );
}
