"use client";
import Link from "next/link";
import { useState } from "react";
import styles from "./builder.module.css";

export type HandoffResult =
  { status: "unknown" | "missing" } | { status: "saved"; mission: string; created: boolean };
export type OrderHandoff = (
  action: "prepare" | "lookup",
  stock: string,
  brief: string,
  resolve: (result: HandoffResult) => void
) => void;

export function OrderStars({
  send,
  result,
  setResult,
  stock,
  brief,
  busy
}: {
  send: OrderHandoff;
  result: HandoffResult | undefined;
  setResult: (result: HandoffResult) => void;
  stock: string;
  brief: string;
  busy: boolean;
}) {
  const [consent, setConsent] = useState(false);
  if (result?.status === "saved")
    return (
      <div className={styles.form}>
        <p role="status">
          {result.created
            ? "План сохранён. Команда ещё не запущена."
            : "Миссия уже сохранена. Проверьте её состояние в Stars."}
        </p>
        <Link prefetch={false} href={"/stars?mission=" + result.mission}>
          Открыть миссию Stars
        </Link>
      </div>
    );
  if (result?.status === "unknown")
    return (
      <div className={styles.form}>
        <p role="alert">
          Ответ не подтверждён. Проверьте, сохранилась ли миссия. Проверка не создаёт новую миссию.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => send("lookup", stock, brief, setResult)}
        >
          Проверить создание
        </button>
      </div>
    );
  return (
    <div className={styles.form}>
      {result?.status === "missing" && (
        <p role="alert">
          Миссия с этими данными не найдена. Проверьте заказ и подтвердите сохранение ещё раз.
        </p>
      )}
      <p>
        Один агент проверит суммы, второй — остатки. Менеджер соберёт итог и CSV. Команду вы
        запустите отдельно.
      </p>
      <label>
        <input
          type="checkbox"
          checked={consent}
          disabled={busy}
          onChange={(event) => setConsent(event.target.checked)}
        />
        Сохранить заказ и остатки в Stars этого проекта. Копия останется в миссии после отключения
        магазина.
      </label>
      <button
        className={styles.primary}
        type="button"
        disabled={busy || !consent}
        onClick={() => {
          setConsent(false);
          send("prepare", stock, brief, setResult);
        }}
      >
        Подготовить миссию Stars
      </button>
    </div>
  );
}
