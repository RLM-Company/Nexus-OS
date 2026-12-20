"use client";

import { useState } from "react";
import { replaceSiteSourceFile, parseSiteProject, siteProjectFiles } from "./site-project";
import { validateWebsiteDocument } from "@cosmora/contracts/website-document";
import { CanvasComparison } from "../canvas-editor/canvas-comparison";
import styles from "./sites.module.css";

type Step = { before: string; after: string };
type Pending = { path: string; expected: string; value: string };
const limit = 12;

function fileText(source: string, format: string, path: string): string | undefined {
  if (format === "html") return path === "index.html" ? source : undefined;
  try {
    return siteProjectFiles(parseSiteProject(source)).find(
      (file) => file.path === path && file.encoding === "utf8"
    )?.content;
  } catch {
    return undefined;
  }
}

function Highlight({ text }: { text: string }) {
  // A bounded lexical display, not a parser. React renders all tokens as text.
  const chunks = text
    .slice(0, 16000)
    .split(
      /(<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|<\/?[a-z][^>]*>|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|#[0-9a-f]{3,8}\b|\b[\w-]+(?=\s*:))/giu
    );
  return (
    <pre className={styles.codeHighlight} aria-label="Подсветка синтаксиса">
      {chunks.map((chunk, index) => (
        <span key={index} data-token={index % 2 ? "syntax" : "plain"}>
          {chunk}
        </span>
      ))}
      {text.length > 16000 && "\n… Подсветка ограничена 16 000 символами"}
    </pre>
  );
}

export function SiteCodeEditor({
  content,
  format,
  path,
  baseline,
  disabled,
  onChange,
  onPendingChange
}: {
  content: string;
  format: string;
  path: string;
  baseline: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [past, setPast] = useState<Step[]>([]);
  const [future, setFuture] = useState<Step[]>([]);
  const [checkpoint, setCheckpoint] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [highlight, setHighlight] = useState(false);
  const [error, setError] = useState("");
  const activePath = pending?.path ?? path;
  const file = fileText(content, format, activePath);
  const original = fileText(checkpoint ?? baseline, format, activePath);
  const stale = Boolean(pending && file !== pending.expected);
  const undo = past.at(-1);
  const redo = future.at(-1);
  const value = pending?.value ?? file ?? "";
  const clear = () => {
    setPending(null);
    onPendingChange(false);
    setError("");
  };
  const apply = (rebuild = false) => {
    if (!pending || stale || disabled) return;
    try {
      let next: string;
      if (format === "html") next = validateWebsiteDocument(pending.value);
      else {
        const result = replaceSiteSourceFile(
          content,
          pending.path,
          pending.expected,
          pending.value,
          rebuild
        );
        if (!result.ok) throw Error(result.error);
        next = result.json;
      }
      setPast((old) => [
        ...(old.at(-1)?.after === content ? old.slice(-(limit - 1)) : []),
        { before: content, after: next }
      ]);
      setFuture([]);
      onChange(next);
      clear();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Правка отклонена");
    }
  };
  if (file === undefined && !pending)
    return <p>Выберите текстовый исходник в дереве файлов. Ресурсы изменяются отдельно.</p>;
  return (
    <section className={styles.codeEditor} aria-label="Редактор файла сайта">
      <strong>{activePath}</strong>
      {pending && activePath !== path && (
        <p role="status">
          Сначала примените или отмените правку файла {activePath}. Затем откроется выбранный {path}
          .
        </p>
      )}
      <div className={styles.row}>
        <button
          type="button"
          disabled={disabled || Boolean(pending) || undo?.after !== content}
          onClick={() => {
            if (!undo || undo.after !== content) return;
            setPast((old) => old.slice(0, -1));
            setFuture((old) => [...old.slice(-(limit - 1)), undo]);
            onChange(undo.before);
          }}
        >
          Undo
        </button>
        <button
          type="button"
          disabled={disabled || Boolean(pending) || redo?.before !== content}
          onClick={() => {
            if (!redo || redo.before !== content) return;
            setFuture((old) => old.slice(0, -1));
            setPast((old) => [...old.slice(-(limit - 1)), redo]);
            onChange(redo.after);
          }}
        >
          Redo
        </button>
        <button
          type="button"
          disabled={Boolean(pending) || disabled}
          onClick={() => {
            setCheckpoint(content);
            setShowDiff(true);
          }}
        >
          Контрольная точка
        </button>
        <button type="button" aria-pressed={showDiff} onClick={() => setShowDiff((old) => !old)}>
          Diff файла
        </button>
        <button type="button" aria-pressed={highlight} onClick={() => setHighlight((old) => !old)}>
          Подсветка
        </button>
      </div>
      <label>
        Код выбранного файла
        <textarea
          spellCheck={false}
          rows={13}
          value={value}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            if (new TextEncoder().encode(next).length > 512 * 1024) {
              setError("Лимит файла");
              return;
            }
            if (next === file && !stale) {
              clear();
              return;
            }
            setPending({
              path: activePath,
              expected: pending?.expected ?? file ?? "",
              value: next
            });
            onPendingChange(true);
            setError("");
          }}
        />
      </label>
      {highlight && <Highlight text={value} />}
      {pending && (
        <p role="status">
          {stale
            ? "Исходник изменился вне редактора. Отмените устаревшую правку."
            : "Правка не применена к проекту."}
        </p>
      )}
      <div className={styles.row}>
        <button type="button" disabled={disabled || !pending || stale} onClick={() => apply()}>
          Применить файл
        </button>
        <button type="button" disabled={!pending} onClick={clear}>
          Отменить черновик файла
        </button>
        {error === "REINDEX_REQUIRED" && (
          <button
            type="button"
            disabled={disabled || stale}
            onClick={() => {
              if (
                window.confirm(
                  "Пересоздать адресные разделы главной страницы как один блок? Старые ID будут заменены; другие файлы сохранятся."
                )
              )
                apply(true);
            }}
          >
            Пересоздать разделы
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {showDiff && (
        <CanvasComparison
          before={{
            label: checkpoint ? "Контрольная точка" : "Сохранённая основа",
            title: activePath,
            format: "code",
            content: original ?? ""
          }}
          after={{ label: "Черновик", title: activePath, format: "code", content: value }}
        />
      )}
      <small>
        Undo/Redo: до 12 применённых шагов текущего сеанса, без перезаписи сохранённых версий.
        Неприменённый текст существует только в редакторе.
      </small>
    </section>
  );
}
