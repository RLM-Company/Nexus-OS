"use client";
import { useId, useState } from "react";
import { orderWorkBrief, reviewStock, type ParsedOrder } from "@cosmora/core/integrations-browser";
import { OrderStars, type OrderHandoff, type HandoffResult } from "./order-stars";
import styles from "./builder.module.css";

const pageSize = 8;

function StockImport({
  order,
  initial,
  apply,
  cancel
}: {
  order: ParsedOrder;
  initial: string;
  apply: (rows: Map<string, string>) => void;
  cancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const [error, setError] = useState("");
  return (
    <section className={styles.orderReview} aria-label="Список остатков">
      <label>
        Остатки со склада
        <textarea
          rows={7}
          autoComplete="off"
          spellCheck={false}
          value={text}
          placeholder={"MK-1;2\nMK-3;0"}
          onChange={(event) => {
            setText(event.currentTarget.value);
            setError("");
          }}
        />
      </label>
      <p>
        Вставьте два столбца без заголовков. В первом укажите артикул, во втором — количество.
        Подойдёт табуляция или точка с запятой.
      </p>
      <p>
        Список заменит заполненные поля. Для пропущенных артикулов останется отметка «Нет данных».
      </p>
      {error && <p role="alert">{error}</p>}
      <div className={styles.orderActions}>
        <button
          type="button"
          className={styles.primary}
          onClick={() => {
            try {
              const values = new Map<string, string>();
              for (const row of reviewStock(order, text).products) {
                if (row.available !== null) values.set(row.sku, String(row.available));
              }
              apply(values);
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Проверьте список остатков.");
            }
          }}
        >
          Применить список
        </button>
        <button type="button" onClick={cancel}>
          Отмена
        </button>
      </div>
    </section>
  );
}

export function OrderReviewPanel({
  order,
  busy,
  onStars,
  onExport
}: {
  order: ParsedOrder;
  busy: boolean;
  onStars?: OrderHandoff | undefined;
  onExport: (snapshot: string) => void;
}) {
  const hint = useId();
  const [values, setValues] = useState(new Map<string, string>());
  const [page, setPage] = useState(0);
  const [shortList, setShortList] = useState<ReadonlySet<string> | null>(null);
  const [bulk, setBulk] = useState(false);
  // Keep receipts (never consent) for canonical snapshots of this open file.
  // Cancelling bulk edit or reverting a correction must not turn lookup into prepare.
  const [receipts, setReceipts] = useState(new Map<string, HandoffResult>());
  const snapshot = Array.from(values, ([sku, value]) => sku + ";" + value).join("\n");
  const invalid = Array.from(values.values()).some((value) => !/^[0-9]{1,10}$/u.test(value));
  const review = reviewStock(order, invalid ? "" : snapshot);
  const brief = invalid ? null : orderWorkBrief(order, review);
  const products = shortList
    ? review.products.filter((p) => shortList.has(p.sku))
    : review.products;
  const start = page * pageSize;
  const visible = products.slice(start, start + pageSize);
  const hasShortages = review.shortages.length > 0;
  if (bulk)
    return (
      <StockImport
        order={order}
        initial={snapshot}
        cancel={() => setBulk(false)}
        apply={(rows) => {
          setValues(rows);
          setPage(0);
          setShortList(null);
          setBulk(false);
        }}
      />
    );
  return (
    <section aria-label={"Сверка заказа " + order.order_id} className={styles.orderReview}>
      <p id={hint}>
        Укажите остатки на складе. Пустое поле означает, что данных нет. Сверка проходит в этом
        окне, статус заказа не изменится.
      </p>
      {review.products.length > pageSize && (
        <button type="button" disabled={busy} onClick={() => setBulk(true)}>
          Вставить остатки списком
        </button>
      )}
      <div>
        <div className={styles.stockRow} aria-hidden="true">
          <span>Артикул</span>
          <span>Заказано</span>
          <span>На складе</span>
        </div>
        {visible.map((product) => (
          <div className={styles.stockRow} key={product.sku}>
            <span>{product.sku}</span>
            <span>{product.quantity} шт.</span>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              aria-label={"На складе " + product.sku}
              aria-describedby={hint}
              placeholder="—"
              value={values.get(product.sku) ?? ""}
              disabled={busy}
              aria-invalid={
                values.has(product.sku) && !/^[0-9]{1,10}$/u.test(values.get(product.sku)!)
              }
              onChange={(event) => {
                const next = new Map(values);
                const text = event.currentTarget.value.trim();
                if (text) next.set(product.sku, text);
                else next.delete(product.sku);
                setValues(next);
              }}
            />
          </div>
        ))}
      </div>
      {products.length > pageSize && (
        <div className={styles.orderActions}>
          <button type="button" disabled={!page || busy} onClick={() => setPage(page - 1)}>
            Назад
          </button>
          <span>
            {start + 1}–{start + visible.length} из {products.length}
          </span>
          <button
            type="button"
            disabled={start + visible.length >= products.length || busy}
            onClick={() => setPage(page + 1)}
          >
            Дальше
          </button>
        </div>
      )}
      {invalid ? (
        <p role="alert">Укажите целое число от 0 до 9 999 999 999 или оставьте поле пустым.</p>
      ) : (
        <div role="status">
          {review.shortages.slice(0, 3).map((p) => (
            <p key={p.sku}>
              {p.sku} — не хватает {p.shortage} шт.
            </p>
          ))}
          {review.shortages.length > 3 && <p>Ещё с нехваткой — {review.shortages.length - 3}.</p>}
          {review.missing > 0 ? (
            <p>
              Нет данных об остатках для {review.missing} из {review.products.length} артикулов.
            </p>
          ) : (
            !hasShortages && <p>Все товары есть в нужном количестве.</p>
          )}
        </div>
      )}
      <div className={styles.orderActions}>
        <button
          type="button"
          className={styles.primary}
          disabled={busy || invalid}
          onClick={() => onExport(snapshot)}
        >
          Скачать таблицу CSV
        </button>
        {review.products.length > pageSize && (hasShortages || shortList) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setShortList(shortList ? null : new Set(review.shortages.map((p) => p.sku)));
              setPage(0);
            }}
          >
            {shortList ? "Все артикулы" : "Только с нехваткой"}
          </button>
        )}
      </div>
      <p>
        В таблице будут все позиции с ценами и итогом в копейках. Выгрузка не изменяет остатки в
        магазине.
      </p>
      {!invalid && (
        <details>
          <summary>Задание для Work или Stars</summary>
          {brief ? (
            <div className={styles.picker}>
              <p>
                {onStars
                  ? "Проверьте текст перед сохранением. Для Work его можно скопировать."
                  : "Проверьте состав задания и скопируйте его в нужный проект. Автоматической отправки нет."}
              </p>
              <textarea
                aria-label="Текст задания"
                readOnly
                rows={6}
                value={brief}
                onFocus={(event) => event.currentTarget.select()}
              />
              {onStars && (
                <OrderStars
                  key={snapshot}
                  send={onStars}
                  result={receipts.get(brief)}
                  setResult={(result) =>
                    setReceipts((previous) => new Map(previous).set(brief, result))
                  }
                  stock={snapshot}
                  brief={brief}
                  busy={busy}
                />
              )}
            </div>
          ) : (
            <p>Этот заказ слишком велик для текстового задания. Приложите таблицу CSV целиком.</p>
          )}
        </details>
      )}
    </section>
  );
}
