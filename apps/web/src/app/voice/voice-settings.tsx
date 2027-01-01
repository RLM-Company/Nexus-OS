"use client";

import { voiceVolume, saveVoiceVolume } from "./voice-output";
import styles from "./voice-assistant.module.css";
import { useEffect, useState } from "react";

type RecognitionLanguage = "ru-RU" | "en-US";
const brevityKey = "kosmora:voice-brief.v1";
type Scope = string | null | undefined;
function scoped(key: string, owner: Scope) {
  return owner ? key + ":" + encodeURIComponent(owner) : key;
}
export function briefReplies(owner?: Scope) {
  return read(scoped(brevityKey, owner)) === "1";
}
const languageKey = "kosmora:voice-language.v1";
const voiceKey = "kosmora:voice-uri.v1";

function read(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function save(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function recognitionLanguage(owner?: Scope): RecognitionLanguage {
  return read(scoped(languageKey, owner)) === "en-US" ? "en-US" : "ru-RU";
}

export function preferredBrowserVoice(owner?: Scope) {
  const uri = read(scoped(voiceKey, owner));
  return window.speechSynthesis?.getVoices?.().find((voice) => voice.voiceURI === uri);
}

export function VoiceSettings({
  owner,
  desktop,
  disabled,
  preview
}: {
  owner?: Scope;
  desktop: boolean;
  disabled: boolean;
  preview: () => void;
}) {
  const [volume, setVolume] = useState(100);
  useEffect(() => {
    const refresh = () => setVolume(voiceVolume(owner));
    refresh();
    window.addEventListener("kosmora-voice-volume", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener("kosmora-voice-volume", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [owner]);
  const [storageError, setStorageError] = useState(false);
  function write(key: string, value: string) {
    setStorageError(!save(key, value));
  }
  const [language, setLanguage] = useState<RecognitionLanguage>("ru-RU");
  const [brief, setBrief] = useState(false);
  const [selection, setSelection] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    setBrief(briefReplies(owner));
    setLanguage(recognitionLanguage(owner));
    setSelection(read(scoped(voiceKey, owner)));
    const refresh = () => setVoices(window.speechSynthesis?.getVoices?.() ?? []);
    const synthesis = window.speechSynthesis;
    refresh();
    synthesis?.addEventListener?.("voiceschanged", refresh);
    return () => synthesis?.removeEventListener?.("voiceschanged", refresh);
  }, [owner]);

  const choices = desktop
    ? voices.filter((v) => v.localService && /^ru(-|$)/i.test(v.lang))
    : voices;
  return (
    <details className={styles.activation}>
      <summary>Язык и голос</summary>
      <label>
        Громкость ответов · {volume} %
        <input
          aria-label="Громкость ответов"
          type="range"
          min={0}
          max={100}
          value={volume}
          disabled={disabled}
          onChange={(event) => setStorageError(!saveVoiceVolume(owner, Number(event.target.value)))}
        />
      </label>
      <small>
        Скажите «Говори тише» или «Громкость голоса 60 процентов». Команда «Усни» отключает микрофон
        до ручного включения.
      </small>
      <label>
        <input
          type="checkbox"
          checked={brief}
          disabled={disabled}
          onChange={(event) => {
            const enabled = event.target.checked;
            write(scoped(brevityKey, owner), enabled ? "1" : "0");
            setBrief(briefReplies(owner));
          }}
        />
        Озвучивать только начало длинных ответов
      </label>
      <small>Весь ответ остаётся в чате. Скажите «Прочитай ответ», чтобы услышать больше.</small>
      {desktop ? (
        <small>Локальное распознавание · Русский</small>
      ) : (
        <label>
          Язык распознавания
          <select
            value={language}
            onChange={(event) => {
              const selected = event.target.value === "en-US" ? "en-US" : "ru-RU";
              write(scoped(languageKey, owner), selected);
              setLanguage(recognitionLanguage(owner));
            }}
          >
            <option value="ru-RU">Русский</option>
            <option value="en-US">English</option>
          </select>
        </label>
      )}
      <label>
        {desktop ? "Голос Windows" : "Голос браузера"}
        <select
          value={choices.some(({ voiceURI }) => voiceURI === selection) ? selection : ""}
          disabled={!choices.length}
          onChange={(event) => {
            write(scoped(voiceKey, owner), event.target.value);
            setSelection(read(scoped(voiceKey, owner)));
          }}
        >
          <option value="">Автоматически</option>
          {choices.map((voice) => (
            <option key={voice.voiceURI} value={voice.voiceURI}>
              {voice.name} · {voice.lang}
            </option>
          ))}
        </select>
      </label>
      <div className={styles.actions}>
        <button
          type="button"
          disabled={disabled || !volume || (desktop && !choices.length)}
          onClick={preview}
        >
          Прослушать голос
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            const saved = [languageKey, voiceKey, brevityKey].map((k) =>
              save(scoped(k, owner), "")
            );
            saved.push(saveVoiceVolume(owner, 100));
            setStorageError(!saved.every(Boolean));
            setLanguage(recognitionLanguage(owner));
            setSelection(read(scoped(voiceKey, owner)));
            setBrief(briefReplies(owner));
          }}
        >
          Сбросить язык и голос
        </button>
      </div>
      {storageError && (
        <small role="alert">Сохранение недоступно. Проверьте настройки хранилища браузера.</small>
      )}
      {desktop && !choices.length && (
        <small>В Windows нет доступного русского голоса. Ответы будут показаны текстом.</small>
      )}
    </details>
  );
}
