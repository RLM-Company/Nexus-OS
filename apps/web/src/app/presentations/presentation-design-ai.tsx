"use client";

import { useEffect, useRef, useState } from "react";
import { api, endpoint, json } from "./client";
import type { Passport } from "./presentation-design";

type Attempt = { version: number; deck_version: number; attempt: string; brief: string };
type Proposal = {
  status: string;
  run_id: string;
  passport?: Passport;
  provider?: string;
  model?: string;
  source_truncated?: boolean;
};

export function PresentationDesignAi({
  deckId,
  version,
  deckVersion,
  brief,
  disabled,
  onApply
}: {
  deckId: string;
  version: number;
  deckVersion: number;
  brief: string;
  disabled: boolean;
  onApply: (passport: Passport) => void;
}) {
  const [consent, setConsent] = useState(false);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const url = `${endpoint}/${deckId}/design/proposal`;
  useEffect(() => () => active.current?.abort(), []);
  const stale = Boolean(
    attempt &&
    (attempt.version !== version || attempt.deck_version !== deckVersion || attempt.brief !== brief)
  );
  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      await operation(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) setError(String(cause));
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  };
  const lookup = async (input: Attempt, signal: AbortSignal) => {
    const result = await api<Proposal>(`${url}/status`, {
      method: "POST",
      signal,
      ...json(input)
    });
    if (!signal.aborted) setProposal(result);
  };
  const start = () =>
    run(async (signal) => {
      if (!consent || disabled || stale) return;
      const input = attempt ?? {
        version,
        deck_version: deckVersion,
        attempt: crypto.randomUUID(),
        brief
      };
      setAttempt(input);
      const accepted = await api<{ run_id: string }>(url, {
        method: "POST",
        signal,
        ...json({ ...input, consent: true })
      });
      const response = await fetch(
        `/api/v1/chat-runs/${encodeURIComponent(accepted.run_id)}/events`,
        {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)])
        }
      );
      if (!response.ok || !response.body) throw Error("Не удалось подключиться к заданию дизайна.");
      const reader = response.body.getReader();
      try {
        let total = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          total += value?.length ?? 0;
          if (total > 2_000_000) {
            await reader.cancel();
            throw Error("Ответ слишком большой. Проверьте статус задания.");
          }
        }
      } finally {
        reader.releaseLock();
      }
      await lookup(input, signal);
    });
  const result = proposal?.status === "succeeded" ? proposal.passport : undefined;
  return (
    <section aria-label="Генерация концепции дизайна">
      <h3>Предложить дизайн с ИИ</h3>
      <p>
        Модель получит тему, заголовки слайдов, до 6000 символов сохранённого текста, пожелания и
        утверждённые наблюдения о референсах. Изображения слайдов не генерируются.
      </p>
      <label>
        <input
          type="checkbox"
          checked={consent}
          disabled={disabled || busy}
          onChange={(event) => setConsent(event.target.checked)}
        />
        Разрешаю передать эти данные модели и использовать лимит ИИ
      </label>
      <button
        type="button"
        disabled={disabled || busy || !consent || stale || Boolean(result)}
        onClick={() => void start()}
      >
        {busy ? "Обработка…" : attempt ? "Подключиться к заданию" : "Предложить концепцию"}
      </button>
      {attempt && (
        <button
          type="button"
          disabled={disabled || busy || stale}
          onClick={() => void run((signal) => lookup(attempt, signal))}
        >
          Проверить статус
        </button>
      )}
      {attempt &&
        !busy &&
        (stale ||
          proposal?.status === "failed" ||
          proposal?.status === "cancelled" ||
          proposal?.status === "invalid_result" ||
          result) && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setAttempt(null);
              setProposal(null);
              setConsent(false);
              setError("");
            }}
          >
            Подготовить новый запрос
          </button>
        )}
      {stale && (
        <p role="status">Входные настройки изменились. Старое предложение нельзя применить.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {proposal && <p role="status">Статус: {proposal.status}</p>}
      {result && (
        <div>
          <p>
            Модель: {proposal?.provider} / {proposal?.model}
          </p>
          {proposal?.source_truncated && (
            <p>Использован начальный фрагмент исходного текста, не весь документ.</p>
          )}
          <p>Палитра: {result.palette.join(", ")}</p>
          <dl>
            <dt>Стиль</dt>
            <dd>{result.style}</dd>
            <dt>Типографика</dt>
            <dd>{result.typography}</dd>
            <dt>Композиция</dt>
            <dd>{result.composition}</dd>
            <dt>Иллюстрации</dt>
            <dd>{result.imagery}</dd>
            <dt>Текстуры</dt>
            <dd>{result.textures}</dd>
            <dt>Плотность</dt>
            <dd>{result.density}</dd>
            <dt>Инструкции</dt>
            <dd>{result.instructions}</dd>
          </dl>
          <button
            type="button"
            disabled={disabled || busy || stale}
            onClick={() => onApply(result)}
          >
            Применить к черновику дизайна
          </button>
          <p>Проверьте и сохраните паспорт отдельно. Применение не запускает генерацию слайдов.</p>
        </div>
      )}
    </section>
  );
}
