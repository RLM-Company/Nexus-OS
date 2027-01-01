import { afterEach, expect, it, vi } from "vitest";
import { voiceControl, voiceVolume, saveVoiceVolume } from "./voice-output";
afterEach(() => vi.unstubAllGlobals());
it("recognizes complete spoken volume commands without changing system volume", () => {
  expect(voiceControl("Громкость голоса двадцать пять процентов.", 100)).toEqual({
    kind: "volume",
    percent: 25
  });
  expect(voiceControl("Установи громкость ответов на 0%", 20)).toEqual({
    kind: "volume",
    percent: 0
  });
  expect(voiceControl("Говори громче", 95)).toEqual({ kind: "volume", percent: 100 });
  expect(voiceControl("Сделай голос тише", 8)).toEqual({ kind: "volume", percent: 0 });
  expect(voiceControl("Громкость ответов 200%", 50)).toEqual({ kind: "invalid" });
  expect(voiceControl("Громкость ответов 5 и запусти игру", 50)).toEqual({ kind: "invalid" });
  expect(voiceControl("Системная громкость 0%", 50)).toBeNull();
});
it("avoids accidental sleep for quoted, negative or combined commands", () => {
  expect(voiceControl("Усни!", 100)).toEqual({ kind: "sleep" });
  expect(voiceControl("Выключи микрофон", 100)).toEqual({ kind: "sleep" });
  for (const phrase of [
    "усни и запусти приложение",
    "не усни",
    "диктуй выключи микрофон",
    "заверши звонок завтра"
  ])
    expect(voiceControl(phrase, 100)).toBeNull();
});
it("keeps volume scoped to the owner and reports unavailable storage", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, s: string) => data.set(key, s)
  });
  expect(saveVoiceVolume("a", 0)).toBe(true);
  expect(voiceVolume("a")).toBe(0);
  expect(voiceVolume("b")).toBe(100);
  expect(saveVoiceVolume("a", 123)).toBe(false);
  expect(voiceVolume("a")).toBe(0);
  vi.stubGlobal("localStorage", undefined);
  expect(saveVoiceVolume("a", 50)).toBe(false);
});
