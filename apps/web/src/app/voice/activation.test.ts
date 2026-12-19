import { it, expect } from "vitest";
import { addressedText, validName, wakePhrase } from "./activation";
import { localCommand } from "./local-commands";
import { recognizeVoiceIntent } from "./voice-intents-core";

it.each(["Джарвис, привет", "Jarvis", "скажи Космора", "Косморация", "Космора-2", "поговорим"])(
  "ignores %s",
  (raw) => expect(addressedText(raw)).toBeNull()
);
it("preserves dictation and accepts an exact name", () => {
  expect(addressedText("Эй, КОСМОРА! Надиктуй Тест.")).toBe("Надиктуй Тест.");
  expect(addressedText("Kosmora?")).toBe("");
  expect(addressedText("Космора, открой чат", "Луна")).toBeNull();
  expect(addressedText("Моя   Луна, открой чат", "Моя Луна")).toBe("открой чат");
  expect(localCommand("Луна, время", "Луна")).toEqual({ kind: "clock" });
  expect(localCommand("Джарвис, время")).toBeNull();
  expect(recognizeVoiceIntent("Луна, поставь задачу проверить план", "Луна")).toMatchObject({
    intent: { requires_confirmation: true }
  });
});
it("limits a separate command to its activation window", () => {
  expect(wakePhrase("Луна", "Луна", 0, 100)).toBe("");
  expect(wakePhrase("время", "Луна", 8100, 8099)).toBe("время");
  expect(wakePhrase("время", "Луна", 8100, 8100)).toBeNull();
});
it.each(["", "  ", "а", "*.*", "А1", "а б в г", "я".repeat(33)])("rejects invalid name %s", (bad) =>
  expect(validName(bad)).toBeNull()
);
