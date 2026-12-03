import { afterEach, expect, it, vi } from "vitest";
import { playBrowserSpeech, stopBrowserSpeech } from "./browser-playback";

class UtteranceFixture {
  lang = "";
  rate = 1;
  onstart?: () => void;
  onend?: () => void;
  onerror?: () => void;

  constructor(readonly text: string) {}
}

afterEach(() => {
  stopBrowserSpeech();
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
