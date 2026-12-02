"use client";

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

export function VoiceSettings() {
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

  return (
    <details>
      <summary>Язык и голос</summary>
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
      <label>
        Голос браузера
        <select
          value={voices.some(({ voiceURI }) => voiceURI === selection) ? selection : ""}
          disabled={!voices.length}
          onChange={(event) => {
            setSelection(event.target.value);
            write(voiceKey, event.target.value);
          }}
        >
          <option value="">Автоматически</option>
          {voices.map((voice) => (
            <option key={voice.voiceURI} value={voice.voiceURI}>
              {voice.name} · {voice.lang}
            </option>
          ))}
        </select>
      </label>
    </details>
  );
}
