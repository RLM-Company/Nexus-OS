"use client";

import { useEffect, useRef, useState } from "react";
import { decodeStudioDocument } from "../decode-chat-attachment";
import { api, endpoint, json } from "./client";
import styles from "./presentations.module.css";

type Source = {
  version: number;
  deck_version: number;
  source_mode: "provided" | "generate";
  source_text: string;
  preserve_text: boolean;
};

const limit = 40_000;

export function PresentationSource({ deckId, disabled }: { deckId: string; disabled: boolean }) {
  const [source, setSource] = useState<Source | null>(null);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const operation = useRef<AbortController | null>(null);
  const url = `${endpoint}/${deckId}/source`;

  useEffect(() => {
    const controller = new AbortController();
    void api<Source>(url, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setSource(value);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(String(cause));
      });
    return () => {
      controller.abort();
      operation.current?.abort();
    };
  }, [url]);

  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  const edit = (patch: Partial<Source>) => {
    setSource((value) => (value ? { ...value, ...patch } : value));
    setChanged(true);
    setStatus("");
  };

  const readFile = async (file: File) => {
    const controller = new AbortController();
    operation.current?.abort();
    operation.current = controller;
    setBusy(true);
    setError("");
    setReading(true);
    setStatus("Читаем файл локально…");
    try {
      if (!/\.(pdf|docx|txt)$/iu.test(file.name)) throw Error("Выберите PDF, DOCX или TXT.");
      const text = await decodeStudioDocument(file, controller.signal, () => undefined);
      controller.signal.throwIfAborted();
      if (text.length > limit)
        throw Error("В тексте больше 40 000 символов. Выберите меньший фрагмент.");
      edit({ source_mode: "provided", source_text: text });
      setStatus("Текст извлечён. Проверьте его перед сохранением.");
    } catch (cause) {
      if (!controller.signal.aborted) setError(String(cause));
      if (operation.current === controller) setStatus("");
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setReading(false);
        setBusy(false);
      }
    }
  };

  const save = async () => {
    if (!source || disabled || busy) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError("");
    try {
      const updated = await api<Source>(url, {
        method: "PUT",
        signal: controller.signal,
        ...json({
          ...source,
          source_text: source.source_mode === "generate" ? "" : source.source_text
        })
      });
      if (controller.signal.aborted) return;
      setSource(updated);
      setChanged(false);
      setStatus("Исходный материал сохранён. Генерация не запускалась.");
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error && cause.message === "CONFLICT"
            ? "Проект изменился. Скопируйте свой текст и откройте актуальную версию."
            : String(cause)
        );
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <details className={styles.sourcePanel}>
      <summary>Исходный текст · Presentations 2.0</summary>
      <p>Добавьте содержание или доверьте его ИИ. Сохранение не запускает модель.</p>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      {source && (
        <fieldset disabled={disabled || busy}>
          <label>
            Подготовка содержания
            <select
              aria-label="Подготовка содержания"
              value={source.source_mode}
              onChange={(event) =>
                edit({ source_mode: event.target.value === "provided" ? "provided" : "generate" })
              }
            >
              <option value="generate">Сгенерировать с ИИ</option>
              <option value="provided">Использовать мой текст</option>
            </select>
          </label>
          <label>
            Загрузить PDF, DOCX или TXT
            <input
              type="file"
              accept=".pdf,.docx,.txt"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void readFile(file);
              }}
            />
          </label>
          {source.source_mode === "provided" && (
            <>
              <label>
                Исходный текст
                <textarea
                  rows={9}
                  maxLength={limit}
                  value={source.source_text}
                  onChange={(event) => edit({ source_text: event.target.value })}
                />
              </label>
              <small>{source.source_text.length} / 40 000 символов</small>
              <label>
                <input
                  type="checkbox"
                  checked={source.preserve_text}
                  onChange={(event) => edit({ preserve_text: event.target.checked })}
                />
                Сохранять авторские формулировки
              </label>
            </>
          )}
          <button
            type="button"
            disabled={!changed || (source.source_mode === "provided" && !source.source_text.trim())}
            onClick={() => void save()}
          >
            Сохранить исходный текст
          </button>
        </fieldset>
      )}
      {reading && (
        <button type="button" onClick={() => operation.current?.abort()}>
          Отменить операцию
        </button>
      )}
      {disabled && <p>Сначала сохраните изменения слайдов.</p>}
    </details>
  );
}
