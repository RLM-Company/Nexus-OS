"use client";

import { useEffect, useRef, useState } from "react";
import { api, endpoint, json } from "./client";
import type { Passport } from "./presentation-design";

export type DesignRevision = {
  passport: Passport;
  numbering: boolean;
  aspect_ratio: "16:9" | "4:3" | "9:16";
  quality: "draft" | "standard" | "high";
};
type Attempt = {
  version: number;
  deck_version: number;
  attempt: string;
  brief: string;
  revision?: { instruction: string; current: DesignRevision };
};
type Proposal = {
  status: string;
  run_id: string;
  passport?: Passport;
  revision?: DesignRevision;
  provider?: string;
  model?: string;
  source_truncated?: boolean;
};

export function PresentationDesignAi({
  deckId,
  version,
  deckVersion,
  brief,
  current,
  disabled,
  onApply,
  onRevise
}: {
  deckId: string;
  version: number;
  deckVersion: number;
  brief: string;
  current: DesignRevision;
  disabled: boolean;
  onApply: (passport: Passport) => void;
  onRevise: (revision: DesignRevision) => void;
}) {
  const [consent, setConsent] = useState(false);
  const [mode, setMode] = useState<"original" | "revise">("original");
  const [instruction, setInstruction] = useState("");
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const url = `${endpoint}/${deckId}/design/proposal`;
  useEffect(() => () => active.current?.abort(), []);
  const stale = Boolean(
    attempt &&
    (attempt.version !== version ||
      attempt.deck_version !== deckVersion ||
      attempt.brief !== brief ||
      Boolean(attempt.revision) !== (mode === "revise") ||
      (attempt.revision &&
        (attempt.revision.instruction !== instruction ||
          JSON.stringify(attempt.revision.current) !== JSON.stringify(current))))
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
      if (!consent || disabled || stale || (mode === "revise" && !instruction.trim())) return;
      const input = attempt ?? {
        version,
        deck_version: deckVersion,
        attempt: crypto.randomUUID(),
        brief,
        ...(mode === "revise" ? { revision: { instruction, current } } : {})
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
  const revised = proposal?.status === "succeeded" ? proposal.revision : undefined;
  const result =
    proposal?.status === "succeeded" ? (revised?.passport ?? proposal.passport) : undefined;
  return (
    <section aria-label="Генерация концепции дизайна">
      <h3>Art Director · диалог</h3>
      <label>
        Действие
        <select
          value={mode}
          disabled={disabled || busy || Boolean(attempt)}
          onChange={(event) => {
            setMode(event.target.value === "revise" ? "revise" : "original");
            setConsent(false);
          }}
        >
          <option value="original">Предложить новый дизайн</option>
          <option value="revise">Изменить текущий дизайн</option>
        </select>
      </label>
      {mode === "revise" && (
        <label>
          Что изменить?
          <textarea
            rows={3}
            maxLength={2000}
            value={instruction}
            disabled={disabled || busy || Boolean(attempt)}
            onChange={(event) => {
              setInstruction(event.target.value);
              setConsent(false);
            }}
            placeholder="Сделай фон темнее, сохрани шрифты, убери нумерацию"
          />
        </label>
      )}
      <p>
        Модель получит тему, заголовки слайдов, до 6000 символов сохранённого текста, пожелания и
        утверждённые наблюдения о референсах. При правке также передаются текущие настройки и ваша
        команда. Изображения слайдов не генерируются.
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
        disabled={
          disabled ||
          busy ||
          !consent ||
          stale ||
          Boolean(result) ||
          (mode === "revise" && !instruction.trim())
        }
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
      {attempt && !busy && !result && !stale && (
        <p>
          Подключение использует то же задание. Новый запрос создаётся только после завершения или
          изменения входных данных.
        </p>
      )}
      {result && (
        <div>
          <p>
            Модель: {proposal?.provider} / {proposal?.model}
          </p>
          {proposal?.source_truncated && (
            <p>Использован начальный фрагмент исходного текста, не весь документ.</p>
          )}
          <p>Палитра: {result.palette.join(", ")}</p>
          {revised && attempt?.revision && (
            <div>
              <p>Изменения относительно отправленного черновика:</p>
              <ul>
                {(
                  [
                    "palette",
                    "typography",
                    "composition",
                    "imagery",
                    "textures",
                    "style",
                    "density",
                    "instructions"
                  ] as const
                )
                  .filter(
                    (key) =>
                      JSON.stringify(attempt.revision?.current.passport[key]) !==
                      JSON.stringify(result[key])
                  )
                  .map((key) => (
                    <li key={key}>
                      {key}: {String(result[key])}
                    </li>
                  ))}
                {revised.numbering !== attempt.revision.current.numbering && (
                  <li>Нумерация: {revised.numbering ? "включена" : "выключена"}</li>
                )}
                {revised.aspect_ratio !== attempt.revision.current.aspect_ratio && (
                  <li>Формат: {revised.aspect_ratio}</li>
                )}
                {revised.quality !== attempt.revision.current.quality && (
                  <li>Качество: {revised.quality}</li>
                )}
              </ul>
            </div>
          )}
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
            onClick={() => {
              if (revised) onRevise(revised);
              else onApply(result);
              setAttempt(null);
              setProposal(null);
              setConsent(false);
              setInstruction("");
            }}
          >
            Применить к черновику дизайна
          </button>
          <p>Проверьте и сохраните паспорт отдельно. Применение не запускает генерацию слайдов.</p>
        </div>
      )}
    </section>
  );
}
