"use client";
import { useState, useMemo } from "react";
import type { DocumentsV2 } from "@cosmora/contracts";
import { findDocumentText, replaceDocumentMatches } from "@cosmora/core/documents-browser";
import styles from "./documents-v2-editor.module.css";
export function DocumentFindPanel({
  document: doc,
  disabled,
  onChange,
  onError
}: {
  document: DocumentsV2;
  disabled: boolean;
  onChange: (doc: DocumentsV2) => void;
  onError: (message: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [notice, setNotice] = useState("");
  const result = useMemo(() => {
    if (!query || !query.isWellFormed() || query.includes(String.fromCharCode(0))) return null;
    return findDocumentText(doc, query);
  }, [doc, query]);
  return (
    <details>
      <summary>Найти и заменить</summary>
      <fieldset className={styles.toolbar} disabled={disabled}>
        <legend>Точный поиск в заголовках и абзацах</legend>
        <label>
          Найти
          <input
            maxLength={500}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setNotice("");
            }}
          />
        </label>
        <label>
          Заменить на
          <input
            maxLength={10000}
            value={replacement}
            onChange={(event) => {
              setReplacement(event.target.value);
              setNotice("");
            }}
          />
        </label>
        <small>
          {result
            ? result.matches.length +
              (result.truncated ? "+" : "") +
              " совпадений; защищено: " +
              result.matches.filter((m) => m.protected).length
            : "Введите фразу"}
          .
        </small>
        <button
          type="button"
          disabled={!result || result.truncated || !result.matches.some((m) => !m.protected)}
          onClick={() => {
            try {
              if (!window.confirm("Заменить все доступные совпадения одним действием?")) return;
              const next = replaceDocumentMatches(doc, query, replacement);
              onChange(next.document);
              setNotice("Заменено: " + next.replaced + "; пропущено: " + next.skipped);
            } catch (cause) {
              onError(cause instanceof Error ? cause.message : "Ошибка замены.");
            }
          }}
        >
          Заменить все
        </button>
        {result?.matches.slice(0, 30).map((match) => (
          <div key={match.block_id + ":" + match.start}>
            <button
              type="button"
              onClick={() =>
                window.document
                  .getElementById("doc-block-" + match.block_id)
                  ?.scrollIntoView({ block: "center", behavior: "smooth" })
              }
            >
              Блок {match.block_index + 1} · позиция {match.start + 1}
            </button>
            <button
              type="button"
              disabled={match.protected}
              onClick={() => {
                try {
                  const next = replaceDocumentMatches(doc, query, replacement, match);
                  onChange(next.document);
                  setNotice("Заменено: " + next.replaced);
                } catch (cause) {
                  onError(cause instanceof Error ? cause.message : "Ошибка замены.");
                }
              }}
            >
              Заменить
            </button>
          </div>
        ))}
        {result && result.matches.length > 30 && (
          <small>Показаны первые 30 совпадений. При превышении 1000 уточните запрос.</small>
        )}
        <small>Регистр учитывается. Блоки с цитатами и защищёнными стилями не изменяются.</small>
        {notice && <p role="status">{notice}</p>}
      </fieldset>
    </details>
  );
}
