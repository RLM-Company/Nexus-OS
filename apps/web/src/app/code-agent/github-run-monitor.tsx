"use client";
import { useState } from "react";
import styles from "./code-agent.module.css";

type Workflow = {
  id: number;
  name: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  updated_at: string;
  repository: string;
  url: string;
};
export function GithubRunMonitor() {
  const [id, setId] = useState("");
  const [result, setResult] = useState<Workflow | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [email, setEmail] = useState(false);
  const [hours, setHours] = useState(24);
  const read = async () => {
    setBusy(true);
    setNotice("");
    setResult(null);
    try {
      if (!/^[1-9][0-9]{0,15}$/.test(id)) throw Error("Укажите ID запуска GitHub Actions");
      const response = await fetch("/api/v1/github/actions/runs/" + encodeURIComponent(id), {
        cache: "no-store",
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw Error("GitHub не подтвердил состояние запуска");
      setResult((await response.json()) as Workflow);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Ошибка GitHub");
    } finally {
      setBusy(false);
    }
  };
  const watch = async () => {
    if (!result || String(result.id) !== id || !Number.isInteger(hours) || hours < 1 || hours > 168)
      return;
    setBusy(true);
    setNotice("");
    try {
      const now = Date.now();
      const response = await fetch("/api/v1/scheduled-dispatches", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_request_id: crypto.randomUUID(),
          kind: "message",
          mode: "once",
          automatic: "reminder",
          due_at: new Date(now + 60000).toISOString(),
          until_at: new Date(now + hours * 3600000).toISOString(),
          text: "CI завершён успешно: " + result.repository + " #" + result.id,
          github_run_id: result.id,
          github_head_sha: result.head_sha,
          email_notify: email
        })
      });
      if (!response.ok) throw Error("Не удалось сохранить наблюдение");
      setNotice("Наблюдение сохранено. Результат появится в центре уведомлений.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Ошибка расписания");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={styles.panel} aria-label="Мониторинг GitHub Actions">
      <h2>Мониторинг GitHub Actions</h2>
      <label>
        ID запуска{" "}
        <input
          value={id}
          onChange={(event) => {
            setId(event.target.value);
            setResult(null);
          }}
          inputMode="numeric"
        />
      </label>
      <button type="button" disabled={busy || !id} onClick={() => void read()}>
        Проверить состояние
      </button>
      {result && (
        <>
          <p>
            {result.name} · {result.status}
            {result.conclusion ? " / " + result.conclusion : ""}
          </p>
          <small>
            SHA {result.head_sha} ·{" "}
            {new Date(result.updated_at).toLocaleString("ru-RU", {
              dateStyle: "medium",
              timeStyle: "short"
            })}
          </small>
          <a href={result.url} target="_blank" rel="noopener noreferrer">
            Открыть GitHub Actions
          </a>
          {result.status !== "completed" && (
            <>
              <label>
                Наблюдать, часов{" "}
                <input
                  type="number"
                  min={1}
                  max={168}
                  value={hours}
                  onChange={(event) => setHours(Number(event.target.value))}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={email}
                  onChange={(event) => setEmail(event.target.checked)}
                />
                Уведомить по почте
              </label>
              <button type="button" disabled={busy} onClick={() => void watch()}>
                Уведомить о завершении
              </button>
            </>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
