"use client";
import { useEffect, useState } from "react";
import { startVisibleReadPolling } from "../visible-read-poller";
import { voiceReceiptChange, voiceReceiptPrefix, followupKey, saveWatch } from "./voice-work";
import { collectWatches, monitorQueue, dismissNotice, type Notice } from "./voice-followup";
import styles from "./voice-assistant.module.css";

export function useFollowup(owner: string | null, open: boolean) {
  const key = owner ? followupKey(owner) : null;
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [notices, setNotices] = useState<Notice[]>([]);
  useEffect(() => {
    if (!key) return;
    function sync() {
      try {
        setEnabled(localStorage.getItem(key!) === "1");
        setError(false);
      } catch {
        setEnabled(false);
        setError(true);
      }
    }
    function storage(e: StorageEvent) {
      if (e.key === key || e.key === null) sync();
    }
    sync();
    window.addEventListener("storage", storage);
    return () => window.removeEventListener("storage", storage);
  }, [key]);
  function toggle(next: boolean) {
    if (!key) return;
    try {
      if (!owner) return;
      if (next) {
        localStorage.setItem(key, "1");
        for (const item of collectWatches(owner))
          if (!item.durable) saveWatch(owner, item.key, item.receipt);
      } else {
        localStorage.removeItem(key);
        for (let n = localStorage.length - 1; n >= 0; n--) {
          const entry = localStorage.key(n);
          if (entry?.startsWith(voiceReceiptPrefix(owner))) localStorage.removeItem(entry);
        }
      }
      setEnabled(next);
      setError(false);
    } catch {
      setError(true);
      if (!next) setEnabled(false);
    }
  }
  useEffect(() => {
    setNotices([]);
    if (!owner || !enabled || open) return;
    const refresh = () => setRevision((n) => n + 1);
    window.addEventListener(voiceReceiptChange, refresh);
    const queue = monitorQueue(
      collectWatches(owner),
      (notice) => {
        setNotices((prev) =>
          prev.some((i) => i.key === notice.key && i.marker === notice.marker)
            ? prev
            : [...prev.filter((i) => i.key !== notice.key), notice]
        );
      },
      (key) =>
        setNotices((prev) =>
          prev.some((i) => i.key === key) ? prev.filter((i) => i.key !== key) : prev
        )
    );
    const stop: (() => void) | undefined = queue.pending()
      ? startVisibleReadPolling(
          async (signal) => {
            await queue.read(signal);
            if (!queue.pending()) stop?.();
          },
          { intervalMs: 5000, nextIntervalMs: queue.delay, onError: () => {} }
        )
      : undefined;
    return () => {
      stop?.();
      window.removeEventListener(voiceReceiptChange, refresh);
    };
  }, [owner, enabled, open, revision]);
  function dismiss(notice: Notice) {
    dismissNotice(notice);
    setNotices((prev) => prev.filter((i) => i !== notice));
  }
  return { enabled, toggle, error, notice: enabled ? notices[0] : undefined, dismiss };
}

export function WorkAlert({ state }: { state: ReturnType<typeof useFollowup> }) {
  const notice = state.notice;
  if (!notice) return null;
  return (
    <section className={styles.agendaAlert} role="status" aria-label="Голосовое поручение">
      <strong>Koswork</strong>
      <p>{notice.text}</p>
      <div className={styles.actions}>
        <a href={notice.href} onClick={() => state.dismiss(notice)}>
          Открыть задачу
        </a>
        <button type="button" onClick={() => state.dismiss(notice)}>
          Скрыть
        </button>
      </div>
    </section>
  );
}
