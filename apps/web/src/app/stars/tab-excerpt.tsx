"use client";
import { useEffect, useState } from "react";
type BrowserReply = { status: string; excerpt?: string };
type BrowserBridge = {
  open: () => Promise<BrowserReply>;
  excerpt: (mission: string, agent: string) => Promise<BrowserReply>;
};
export function TabExcerpt({
  mission,
  agent,
  remaining,
  append
}: {
  mission: string;
  agent: string;
  remaining: number;
  append: (s: string) => void;
}) {
  const [bridge, setBridge] = useState<BrowserBridge>();
  const [reply, setReply] = useState<BrowserReply>();
  useEffect(() => {
    setBridge((window as Window & { kosmoraStarsBrowser?: BrowserBridge }).kosmoraStarsBrowser);
  }, []);
  if (!bridge) return null;
  const busy = reply?.status === "pending";
  const labels: Record<string, string> = {
    pending: "Ожидаю выбора в приложении…",
    opened: "Откройте нужную страницу, затем выберите вкладку.",
    challenge: "Пройдите проверку на сайте и выберите вкладку ещё раз.",
    empty: "Сначала откройте страницу в браузере Kosmora.",
    busy: "Браузер выполняет задачу.",
    no_text: "На странице нет доступного текста.",
    changed: "Страница изменилась. Выберите её заново.",
    cancelled: "Передача отменена."
  };
  async function run(open: boolean) {
    setReply({ status: "pending" });
    try {
      setReply(await (open ? bridge!.open() : bridge!.excerpt(mission, agent)));
    } catch {
      setReply({ status: "cancelled" });
    }
  }
  return (
    <div>
      <button type="button" disabled={busy} onClick={() => void run(true)}>
        Открыть браузер
      </button>
      <button type="button" disabled={busy} onClick={() => void run(false)}>
        Выбрать вкладку
      </button>
      {reply?.excerpt ? (
        <details open>
          <summary>Выдержка для агента</summary>
          <p>{reply.excerpt}</p>
          <button
            type="button"
            disabled={reply.excerpt.length > remaining}
            onClick={() => {
              append(reply.excerpt!);
              setReply(undefined);
            }}
          >
            Вставить в черновик
          </button>
          {reply.excerpt.length > remaining && (
            <span>Сократите сообщение, чтобы вставить выдержку.</span>
          )}
          <button type="button" onClick={() => setReply(undefined)}>
            Убрать
          </button>
        </details>
      ) : (
        reply && <span role="status">{labels[reply.status] ?? "Браузер недоступен."}</span>
      )}
    </div>
  );
}
