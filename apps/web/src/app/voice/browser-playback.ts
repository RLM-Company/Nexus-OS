import { preferredBrowserVoice } from "./voice-settings";

type PlaybackEvents = {
  onStart?: () => void;
  onFinish: (reason: "ended" | "stopped" | "error") => void;
};

let active: { utterance: SpeechSynthesisUtterance; events: PlaybackEvents } | null = null;

export function stopBrowserSpeech(only?: SpeechSynthesisUtterance) {
  const previous = active;
  if (only && previous?.utterance !== only) return;
  active = null;
  window.speechSynthesis?.cancel();
  previous?.events.onFinish("stopped");
}

export function playBrowserSpeech(text: string, events: PlaybackEvents) {
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance || !text.trim()) return null;
  stopBrowserSpeech();
  const parts = text.trim().match(/[\s\S]{1,1400}(?:\s|$)|[\s\S]{1,1400}/gu) ?? [];
  const first = new SpeechSynthesisUtterance(parts[0]);
  const voice = preferredBrowserVoice();
  const lang = voice?.lang ?? (/[а-яё]/iu.test(text) ? "ru-RU" : "en-US");
  let rate = 1;
  try {
    const saved = Number(localStorage.getItem("kosmora:voice-rate.v1") ?? 1);
    if (Number.isFinite(saved) && saved >= 0.75 && saved <= 1.5) rate = saved;
  } catch {
    // Voice playback is also available when browser storage is disabled.
  }
  active = { utterance: first, events };
  const finish = (reason: "ended" | "error") => {
    if (active?.utterance !== first) return;
    active = null;
    events.onFinish(reason);
  };
  const enqueue = (index: number, utterance: SpeechSynthesisUtterance): boolean => {
    utterance.lang = lang;
    if (voice) utterance.voice = voice;
    utterance.rate = rate;
    if (index === 0)
      utterance.onstart = () => {
        if (active?.utterance === first) events.onStart?.();
      };
    utterance.onend = () => {
      if (active?.utterance !== first) return;
      const next = parts[index + 1];
      if (next === undefined) finish("ended");
      else enqueue(index + 1, new SpeechSynthesisUtterance(next));
    };
    utterance.onerror = () => finish("error");
    try {
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      finish("error");
      return false;
    }
  };
  return enqueue(0, first) ? first : null;
}
