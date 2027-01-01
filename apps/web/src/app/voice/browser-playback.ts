import { voiceVolume } from "./voice-output";
import { preferredBrowserVoice } from "./voice-settings";

type PlaybackEvents = {
  owner?: string | null;
  localOnly?: boolean;
  onStart?: () => void;
  onFinish: (reason: "ended" | "stopped" | "error") => void;
};

let active: {
  utterance: SpeechSynthesisUtterance;
  current: SpeechSynthesisUtterance;
  events: PlaybackEvents;
} | null = null;

export function stopBrowserSpeech(only?: SpeechSynthesisUtterance) {
  const previous = active;
  if (only && previous?.utterance !== only) return;
  active = null;
  window.speechSynthesis?.cancel();
  previous?.events.onFinish("stopped");
}

let recording: HTMLAudioElement | null = null;

export function playRecordedVoice(audio: HTMLAudioElement) {
  const previous = recording;
  recording = audio;
  if (previous !== audio) previous?.pause();
  stopBrowserSpeech();
}

export function releaseRecordedVoice(audio: HTMLAudioElement) {
  if (recording === audio) recording = null;
}

export function stopVoicePlayback() {
  const previous = recording;
  recording = null;
  previous?.pause();
  stopBrowserSpeech();
}

export function playBrowserSpeech(text: string, events: PlaybackEvents) {
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance || !text.trim()) return null;
  stopVoicePlayback();
  const volume = voiceVolume(events.owner) / 100;
  if (!volume) return null;
  const parts = text.trim().match(/[\s\S]{1,1400}(?:\s|$)|[\s\S]{1,1400}/gu) ?? [];
  const first = new SpeechSynthesisUtterance(parts[0]);
  const selected = preferredBrowserVoice(events.owner);
  const voice = events.localOnly
    ? selected?.localService && /^ru(-|$)/i.test(selected.lang)
      ? selected
      : window.speechSynthesis.getVoices?.().find((v) => v.localService && /^ru(-|$)/i.test(v.lang))
    : selected;
  if (events.localOnly && !voice) return null;
  const lang = voice?.lang ?? (/[а-яё]/iu.test(text) ? "ru-RU" : "en-US");
  let rate = 1;
  try {
    const saved = Number(localStorage.getItem("kosmora:voice-rate.v1") ?? 1);
    if (Number.isFinite(saved) && saved >= 0.75 && saved <= 1.5) rate = saved;
  } catch {
    // Voice playback is also available when browser storage is disabled.
  }
  const playback = { utterance: first, current: first, events };
  active = playback;
  const isCurrent = (utterance: SpeechSynthesisUtterance) =>
    active === playback && playback.current === utterance;
  const finish = (reason: "ended" | "error") => {
    active = null;
    events.onFinish(reason);
  };
  const enqueue = (index: number, utterance: SpeechSynthesisUtterance): boolean => {
    playback.current = utterance;
    utterance.lang = lang;
    if (voice) utterance.voice = voice;
    utterance.rate = rate;
    utterance.volume = volume;
    if (index === 0)
      utterance.onstart = () => {
        if (isCurrent(utterance)) events.onStart?.();
      };
    utterance.onend = () => {
      if (!isCurrent(utterance)) return;
      const next = parts[index + 1];
      if (next === undefined) finish("ended");
      else enqueue(index + 1, new SpeechSynthesisUtterance(next));
    };
    utterance.onerror = () => {
      if (isCurrent(utterance)) finish("error");
    };
    try {
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      if (isCurrent(utterance)) finish("error");
      return false;
    }
  };
  return enqueue(0, first) ? first : null;
}
