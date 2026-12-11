"use client";
import { useEffect, useRef, useState } from "react";
import type { DataWorkbook } from "@cosmora/contracts/data-workbook";
import type { TableState } from "./studio-data-structure";
import {
  recoveryKey,
  readRecovery,
  writeRecovery,
  recoveryContent,
  parseRecoveryContent,
  type RecoverySnapshot
} from "./studio-data-recovery";
import styles from "./studio-data-workbench.module.css";

export function TableRecoveryPanel({
  owner,
  projectId,
  name,
  state,
  book,
  disabled,
  onRestore
}: {
  owner: string | null;
  projectId: string | null;
  name: string;
  state: TableState | null;
  book: DataWorkbook | null;
  disabled: boolean;
  onRestore: (content: string) => boolean;
}) {
  const key = recoveryKey(owner, projectId);
  const [enabled, setEnabled] = useState(false),
    [candidate, setCandidate] = useState<RecoverySnapshot | null>(null),
    [saved, setSaved] = useState<string | null>(null),
    [error, setError] = useState(""),
    [ready, setReady] = useState(false),
    [damaged, setDamaged] = useState(false);
  const last = useRef<string | null>(null);
  const snapshot = useRef({ state, book, name });
  snapshot.current = { state, book, name };
  useEffect(() => {
    setEnabled(false);
    setCandidate(null);
    setSaved(null);
    setError("");
    setReady(false);
    setDamaged(false);
    last.current = null;
    if (!key) return;
    try {
      const item = readRecovery(window.sessionStorage, key);
      setCandidate(item);
      setSaved(item?.savedAt ?? null);
      last.current = item?.content ?? null;
      setReady(true);
    } catch {
      setDamaged(true);
      setError(
        "Локальный снимок повреждён или хранилище недоступно. Он не будет перезаписан без вашего решения."
      );
    }
  }, [key]);
  useEffect(() => {
    if (!key || !enabled || !ready || candidate || !state) return;
    const save = (notify: boolean) => {
      const current = snapshot.current;
      if (!current.state) return;
      try {
        const content = recoveryContent(current.name, current.state, current.book);
        if (content === last.current) return;
        const item = writeRecovery(window.sessionStorage, key, content);
        last.current = content;
        if (notify) {
          setSaved(item.savedAt);
          setError("");
        }
      } catch (cause) {
        if (notify)
          setError(
            (cause instanceof Error ? cause.message : "Ошибка хранилища.") +
              " Предыдущий снимок не удалён."
          );
      }
    };
    const timer = setTimeout(() => save(true), 500);
    const hide = () => save(false);
    window.addEventListener("pagehide", hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", hide);
    };
  }, [key, enabled, ready, candidate, state?.table, state?.settings, book, name]);
  const forget = () => {
    if (!key) return;
    try {
      window.sessionStorage.removeItem(key);
      last.current = null;
      setCandidate(null);
      setSaved(null);
      setEnabled(false);
      setDamaged(false);
      setReady(true);
      setError("");
    } catch {
      setError("Не удалось удалить локальный снимок.");
    }
  };
  if (!key) return <small>Автосохранение недоступно без подтверждённого профиля.</small>;
  return (
    <section className={styles.box} aria-label="Восстановление таблицы">
      <h3>Автосохранение и восстановление</h3>
      <p>
        Добровольный локальный снимок в этой вкладке браузера. До 2 МиБ; хранится в sessionStorage
        без шифрования, не синхронизируется с сервером. После закрытия вкладки восстановление не
        гарантируется. Не включайте для конфиденциальных данных.
      </p>
      {candidate ? (
        <>
          <p role="status">
            Найден снимок от {new Date(candidate.savedAt).toLocaleString("ru-RU")}. Он не будет
            открыт или заменён автоматически.
          </p>
          <div className={styles.controls}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                try {
                  parseRecoveryContent(candidate.content);
                  if (onRestore(candidate.content)) {
                    setCandidate(null);
                    setEnabled(true);
                    setError("");
                  }
                } catch (cause) {
                  setError(cause instanceof Error ? cause.message : "Не удалось восстановить.");
                }
              }}
            >
              Восстановить снимок
            </button>
            <button
              type="button"
              onClick={() => {
                if (window.confirm("Удалить сохранённый локальный снимок?")) forget();
              }}
            >
              Удалить снимок
            </button>
          </div>
        </>
      ) : (
        <label>
          <input
            type="checkbox"
            checked={enabled}
            disabled={!ready || damaged || disabled}
            onChange={(event) => {
              setEnabled(event.target.checked);
              if (!event.target.checked) setError("");
            }}
          />
          Автосохранять текущую книгу или таблицу
        </label>
      )}
      {saved && !candidate && (
        <p role="status">Последний сохранённый снимок: {new Date(saved).toLocaleString("ru-RU")}</p>
      )}
      {enabled && (
        <small>
          Сохраняются подтверждённые правки и настройки, не незавершённый ввод и не история отмены.
          При превышении лимита выгрузите книгу вручную.
        </small>
      )}
      {error && <p role="alert">{error}</p>}
      {!candidate && (saved || damaged) && (
        <button
          type="button"
          onClick={() => {
            if (window.confirm("Отключить автосохранение и удалить локальный снимок?")) forget();
          }}
        >
          Удалить локальный снимок
        </button>
      )}
    </section>
  );
}
