"use client";

import { useEffect, useState } from "react";
import { Switch } from "../ui/kosmora-controls";
import { OrbitSelect } from "../ui/orbit-select";
import styles from "./personal-settings.module.css";
import {
  communicationWritePayload,
  isCommunicationPreferences,
  rebaseCommunicationPatch,
  type CommunicationPatch,
  type CommunicationPreferences
} from "./communication-settings-state";

const endpoint = "/api/v1/personal-settings/communication";

async function readPreferences(signal?: AbortSignal): Promise<CommunicationPreferences> {
  const response = await fetch(endpoint, {
    credentials: "same-origin",
    cache: "no-store",
    signal
  });
  if (!response.ok) throw new Error("Не удалось загрузить настройки общения.");
  const payload = (await response.json()) as { communication?: unknown };
  if (!isCommunicationPreferences(payload.communication))
    throw new Error("Сервер вернул некорректные настройки общения.");
  return payload.communication;
}

async function responseError(response: Response): Promise<Error> {
  let detail = "";
  try {
    const payload = (await response.json()) as {
      error?: string | { code?: string };
    };
    detail =
      typeof payload.error === "string"
        ? payload.error
        : payload.error?.code ?? "";
  } catch {
    // The HTTP status remains sufficient to report a failed save.
  }
  return new Error(detail || "HTTP " + response.status);
}

export function CommunicationSettings() {
  const [preferences, setPreferences] = useState<CommunicationPreferences | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void readPreferences(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setPreferences(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setNotice("Настройки общения пока недоступны.");
      });
    return () => controller.abort();
  }, []);

  const update = async (patch: CommunicationPatch) => {
    if (!preferences || busy) return;
    setBusy(true);
    setNotice("");
    try {
      let current = preferences;
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await fetch(endpoint, {
          method: "PUT",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(communicationWritePayload(current, patch))
        });
        if (response.status === 409 && attempt === 0) {
          current = rebaseCommunicationPatch(await readPreferences(), patch);
          setPreferences(current);
          continue;
        }
        if (!response.ok) throw await responseError(response);
        const payload = (await response.json()) as { communication?: unknown };
        if (!isCommunicationPreferences(payload.communication))
          throw new Error("Сервер вернул некорректные настройки общения.");
        setPreferences(payload.communication);
        setNotice("Настройки общения сохранены.");
        return;
      }
      throw new Error("Настройки изменились в другом окне. Повторите изменение.");
    } catch (error) {
      setNotice(
        error instanceof Error && error.message.includes("OWNER")
          ? "Для изменения настроек нужен активный доступ владельца."
          : "Не удалось сохранить настройки общения. " +
              (error instanceof Error ? error.message : "Повторите попытку.")
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.interfaceOptions} data-testid="communication-settings">
      <h3>Общение и адаптация</h3>
      {!preferences && !notice && <p role="status">Загрузка настроек общения…</p>}
      {!preferences && notice && (
        <>
          <p role="status">{notice}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setNotice("");
              void readPreferences()
                .then(setPreferences)
                .catch(() => setNotice("Настройки общения пока недоступны."));
            }}
          >
            Повторить
          </button>
        </>
      )}
      {preferences && (
        <>
          <Switch
            checked={preferences.adaptive}
            disabled={busy}
            onChange={(adaptive) => void update({ adaptive })}
          >
            Подстраивать манеру общения под мои сообщения
          </Switch>
          <label>
            Обращение
            <OrbitSelect
              aria-label="Форма обращения"
              disabled={busy}
              value={preferences.address}
              onChange={(event) =>
                void update({ address: event.target.value as CommunicationPreferences["address"] })
              }
            >
              <option value="auto">Определять по контексту</option>
              <option value="informal">На «ты»</option>
              <option value="formal">На «вы»</option>
            </OrbitSelect>
          </label>
          <label>
            Тон
            <OrbitSelect
              aria-label="Тон общения"
              disabled={busy}
              value={preferences.tone}
              onChange={(event) =>
                void update({ tone: event.target.value as CommunicationPreferences["tone"] })
              }
            >
              <option value="auto">Автоматически</option>
              <option value="neutral">Нейтральный</option>
              <option value="friendly">Дружелюбный</option>
              <option value="professional">Профессиональный</option>
              <option value="direct">Прямой</option>
              <option value="analytic">Аналитический</option>
              <option value="creative">Творческий</option>
              <option value="ironic">Умеренно ироничный</option>
            </OrbitSelect>
          </label>
          <label>
            Эмодзи
            <OrbitSelect
              aria-label="Эмодзи в ответах"
              disabled={busy}
              value={preferences.emoji}
              onChange={(event) =>
                void update({ emoji: event.target.value as CommunicationPreferences["emoji"] })
              }
            >
              <option value="auto">По ситуации</option>
              <option value="none">Не использовать</option>
              <option value="moderate">Умеренно</option>
            </OrbitSelect>
          </label>
          <label>
            Структура ответов
            <OrbitSelect
              aria-label="Структура ответов"
              disabled={busy}
              value={preferences.structure}
              onChange={(event) =>
                void update({
                  structure: event.target.value as CommunicationPreferences["structure"]
                })
              }
            >
              <option value="auto">Определять по задаче</option>
              <option value="prose">Преимущественно текстом</option>
              <option value="structured">Структурировать по пунктам</option>
            </OrbitSelect>
          </label>
          <p className={styles.muted}>
            Явная просьба в текущем сообщении и формат задачи важнее этих настроек. Адаптация
            учитывает прямые реплики, а не копирует стиль цитат и вложений. Настройки не меняют
            правила безопасности и разрешения.
          </p>
          {notice && <p role="status">{notice}</p>}
        </>
      )}
    </div>
  );
}
