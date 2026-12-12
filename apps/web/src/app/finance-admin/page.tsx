"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import styles from "../personal-settings/personal-settings.module.css";
import { EconomicsSimulator } from "./economics-simulator";
type Summary = {
  confirmed_gross_minor: { total: number; orders: number };
  pending_orders: number;
  fulfilled_orders: number;
  admitted_costs: { currency: string; meter: string; admitted_micros: number; attempts: number }[];
  unsettled_holds: number;
  receipt_diagnostics?: {
    spend_receipts: number;
    entitlement_receipts: number;
    inconsistent_pairs: number;
    media_without_exact_quote: number;
  };
};
type Proposal = {
  id: string;
  kind: string;
  amount_minor: number;
  state: string;
  expires_at: string;
};
export default function FinanceAdmin() {
  const [data, setData] = useState<{ summary: Summary; proposals: Proposal[] } | null>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const read = async <T,>(path: string): Promise<T> => {
      const response = await fetch("/api/v1/finance-admin/" + path, {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) throw Error("FINANCE_UNAVAILABLE");
      return response.json() as Promise<T>;
    };
    void Promise.all([read<Summary>("summary"), read<{ items: Proposal[] }>("proposals")])
      .then(([summary, proposals]) => {
        if (!controller.signal.aborted) {
          setData({ summary, proposals: proposals.items });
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
    <main className={styles.page}>
      <Link href="/">← Kosmora</Link>
      <h1>Финансы Kosmora</h1>
      <button type="button" onClick={() => setRevision((value) => value + 1)}>
        Обновить отчёт
      </button>
      {error ? (
        <p role="status">Отчёт недоступен. Требуется разрешённая учётная запись.</p>
      ) : !data ? (
        <p>Загрузка…</p>
      ) : (
        <>
          <section>
            <h2>Подтверждённые оплаты</h2>
            <p>
              {(data.summary.confirmed_gross_minor.total / 100).toLocaleString("ru-RU")} ₽ · заказов{" "}
              {data.summary.confirmed_gross_minor.orders}
            </p>
            <p>
              Ожидают оплаты: {data.summary.pending_orders}. Выдано пакетов и сроков:{" "}
              {data.summary.fulfilled_orders}.
            </p>
            <p>Валовая сумма оплат не равна прибыли или остатку на счёте.</p>
          </section>
          <section>
            <h2>Предварительно зарезервированные расходы</h2>
            {data.summary.admitted_costs.map((row) => (
              <p key={row.currency + row.meter}>
                {row.meter}: {(row.admitted_micros / 1000000).toLocaleString("ru-RU")}{" "}
                {row.currency} ({row.attempts})
              </p>
            ))}
            <p>
              Незакрытые резервы: {data.summary.unsettled_holds}. Прибыль, остаток банка и
              фактические счета пока неизвестны.
            </p>
          </section>
          {data.summary.receipt_diagnostics && (
            <section>
              <h2>Диагностика финансового учёта</h2>
              <p>
                Записей о предварительной стоимости:{" "}
                {data.summary.receipt_diagnostics.spend_receipts}. Записей тарифных допусков:{" "}
                {data.summary.receipt_diagnostics.entitlement_receipts}.
              </p>
              <p>
                Несогласованные пары: {data.summary.receipt_diagnostics.inconsistent_pairs}.
                Медиаоперации без точной записи оценки:{" "}
                {data.summary.receipt_diagnostics.media_without_exact_quote}.
              </p>
              <p>Отсутствие оценки не означает нулевую стоимость. Счета провайдеров не сверены.</p>
            </section>
          )}
          <section>
            <h2>Двойное согласование</h2>
            {data.proposals.map((proposal) => (
              <p key={proposal.id}>
                {proposal.kind} · {proposal.amount_minor / 100} ₽ · {proposal.state} ·{" "}
                {proposal.expires_at}
              </p>
            ))}
            {!data.proposals.length && <p>Нет заявок.</p>}
            <p>
              Согласования фиксируют решение о ручной проверке. Возвраты и выплаты из панели не
              выполняются.
            </p>
          </section>
          <EconomicsSimulator />
        </>
      )}
    </main>
  );
}
