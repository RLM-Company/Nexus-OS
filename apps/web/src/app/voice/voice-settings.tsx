"use client";

import styles from "./voice-assistant.module.css";
import { useEffect, useState } from "react";

type RecognitionLanguage = "ru-RU" | "en-US";
const languageKey = "kosmora:voice-language.v1";
const voiceKey = "kosmora:voice-uri.v1";

function read(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Voice remains available without persistent preferences.
  }
}

export function recognitionLanguage(): RecognitionLanguage {
  return read(languageKey) === "en-US" ? "en-US" : "ru-RU";
}

export function preferredBrowserVoice() {
  const uri = read(voiceKey);
  return window.speechSynthesis?.getVoices?.().find((voice) => voice.voiceURI === uri);
}

export function VoiceSettings({
  desktop,
  disabled,
  preview
}: {
  desktop: boolean;
  disabled: boolean;
  preview: () => void;
}) {
  const [language, setLanguage] = useState<RecognitionLanguage>("ru-RU");
  const [selection, setSelection] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    setLanguage(recognitionLanguage());
    setSelection(read(voiceKey));
    const refresh = () => setVoices(window.speechSynthesis?.getVoices?.() ?? []);
    const synthesis = window.speechSynthesis;
    refresh();
    synthesis?.addEventListener?.("voiceschanged", refresh);
    return () => synthesis?.removeEventListener?.("voiceschanged", refresh);
  }, []);

  const choices = desktop
    ? voices.filter((v) => v.localService && /^ru(-|$)/i.test(v.lang))
    : voices;
  return (
    <details className={styles.activation}>
      <summary>Язык и голос</summary>
      {desktop ? (
        <small>Локальное распознавание · Русский</small>
      ) : (
        <label>
          Язык распознавания
          <select
            value={language}
            onChange={(event) => {
              const selected = event.target.value === "en-US" ? "en-US" : "ru-RU";
              setLanguage(selected);
              write(languageKey, selected);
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
            setSelection(event.target.value);
            write(voiceKey, event.target.value);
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
        <button type="button" disabled={disabled || (desktop && !choices.length)} onClick={preview}>
          Прослушать голос
        </button>
      </div>
      {desktop && !choices.length && (
        <small>В Windows нет доступного русского голоса. Ответы будут показаны текстом.</small>
      )}
    </details>
  );
}
