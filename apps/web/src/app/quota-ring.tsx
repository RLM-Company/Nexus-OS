"use client";
import { useOrbitDetails } from "./ui/orbit-motion";
import { useEffect, useState, useRef } from "react";

type Windows = { five_hours: number; week: number };
type Recovery = { next_at: string | null; full_at: string | null };
type WindowSnapshot = {
  limit: number;
  remaining: number;
  next_expiry_at: string | null;
  fully_replenished_at: string | null;
};
export type Meter = {
  rolling_windows?: { five_hour: WindowSnapshot; weekly: WindowSnapshot };
  window_recovery?: Partial<Record<keyof Windows, Recovery>>;
  meter: string;
  display_windows?: Windows;
  remaining_windows?: Windows;
};
function snapshot(row: Meter | undefined, key: keyof Windows) {
  return row?.rolling_windows?.[key === "week" ? "weekly" : "five_hour"];
}
function recovery(row: Meter | undefined, key: keyof Windows) {
  const current = snapshot(row, key);
  return current
    ? { next_at: current.next_expiry_at, full_at: current.fully_replenished_at }
    : row?.window_recovery?.[key];
}
function fraction(row: Meter | undefined, key: keyof Windows) {
  const current = snapshot(row, key),
    limit = current ? current.limit : row?.display_windows?.[key],
    left = current ? current.remaining : row?.remaining_windows?.[key];
  return typeof limit === "number" &&
    typeof left === "number" &&
    Number.isSafeInteger(limit) &&
    limit > 0 &&
    Number.isSafeInteger(left) &&
    left >= 0 &&
    left <= limit
    ? left / limit
    : null;
}
function describe(value: number | null) {
  if (value === null) return "нет данных";
  if (value > 0 && value < 0.01) return "менее 1%";
  return new Intl.NumberFormat("ru", { style: "percent", maximumFractionDigits: 1 }).format(value);
}
function localTime(stamp: string) {
  const date = new Date(Math.ceil(Date.parse(stamp) / 60000) * 60000);
  const today = new Date();
  const day =
    date.toDateString() === today.toDateString()
      ? "сегодня"
      : date.toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  return day + ", " + date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}
function RecoveryTime({ entry, value }: { entry?: Recovery | undefined; value: number | null }) {
  if (value === null) return <small>Данные недоступны</small>;
  if (value === 1) return <small>Лимит полностью доступен</small>;
  const next = entry?.next_at,
    full = entry?.full_at;
  if (!full || !Number.isFinite(Date.parse(full))) return <small>Время сброса неизвестно</small>;
  return (
    <small>
      {next && next !== full && Number.isFinite(Date.parse(next)) && (
        <span>
          Пополнение <time dateTime={next}>{localTime(next)}</time>
        </span>
      )}
      <span>
        Полный сброс <time dateTime={full}>{localTime(full)}</time>
      </span>
    </small>
  );
}
export function QuotaRing({ busy = false }: { busy?: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useOrbitDetails(ref);
  const [loading, setLoading] = useState(true);
  const [meter, setMeter] = useState<Meter>();
  useEffect(() => {
    let pending: AbortController | undefined;
    async function refresh() {
      if (document.hidden || pending) return;
      const request = new AbortController();
      pending = request;
      try {
        const response = await fetch("/api/v1/personal-settings/usage/quota", {
          cache: "no-store",
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)])
        });
        const data = response.ok
          ? ((await response.json()) as { entitlement?: { limits?: Meter[] } })
          : null;
        if (!request.signal.aborted)
          setMeter(data?.entitlement?.limits?.find((m) => m.meter === "model_tokens"));
      } catch {
        if (!request.signal.aborted) setMeter(undefined);
      } finally {
        if (!request.signal.aborted) setLoading(false);
        pending = undefined;
      }
    }
    void refresh();
    const update = () => void refresh();
    const timer = setInterval(update, 60000);
    const menu = ref.current;
    const opened = () => {
      if (menu?.open) update();
    };
    menu?.addEventListener("toggle", opened);
    document.addEventListener("visibilitychange", update);
    return () => {
      pending?.abort();
      clearInterval(timer);
      menu?.removeEventListener("toggle", opened);
      document.removeEventListener("visibilitychange", update);
    };
  }, [busy]);
  const recent = fraction(meter, "five_hours"),
    week = fraction(meter, "week");
  const label = `Остаток за 5 часов — ${describe(recent)}. За неделю — ${describe(week)}.`;
  return (
    <details ref={ref} className="quota-details">
      <summary aria-label="Остаток лимитов" title={label}>
        <svg className="quota-dial" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          {[recent, week].map((value, i) => {
            const arc = "M3.3 9.7 A9 9 0 0 1 20.7 9.7";
            return (
              <g
                key={i}
                transform={`rotate(${i * 180 - 32} 12 12)`}
                className={value === null ? "unknown" : value <= 0.1 ? "critical" : ""}
              >
                <path d={arc} stroke="currentColor" strokeOpacity={0.22} />
                {value !== null && value > 0 && (
                  <path
                    d={arc}
                    stroke="currentColor"
                    pathLength={100}
                    strokeDasharray={`${100 * value} 101`}
                  />
                )}
              </g>
            );
          })}
        </svg>
      </summary>
      <section className="quota-pop" aria-label="Лимиты">
        <header>
          Лимиты<span>Осталось</span>
        </header>
        <WindowBalances meter={meter} loading={loading} />
      </section>
    </details>
  );
}

export function WindowBalances({
  meter,
  loading = false
}: {
  meter: Meter | undefined;
  loading?: boolean;
}) {
  return (
    <>
      {" "}
      {(["five_hours", "week"] as const).map((key) => {
        const value = fraction(meter, key);
        return (
          <div key={key} className={value !== null && value <= 0.1 ? "critical" : ""}>
            <div className="quota-name">
              <span>{key === "week" ? "Неделя" : "5 часов"}</span>
              <b>{value === null ? "—" : describe(value)}</b>
            </div>
            <div className="quota-gauge" aria-hidden="true">
              <i style={{ width: 100 * (value ?? 0) + "%" }} />
            </div>
            {loading ? (
              <small>Загрузка…</small>
            ) : (
              <RecoveryTime entry={recovery(meter, key)} value={value} />
            )}
          </div>
        );
      })}
      {(recovery(meter, "five_hours")?.full_at || recovery(meter, "week")?.full_at) && (
        <footer>Сроки указаны без учёта новых запросов.</footer>
      )}
    </>
  );
}
