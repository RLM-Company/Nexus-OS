"use client";
import { useState } from "react";
import Link from "next/link";
type Kind = "tasks" | "github" | "usage";
const ENDPOINTS: Record<Kind, string> = {
  tasks: "/api/v1/scheduled-dispatches",
  github: "/api/v1/github/status",
  usage: "/api/v1/personal-settings/usage"
};
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function ServiceWidget({ kind }: { kind: Kind }) {
  const [data, setData] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = async () => {
    setBusy(true);
    setError("");
    setData(null);
    try {
      const response = await fetch(ENDPOINTS[kind], {
        cache: "no-store",
        credentials: "same-origin",
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw Error("Данные недоступны.");
      const value: unknown = await response.json();
      if (!record(value)) throw Error("Некорректный ответ.");
      setData(value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка загрузки");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" disabled={busy} onClick={() => void refresh()}>
        {busy ? "Загрузка…" : "Обновить данные"}
      </button>
      {error && <p role="status">{error}</p>}
      {record(data) && kind === "tasks" && Array.isArray(data.items) && (
        <>
          <p>
            Запланировано:{" "}
            {
              data.items.filter(
                (item: unknown) =>
                  record(item) && ["scheduled", "ready"].includes(String(item.status))
              ).length
            }
          </p>
          <ul>
            {data.items
              .slice(0, 5)
              .map((item: unknown, i: number) =>
                record(item) && record(item.payload) && typeof item.payload.text === "string" ? (
                  <li key={i}>{item.payload.text.slice(0, 120)}</li>
                ) : null
              )}
          </ul>
        </>
      )}
      {record(data) && kind === "github" && (
        <p>
          {data.configured === true && typeof data.repository === "string"
            ? data.repository
            : "GitHub не подключён"}
        </p>
      )}
      {record(data) &&
        kind === "usage" &&
        record(data.summary) &&
        typeof data.summary.total_counted_tokens === "number" && (
          <>
            <output>{data.summary.total_counted_tokens.toLocaleString("ru-RU")}</output>
            <small>Учтено токенов</small>
            {typeof data.summary.max_total_tokens === "number" && (
              <p>Лимит: {data.summary.max_total_tokens.toLocaleString("ru-RU")}</p>
            )}
          </>
        )}
      <Link
        href={
          kind === "github"
            ? "/code-agent"
            : kind === "tasks"
              ? "/personal-settings#scheduled-dispatches"
              : "/personal-settings"
        }
      >
        Открыть раздел
      </Link>
    </>
  );
}
