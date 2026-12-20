"use client";
import { useEffect, useState } from "react";
import { type Meter, WindowBalances } from "../quota-ring";
import styles from "./usage-analytics.module.css";

type Finance = {
  coverage: string;
  currencies: {
    currency: string;
    calculated_committed_amount: number;
    estimated_unsettled_amount: number;
  }[];
  unknown_cost: { committed_attempts: number; unsettled_attempts: number };
};
type Quota = {
  effective_limit_tokens: number | null;
  remaining_tokens: number | null;
  entitlement: {
    enabled: boolean;
    plan_code?: string;
    term_ends_at?: string | null;
    credits?: { available: number };
    limits?: (Meter & { daily_remaining: number; monthly_remaining: number })[];
  };
};
const number = (value: number | null | undefined) =>
  value == null ? "—" : value.toLocaleString("ru-RU");

export function FinancePanel() {
  const [data, setData] = useState<{ finance: Finance; quota: Quota } | null>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const read = async <T,>(path: string): Promise<T> => {
      const response = await fetch("/api/v1/personal-settings/usage/" + path, {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) throw Error("FINANCE_UNAVAILABLE");
      return response.json() as Promise<T>;
    };
    void Promise.all([read<Finance>("finance"), read<Quota>("quota")])
      .then(([finance, quota]) => {
        if (!controller.signal.aborted) {
          setData({ finance, quota });
          setError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setData(null);
          setError(true);
        }
      });
    return () => controller.abort();
  }, [revision]);

  return (
    <div aria-label="Финансы и тариф">
      {data && (
        <div className="pref-balances">
          <WindowBalances
            meter={data.quota.entitlement.limits?.find((l) => l.meter === "model_tokens")}
          />
        </div>
      )}
      <h3>Финансы и тариф</h3>
      <button type="button" onClick={() => setRevision((value) => value + 1)}>
        Обновить финансовые данные
      </button>
      {error ? (
        <p role="status">Финансовые данные недоступны.</p>
      ) : !data ? (
        <p>Загрузка…</p>
      ) : (
        <>
          <div className={styles.metrics}>
            <div>
              <span>Действующий лимит токенов</span>
              <strong>{number(data.quota.effective_limit_tokens)}</strong>
              <small>Осталось {number(data.quota.remaining_tokens)}</small>
            </div>
            <div>
              <span>Тариф</span>
              <strong>{data.quota.entitlement.plan_code ?? "Не настроен"}</strong>
              <small>{data.quota.entitlement.term_ends_at ?? "Без установленного срока"}</small>
            </div>
            <div>
              <span>Дополнительные токены</span>
              <strong>{number(data.quota.entitlement.credits?.available)}</strong>
            </div>
          </div>
          {data.quota.entitlement.limits?.map((limit) => (
            <p key={limit.meter}>
              {limit.meter}: остаток за день {number(limit.daily_remaining)}, за месяц{" "}
              {number(limit.monthly_remaining)}
            </p>
          ))}
          <p>Расчётная стоимость, не банковский счёт и не сумма к оплате.</p>
          {data.finance.currencies.map((entry) => (
            <p key={entry.currency}>
              {entry.currency}: учтено {number(entry.calculated_committed_amount)}, резерв{" "}
              {number(entry.estimated_unsettled_amount)}
            </p>
          ))}
          <p>
            Неизвестная стоимость:{" "}
            {number(
              data.finance.unknown_cost.committed_attempts +
                data.finance.unknown_cost.unsettled_attempts
            )}{" "}
            операций. Сверка счетов провайдера не выполнена.
          </p>
        </>
      )}
    </div>
  );
}
