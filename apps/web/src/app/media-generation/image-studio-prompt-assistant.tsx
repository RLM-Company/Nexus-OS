"use client";
import { useEffect, useRef, useState } from "react";
import { observePresentationRun } from "../presentations/observe-model-run";
import styles from "./media-workbench.module.css";

type Input = { attempt: string; prompt: string; instruction: string };
type Result = { status: string; prompt?: string; provider?: string; model?: string };
const root = "/api/v1/media/image-studio/prompt-assistant";
export function ImageStudioPromptAssistant({
  prompt,
  disabled,
  onApply
}: {
  prompt: string;
  disabled: boolean;
  onApply: (value: string) => void;
}) {
  const [instruction, setInstruction] = useState("");
  const [consent, setConsent] = useState(false);
  const [attempt, setAttempt] = useState<Input | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const stale = Boolean(
    attempt && (attempt.prompt !== prompt || attempt.instruction !== instruction)
  );
  useEffect(() => () => active.current?.abort(), []);
  const start = async () => {
    if (active.current || disabled || !prompt.trim() || !consent || stale) return;
    const abort = new AbortController();
    active.current = abort;
    setBusy(true);
    setError("");
    const input = attempt ?? { attempt: crypto.randomUUID(), prompt, instruction };
    setAttempt(input);
    const post = async (path: string, body: unknown) => {
      const response = await fetch(root + path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-kosmora-media-consent": "explicit" },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(20000)])
      });
      if (!response.ok) throw Error(`HTTP_${response.status}`);
      return response;
    };
    try {
      const accepted = (await (await post("", { ...input, consent: true })).json()) as {
        run_id: string;
      };
      await observePresentationRun(accepted.run_id, abort.signal);
      const next = (await (await post("/status", input)).json()) as Result;
      if (!abort.signal.aborted) setResult(next);
    } catch (cause) {
      if (!abort.signal.aborted) setError(String(cause));
    } finally {
      if (active.current === abort) {
        active.current = null;
        if (!abort.signal.aborted) setBusy(false);
      }
    }
  };
  const reset = () => {
    setAttempt(null);
    setResult(null);
    setConsent(false);
    setError("");
  };
  return (
    <details className={styles.references}>
      <summary>Prompt Assistant</summary>
      <p>Уточнение промпта текстовой моделью. Изображения и профили не передаются.</p>
      <label>
        Пожелание
        <textarea
          rows={2}
          maxLength={600}
          value={instruction}
          disabled={disabled || busy || Boolean(attempt)}
          onChange={(event) => {
            setInstruction(event.target.value);
            setConsent(false);
          }}
          placeholder="Добавь кинематографичный свет, сохрани содержание"
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={consent}
          disabled={disabled || busy}
          onChange={(event) => setConsent(event.target.checked)}
        />
        Разрешаю один запрос к текстовой модели
      </label>
      <button
        type="button"
        disabled={
          disabled || busy || !consent || !prompt.trim() || stale || result?.status === "succeeded"
        }
        onClick={() => void start()}
      >
        {attempt ? "Подключиться к предложению" : "Улучшить описание"}
      </button>
      {stale && <p>Исходный промпт изменился. Старый результат нельзя применить.</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <p role="status">
          {result.status} · {result.provider} {result.model}
        </p>
      )}
      {result?.status === "succeeded" && result.prompt && (
        <>
          <textarea aria-label="Предложение модели" readOnly rows={5} value={result.prompt} />
          <button
            type="button"
            disabled={disabled || busy || stale}
            onClick={() => {
              onApply(result.prompt!);
              reset();
            }}
          >
            Применить к черновику
          </button>
        </>
      )}
      {attempt &&
        !busy &&
        (stale ||
          (result &&
            ["succeeded", "failed", "cancelled", "invalid_result"].includes(result.status))) && (
          <button type="button" onClick={reset}>
            Новый запрос
          </button>
        )}
    </details>
  );
}
