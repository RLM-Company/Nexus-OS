"use client";
import { useState } from "react";
import { simulateEconomics, type EconomicsInput } from "./economics-model";

const fields = [
  ["paid_users", "Платные пользователи", 1_000_000],
  ["free_users", "Бесплатные пользователи", 1_000_000],
  ["subscription_minor", "Цена подписки в копейках", 100_000_000],
  ["paid_user_cost_minor", "Расход на платного пользователя в копейках", 100_000_000],
  ["free_user_cost_minor", "Расход на бесплатного пользователя в копейках", 100_000_000],
  ["fixed_cost_minor", "Постоянные расходы в копейках", 1_000_000_000_000],
  ["payment_fee_bps", "Комиссия (100 = 1%)", 10_000],
  ["refund_bps", "Возвраты (100 = 1%)", 10_000],
  ["turnover_tax_bps", "Модельный налог с оборота (100 = 1%)", 10_000]
] as const satisfies readonly [keyof EconomicsInput, string, number][];
const money = (minor: number) =>
  (minor / 100).toLocaleString("ru-RU", { style: "currency", currency: "RUB" });

export function EconomicsSimulator() {
  const [values, setValues] = useState<Partial<Record<keyof EconomicsInput, string>>>({});
  const [result, setResult] = useState<ReturnType<typeof simulateEconomics> | null>(null);
  const [error, setError] = useState(false);
  return (
    <section aria-label="Сценарный расчёт">
      <h2>Симулятор экономики</h2>
      <p>
        Месячный сценарий, не фактическая отчётность. Введите свои предположения; нулевые расходы
        необходимо указать явно. Комиссия считается от валовой выручки, модельный налог — от выручки
        после возвратов. Расчёт не заменяет налоговый учёт.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          try {
            const input = Object.fromEntries(
              fields.map(([key]) => {
                const value = values[key];
                if (value === undefined || !/^\d+$/u.test(value)) throw Error("INVALID_INPUT");
                return [key, Number(value)];
              })
            ) as EconomicsInput;
            setResult(simulateEconomics(input));
            setError(false);
          } catch {
            setResult(null);
            setError(true);
          }
        }}
      >
        {fields.map(([key, title, max]) => (
          <label key={key}>
            {title}
            <input
              type="number"
              min={0}
              max={max}
              step={1}
              required
              value={values[key] ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setValues((previous) => ({ ...previous, [key]: value }));
                setResult(null);
                setError(false);
              }}
            />
          </label>
        ))}
        <button type="submit">Рассчитать сценарий</button>
      </form>
      {error && <p role="alert">Проверьте все исходные данные.</p>}
      {result && (
        <div role="status">
          <p>Валовая выручка: {money(result.gross_minor)}</p>
          <p>Возвраты: {money(result.refunds_minor)}</p>
          <p>Комиссии: {money(result.payment_fees_minor)}</p>
          <p>Модельный налог: {money(result.modeled_turnover_tax_minor)}</p>
          <p>Обслуживание пользователей: {money(result.service_cost_minor)}</p>
          <p>Совокупные расходы без возвратов: {money(result.total_cost_minor)}</p>
          <p>Расчётный результат: {money(result.modeled_result_minor)}</p>
          <p>
            Рентабельность по чистым поступлениям:{" "}
            {result.result_margin_bps === null
              ? "Не определена"
              : result.result_margin_bps / 100 + "%"}
          </p>
          <p>
            Консервативная оценка безубыточности:{" "}
            {result.conservative_break_even_users === null
              ? "Нет положительного вклада от подписчика"
              : result.conservative_break_even_users.toLocaleString("ru-RU") +
                " платных пользователей"}
          </p>
        </div>
      )}
    </section>
  );
}
