import { afterEach, expect, it, vi } from "vitest";
import {
  playBrowserSpeech,
  playRecordedVoice,
  releaseRecordedVoice,
  stopBrowserSpeech,
  stopVoicePlayback
} from "./browser-playback";

class UtteranceFixture {
  lang = "";
  rate = 1;
  onstart?: () => void;
  onend?: () => void;
  onerror?: () => void;

  constructor(readonly text: string) {}
}

afterEach(() => {
  stopVoicePlayback();
  vi.unstubAllGlobals();
});

it("queues long speech, shares the configured rate, and drops late callbacks after replacement", () => {
  const spoken: UtteranceFixture[] = [];
  vi.stubGlobal("window", {
    SpeechSynthesisUtterance: UtteranceFixture,
    speechSynthesis: {
      cancel() {},
      speak(utterance: UtteranceFixture) {
        spoken.push(utterance);
      }
    }
  });
  vi.stubGlobal("SpeechSynthesisUtterance", UtteranceFixture);
  vi.stubGlobal("localStorage", { getItem: () => "1.25" });
  const firstFinish = vi.fn();
  const secondFinish = vi.fn();
  const long = "Проверка очереди ".repeat(200).trim();
  const original = playBrowserSpeech(long, { onFinish: firstFinish });
  expect(spoken).toHaveLength(1);
  expect(spoken[0]?.rate).toBe(1.25);
  spoken[0]?.onend?.();
  expect(spoken).toHaveLength(2);
  expect(spoken[1]?.lang).toBe("ru-RU");
  expect(spoken[1]?.rate).toBe(1.25);
  spoken[0]?.onend?.();
  spoken[0]?.onerror?.();
  expect(spoken).toHaveLength(2);
  expect(firstFinish).not.toHaveBeenCalled();
  playBrowserSpeech("New reply", { onFinish: secondFinish });
  expect(firstFinish).toHaveBeenCalledExactlyOnceWith("stopped");
  stopBrowserSpeech(original ?? undefined);
  spoken[1]?.onend?.();
  expect(spoken).toHaveLength(3);
  spoken[2]?.onerror?.();
  expect(secondFinish).toHaveBeenCalledExactlyOnceWith("error");
});

it("lets recorded audio, browser speech, and microphone interruption share a single output", () => {
  const finish = vi.fn();
  vi.stubGlobal("window", {
    SpeechSynthesisUtterance: UtteranceFixture,
    speechSynthesis: { cancel() {}, speak() {} }
  });
  vi.stubGlobal("SpeechSynthesisUtterance", UtteranceFixture);
  const pauseFirst = vi.fn();
  const pauseSecond = vi.fn();
  const first = { pause: pauseFirst } as unknown as HTMLAudioElement;
  const second = { pause: pauseSecond } as unknown as HTMLAudioElement;
  playBrowserSpeech("Answer", { onFinish: finish });
  playRecordedVoice(first);
  expect(finish).toHaveBeenCalledExactlyOnceWith("stopped");
  playRecordedVoice(second);
  expect(pauseFirst).toHaveBeenCalledOnce();
  releaseRecordedVoice(first);
  playBrowserSpeech("New answer", { onFinish: finish });
  expect(pauseSecond).toHaveBeenCalledOnce();
  playRecordedVoice(first);
  stopVoicePlayback();
  expect(pauseFirst).toHaveBeenCalledTimes(2);
});

it("does not send native shortcut answers to a remote speech service", () => {
  const speak = vi.fn();
  const voices = [
    { voiceURI: "cloud", lang: "ru-RU", localService: false },
    { voiceURI: "other", lang: "en-US", localService: true }
  ];
  vi.stubGlobal("window", {
    SpeechSynthesisUtterance: UtteranceFixture,
    speechSynthesis: { speak, cancel() {}, getVoices: () => voices }
  });
  vi.stubGlobal("SpeechSynthesisUtterance", UtteranceFixture);
  const opts = { localOnly: true, onFinish: vi.fn() };
  expect(playBrowserSpeech("Сейчас полдень", opts)).toBeNull();
  expect(speak).not.toHaveBeenCalled();
  voices.push({ voiceURI: "local", lang: "ru-RU", localService: true });
  playBrowserSpeech("Сейчас полдень", opts);
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({ voice: voices[2] }));
});

it("honors owner volume across chunks and never submits muted text for synthesis", () => {
  const spoken: Array<UtteranceFixture & { volume: number }> = [];
  vi.stubGlobal("window", {
    SpeechSynthesisUtterance: UtteranceFixture,
    speechSynthesis: {
      cancel() {},
      speak(utterance: UtteranceFixture & { volume: number }) {
        spoken.push(utterance);
      }
    }
  });
  vi.stubGlobal("SpeechSynthesisUtterance", UtteranceFixture);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) =>
      key.startsWith("kosmora:voice-volume.") ? (key.endsWith(":muted") ? "0" : "35") : null
  });
  expect(playBrowserSpeech("private", { owner: "muted", onFinish: vi.fn() })).toBeNull();
  expect(spoken).toHaveLength(0);
  playBrowserSpeech("long answer ".repeat(200), { owner: "enabled", onFinish: vi.fn() });
  spoken[0]?.onend?.();
  expect(spoken.map((u) => u.volume)).toEqual([0.35, 0.35]);
});
