"use client";

import { useEffect, useRef, useState } from "react";
import { api, endpoint, json } from "./client";

type Platform = "all" | "pinterest" | "behance" | "dribbble" | "instagram";
type Result = { title: string; url: string; snippet: string; image_url?: string };
type SearchResponse = { query: string; platform: Platform; items: Result[] };

const safeLink = (raw: string): string | undefined => {
  try {
    const url = new URL(raw);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
};

export function PresentationReferenceSearch({ deckId }: { deckId: string }) {
  const [query, setQuery] = useState("");
  const [platform, setPlatform] = useState<Platform>("all");
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const search = async () => {
    if (active.current || !query.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const response = await api<SearchResponse>(`${endpoint}/${deckId}/references/search`, {
        method: "POST",
        signal: controller.signal,
        ...json({ query, platform })
      });
      if (!controller.signal.aborted) setResult(response);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error && cause.message === "REFERENCE_SEARCH_UNAVAILABLE"
            ? "Поиск изображений сейчас недоступен. Можно загрузить свои референсы."
            : String(cause)
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  };

  return (
    <section aria-label="Поиск референсов в интернете">
      <h3>Найти дизайн в интернете</h3>
      <p>Поисковой системе передаётся только запрос из этого поля.</p>
      <label>
        Запрос дизайна
        <input
          value={query}
          maxLength={180}
          placeholder="Например, деловая презентация в стиле Swiss design"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <label>
        Площадка
        <select value={platform} onChange={(event) => setPlatform(event.target.value as Platform)}>
          <option value="all">Все публичные источники</option>
          <option value="pinterest">Pinterest</option>
          <option value="behance">Behance</option>
          <option value="dribbble">Dribbble</option>
          <option value="instagram">Instagram</option>
        </select>
      </label>
      <button type="button" disabled={busy || !query.trim()} onClick={() => void search()}>
        {busy ? "Поиск…" : "Найти референсы"}
      </button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p role="status">
            Найдено: {result.items.length} · {result.query}
          </p>
          <p>Откройте источник, проверьте условия использования и загрузите подходящий образец.</p>
          <ul>
            {result.items.map((item) => {
              const source = safeLink(item.url);
              const image = item.image_url ? safeLink(item.image_url) : undefined;
              return (
                <li key={item.url}>
                  {source ? (
                    <a href={source} target="_blank" rel="noopener noreferrer">
                      {item.title || source}
                    </a>
                  ) : (
                    <span>{item.title}</span>
                  )}
                  {item.snippet && <p>{item.snippet}</p>}
                  {image && (
                    <a href={image} target="_blank" rel="noopener noreferrer">
                      Открыть изображение
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
