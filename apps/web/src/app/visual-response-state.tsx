"use client";

import { createContext, useCallback, useContext, useState, useSyncExternalStore } from "react";

export const VisualChatContext = createContext<{
  messageId?: string | undefined;
  onFollowUp?: ((prompt: string) => void) | undefined;
}>({});

export const VisualBlockContext = createContext<{
  storageKey?: string | undefined;
  onFollowUp?: ((prompt: string) => void) | undefined;
}>({});

export function visualStorageKey(
  messageId: string | undefined,
  offset: number | undefined,
  raw: string
) {
  if (!messageId || offset === undefined) return undefined;
  // This is a revision key, not an authorization or cryptographic boundary.
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) hash = Math.imul(hash ^ raw.charCodeAt(i), 16777619);
  return "kosmora:visual-state:v1:" + messageId + ":" + offset + ":" + (hash >>> 0).toString(16);
}

const changeEvent = "kosmora-visual-state";
function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(changeEvent, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(changeEvent, notify);
  };
}
const serverSnapshot = () => null;

/** Save only on an explicit click. No text from chat or other accounts is stored. */
export function useVisualState<T>(initial: () => T, validate: (value: unknown) => value is T) {
  const { storageKey, onFollowUp } = useContext(VisualBlockContext);
  const [override, setOverride] = useState<T | null>(null);
  const [notice, setNotice] = useState("");
  const getSnapshot = useCallback(() => {
    if (!storageKey) return null;
    try {
      return localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  }, [storageKey]);
  const raw = useSyncExternalStore(subscribe, getSnapshot, serverSnapshot);
  let stored: T | null = null;
  try {
    if (raw && raw.length <= 2048) {
      const parsed: unknown = JSON.parse(raw);
      if (validate(parsed)) stored = parsed;
    }
  } catch {
    // Invalid local state must never change the widget contract.
  }
  const value = override ?? stored ?? initial();
  const setValue = (update: (previous: T) => T) => {
    setOverride(update(value));
    setNotice("");
  };
  const save = () => {
    if (!storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(value));
      window.dispatchEvent(new Event(changeEvent));
      setNotice("Сохранено на этом устройстве.");
    } catch {
      setNotice("Локальное сохранение недоступно.");
    }
  };
  const reset = () => {
    setOverride(initial());
    try {
      if (storageKey) localStorage.removeItem(storageKey);
      window.dispatchEvent(new Event(changeEvent));
      setNotice("");
    } catch {
      setNotice("Значения сброшены, но удалить сохранённые данные не удалось.");
    }
  };
  return { value, setValue, save, reset, canSave: Boolean(storageKey), notice, onFollowUp };
}
