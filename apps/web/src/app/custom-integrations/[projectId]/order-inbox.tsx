"use client";
import { useEffect, useRef, useState } from "react";
import {
  orderCsv,
  parseOrder,
  reviewStock,
  type ParsedOrder
} from "@cosmora/core/integrations-browser";
import { OrderReviewPanel } from "./order-review";
import { orderMoney } from "../../order-money";
import type { OrderHandoff } from "./order-stars";
import type { Draft } from "./compatibility";
import { verifiedOrder, type ReadyFile } from "./order-download";
import styles from "./builder.module.css";

type FileEntry = ReadyFile & {
  stars_mission_id?: string | null;
  stars_fallback?: "too_long" | "unavailable" | null;
  received: number;
  order_id: string | null;
  line_count: number | null;
  total_kopecks: number | null;
};
type Feed = {
  feed_id: string;
  revision: number;
  expires_at: number;
  stars_automation?: { enabled: boolean; version: number };
  expired: boolean;
  stopped: boolean;
};
type Inbox = { feed: Feed | null; files: FileEntry[]; stars_available?: boolean };
async function call<T>(
  path: string,
  signal: AbortSignal,
  method = "GET",
  body?: unknown
): Promise<T> {
  const response = await fetch(path, {
    method,
    signal,
    redirect: "error",
    cache: "no-store",
    headers: {
      ...(method !== "GET" ? { "x-kosmora-integration-consent": "explicit" } : {}),
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  if (!response.ok) throw Error(String(response.status));
  const value = (await response.json()) as T;
  signal.throwIfAborted();
  return value;
}
function Secret({ secret, clear }: { secret: string; clear: () => void }) {
  const [reveal, setReveal] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <div className={styles.picker}>
      <label>
        Ключ магазина
        <input
          type={reveal ? "text" : "password"}
          autoComplete="off"
          readOnly
          value={secret}
          spellCheck={false}
        />
      </label>
      <p>
        Скопируйте ключ на стороне магазина. Через минуту он исчезнет. Если потеряете ключ,
        потребуется новый канал.
      </p>
      <div className={styles.orderActions}>
        <button type="button" onClick={() => setReveal(!reveal)}>
          {reveal ? "Скрыть" : "Показать"}
        </button>
        <button
          type="button"
          onClick={() => {
            const manual = () => setMessage("Откройте и скопируйте ключ вручную.");
            if (!navigator.clipboard) return manual();
            void navigator.clipboard
              .writeText(secret)
              .then(() => setMessage("Ключ скопирован."), manual);
          }}
        >
          Скопировать ключ
        </button>
        <button type="button" onClick={clear}>
          Ключ сохранён
        </button>
      </div>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
export function OrderInboxPanel({
  projectId,
  draft,
  revision
}: {
  projectId: string;
  draft: Draft;
  revision: number;
}) {
  const base =
    "/api/v1/projects/" +
    encodeURIComponent(projectId) +
    "/integrations/custom/" +
    encodeURIComponent(draft.connector_id) +
    "/order-inbox";
  const list = base + "?revision=" + revision;
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [credential, setCredential] = useState<{ feed_id: string; secret: string } | null>(null);
  const [opened, setOpened] = useState<{ fileId: string; sha: string; order: ParsedOrder } | null>(
    null
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);
  const active = useRef<AbortController | null>(null);
  const feed = inbox?.feed;
  const automation = feed?.stars_automation;
  const [approval, setApproval] = useState<string | null>(null);
  const choice = feed && automation ? feed.feed_id + "/" + automation.version : null;
  const receiver = feed
    ? window.location.origin + "/api/v1/integrations/order-events/" + feed.feed_id
    : "";
  const reload = async (signal: AbortSignal) => {
    const state = await call<Inbox>(list, signal);
    setOpened(null);
    setInbox(state);
    setCredential((prev) => (prev?.feed_id === state.feed?.feed_id ? prev : null));
  };
  useEffect(() => {
    const controller = new AbortController();
    const hide = () => {
      active.current?.abort();
      setBusy(false);
      setOpened(null);
    };
    window.addEventListener("pagehide", hide);
    void call<Inbox>(list, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setInbox(result);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Для доступа к входящим заказам войдите с MFA и обновите список.");
      });
    return () => {
      window.removeEventListener("pagehide", hide);
      controller.abort();
      active.current?.abort();
    };
  }, [list]);
  useEffect(() => {
    if (!credential) return;
    const timer = setTimeout(() => setCredential(null), 60000);
    const hide = () => setCredential(null);
    window.addEventListener("pagehide", hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", hide);
    };
  }, [credential]);
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    setChecked(false);
    setApproval(null);
    try {
      await action(controller.signal);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setOpened(null);
      const status = cause instanceof Error ? cause.message : "";
      if (status === "401" || status === "403" || status === "404") {
        setCredential(null);
        setInbox(null);
      }
      setError(
        status === "401" || status === "403"
          ? "Проверьте вход с MFA и обновите список."
          : status === "422" || status === "400"
            ? "Заказ или остатки не прошли проверку. Обновите список и проверьте исходные данные."
            : ["ORDER_DOWNLOAD", "ORDER_FORMAT", "ORDER_JSON_INVALID"].includes(status)
              ? "Файл не прошёл проверку источника, размера, типа или контрольной суммы. Скачивание отменено."
              : status === "409" || status === "404"
                ? "Подключение изменилось или приём остановлен. Обновите список."
                : "Не удалось подтвердить результат. Обновите список перед следующим действием."
      );
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function enable() {
    if (!checked || !inbox || feed) return;
    void run(async (signal) => {
      // If the creation response is lost, require a read before offering another write.
      setInbox(null);
      const created = await call<Feed & { secret: string }>(base, signal, "POST", {
        revision,
        draft_sha256: draft.draft_sha256
      });
      setInbox({
        ...(inbox.stars_available ? { stars_available: true } : {}),
        feed: {
          ...(inbox.stars_available ? { stars_automation: { enabled: false, version: 0 } } : {}),
          feed_id: created.feed_id,
          revision,
          expires_at: created.expires_at,
          expired: false,
          stopped: false
        },
        files: []
      });
      setCredential({ feed_id: created.feed_id, secret: created.secret });
    });
  }

  function changeAutomation() {
    if (
      !feed ||
      !automation ||
      !inbox?.stars_available ||
      (!automation.enabled && (!choice || approval !== choice))
    )
      return;
    void run(async (signal) => {
      // A lost response must be reconciled by reading before another decision.
      setInbox(null);
      try {
        await call(base + "/" + feed.feed_id + "/stars-automation", signal, "POST", {
          revision,
          draft_sha256: draft.draft_sha256,
          enabled: !automation.enabled,
          expected_version: automation.version
        });
      } catch {
        if (signal.aborted) return;
        setError("Изменение не подтверждено. Обновите заказы и проверьте состояние автоматизации.");
        return;
      }
      await reload(signal);
    });
  }

  function starsHandoff(file: FileEntry): OrderHandoff | undefined {
    if (
      !inbox?.stars_available ||
      !feed ||
      feed.stopped ||
      feed.expired ||
      feed.feed_id !== file.feed_id ||
      file.state !== "ready"
    )
      return;
    const endpoint =
      base + "/" + feed.feed_id + "/files/" + encodeURIComponent(file.file_id) + "/stars";
    return (action, stock, brief, resolve) => {
      void run(async (signal) => {
        const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(brief));
        signal.throwIfAborted();
        const reviewed_brief_sha256 = Array.from(new Uint8Array(bytes), (n) =>
          n.toString(16).padStart(2, "0")
        ).join("");
        try {
          const reply = await call<{
            mission_id: string | null;
            team_scope: string;
            created: boolean;
          }>(endpoint, signal, "POST", {
            action,
            revision,
            draft_sha256: draft.draft_sha256,
            file_sha256: file.sha256,
            stock,
            reviewed_brief_sha256
          });
          if (
            reply.team_scope !== projectId ||
            typeof reply.created !== "boolean" ||
            (action === "lookup" && reply.created)
          )
            throw Error("UNCONFIRMED");
          if (action === "lookup" && reply.mission_id === null)
            return resolve({ status: "missing" });
          if (
            typeof reply.mission_id !== "string" ||
            !/^mission-order-[a-f0-9]{64}$/u.test(reply.mission_id)
          )
            throw Error("UNCONFIRMED");
          resolve({ status: "saved", mission: reply.mission_id, created: reply.created });
        } catch (error) {
          if (signal.aborted) return;
          if (
            error instanceof Error &&
            ["400", "401", "403", "404", "409", "422"].includes(error.message)
          )
            throw error;
          resolve({ status: "unknown" });
        }
      });
    };
  }

  function access(file: FileEntry, action: "json" | "open" | "csv", snapshot = "") {
    if (!feed || feed.feed_id !== file.feed_id || file.state !== "ready") return;
    if (action === "open") setOpened(null);
    void run(async (signal) => {
      // Re-read even on export. A previous preview is not permission to download after revocation.
      const response = await fetch(
        base + "/" + feed.feed_id + "/files/" + encodeURIComponent(file.file_id),
        { signal, cache: "no-store", redirect: "error" }
      );
      if ([401, 403, 404, 409].includes(response.status)) throw Error(String(response.status));
      const data = await verifiedOrder(response, draft.base_url, file);
      const bytes = new Uint8Array(await data.arrayBuffer());
      signal.throwIfAborted();
      const order = parseOrder(bytes);
      if (
        order.order_id !== file.order_id ||
        order.total_kopecks !== file.total_kopecks ||
        order.line_count !== file.line_count
      )
        throw Error("ORDER_DOWNLOAD");
      if (action === "open") {
        setOpened({ fileId: file.file_id, sha: file.sha256, order });
        return;
      }
      const link = document.createElement("a");
      const csv = action === "csv";
      const output = csv
        ? new Blob(["\uFEFF", orderCsv(order, reviewStock(order, snapshot))], {
            type: "text/csv;charset=utf-8"
          })
        : data;
      link.href = URL.createObjectURL(output);
      link.download = "order-" + file.file_id + (csv ? ".csv" : ".json");
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      setNotice("Источник, размер, тип и SHA-256 совпали. Файл передан браузеру.");
    });
  }
  return (
    <section className={styles.panel + " " + styles.orderPanel} aria-label="Входящие заказы">
      <h2>Входящие заказы</h2>
      <p>Магазин · {draft.base_url}</p>
      {inbox && !feed && (
        <>
          <p>
            Принимайте подписанные файлы JSON до 256 КиБ. Магазин сможет передавать заказы в этот
            проект в течение суток. Доступа к другим данным он не получит.
          </p>
          <label>
            <input
              type="checkbox"
              checked={checked}
              disabled={busy}
              onChange={(e) => setChecked(e.target.checked)}
            />
            Разрешаю приём заказов на 24 часа
          </label>
          <button
            type="button"
            className={styles.primary}
            onClick={enable}
            disabled={busy || !checked}
          >
            Создать канал
          </button>
        </>
      )}
      {inbox && feed && (
        <>
          <p>
            {feed.expired
              ? "Время приёма истекло."
              : feed.stopped
                ? "Приём приостановлен."
                : "Приём до " + new Date(feed.expires_at).toLocaleString("ru-RU")}
          </p>
          <details open={!!credential}>
            <summary>Адрес для магазина</summary>
            <code>{receiver}</code>
          </details>
          {credential && credential.feed_id === feed.feed_id && (
            <Secret secret={credential.secret} clear={() => setCredential(null)} />
          )}
          {inbox.stars_available && automation && (
            <section className={styles.picker} aria-label="Автоматизация Stars">
              <strong>Черновики Stars · {automation.enabled ? "включены" : "выключены"}</strong>
              <p>
                Для каждого нового заказа Stars подготовит сверку. Остатки останутся неизвестными до
                ввода вручную. Запуск команды требует отдельного подтверждения.
              </p>
              {!automation.enabled && !feed.expired && !feed.stopped && (
                <label>
                  <input
                    type="checkbox"
                    checked={!!choice && approval === choice}
                    disabled={busy}
                    onChange={(event) => setApproval(event.target.checked ? choice : null)}
                  />
                  Разрешаю сохранять новые заказы в Stars этого проекта до отключения или окончания
                  приёма. Копии останутся после отзыва канала.
                </label>
              )}
              {(automation.enabled || (!feed.expired && !feed.stopped)) && (
                <div className={styles.orderActions}>
                  <button
                    type="button"
                    disabled={busy || (!automation.enabled && approval !== choice)}
                    onClick={changeAutomation}
                  >
                    {automation.enabled ? "Отключить автоподготовку" : "Включить автоподготовку"}
                  </button>
                </div>
              )}
            </section>
          )}
          {inbox.files.length === 0 && <p>Пока нет заказов. После отправки обновите список.</p>}
          {inbox.files.map((file) => (
            <div key={file.file_id} className={styles.picker}>
              {file.state === "ready" && file.total_kopecks !== null ? (
                <>
                  <strong>
                    Заказ {file.order_id} · {orderMoney(file.total_kopecks)}
                  </strong>
                  <p>
                    Позиций — {file.line_count}. Проверено {file.size_bytes} байт.
                  </p>
                  {file.stars_mission_id &&
                    /^mission-order-[a-f0-9]{64}$/u.test(file.stars_mission_id) && (
                      <p>
                        <a
                          style={{ textDecoration: "underline" }}
                          href={"/stars?mission=" + file.stars_mission_id}
                        >
                          Открыть сверку в Stars
                        </a>{" "}
                        · без складских данных
                      </p>
                    )}
                  {file.stars_fallback && (
                    <p role="status">
                      {file.stars_fallback === "too_long"
                        ? "Заказ не помещается в задание Stars. Скачайте таблицу CSV из сверки."
                        : "Заказ сохранён. Откройте сверку, чтобы подготовить миссию вручную."}
                    </p>
                  )}
                  <details>
                    <summary>Контрольная сумма SHA-256</summary>
                    <code>{file.sha256}</code>
                  </details>
                  <div className={styles.orderActions}>
                    <button
                      type="button"
                      disabled={busy}
                      aria-expanded={opened?.fileId === file.file_id}
                      onClick={() => {
                        if (opened?.fileId === file.file_id) {
                          setOpened(null);
                          setNotice("");
                        } else access(file, "open");
                      }}
                    >
                      {opened?.fileId === file.file_id ? "Закрыть сверку" : "Сверить заказ"}
                    </button>
                    <button type="button" disabled={busy} onClick={() => access(file, "json")}>
                      Скачать JSON
                    </button>
                  </div>
                  {opened?.fileId === file.file_id && opened.sha === file.sha256 && (
                    <OrderReviewPanel
                      order={opened.order}
                      busy={busy}
                      onStars={starsHandoff(file)}
                      onExport={(snapshot) => access(file, "csv", snapshot)}
                    />
                  )}
                </>
              ) : file.state === "cancelled" ? (
                <span>Передача отменена · {file.file_id.slice(0, 8)}</span>
              ) : (
                <>
                  <strong>
                    Получено {file.received} из {file.size_bytes} байт
                  </strong>
                  <progress
                    aria-label="Загрузка заказа"
                    max={file.size_bytes}
                    value={file.received}
                  />
                  <p>Магазин может продолжить передачу с сохранённой позиции.</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (!window.confirm("Отменить передачу и удалить полученную часть заказа?"))
                        return;
                      void run(async (signal) => {
                        await call(
                          base + "/" + feed.feed_id + "/files/" + encodeURIComponent(file.file_id),
                          signal,
                          "DELETE"
                        );
                        await reload(signal);
                      });
                    }}
                  >
                    Отменить передачу
                  </button>
                </>
              )}
            </div>
          ))}
          <p>
            Перед отзывом канала или заменой подключения скачайте заказы. Эти действия удалят файлы
            из канала.
          </p>
        </>
      )}
      <div className={styles.orderActions}>
        <button
          type="button"
          disabled={busy || (!inbox && !error)}
          onClick={() => void run(reload)}
        >
          Обновить заказы
        </button>
        {feed && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!window.confirm("Отозвать канал и удалить все его файлы, включая незавершённые?"))
                return;
              setCredential(null);
              void run(async (signal) => {
                await call(base + "/" + feed.feed_id, signal, "DELETE");
                setOpened(null);
                setInbox({ feed: null, files: [] });
                setNotice("Канал отозван, файлы удалены.");
              });
            }}
          >
            Отозвать канал
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
