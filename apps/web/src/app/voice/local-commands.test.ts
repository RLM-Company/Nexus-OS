import { describe, it, expect } from "vitest";
import { answerLocal, localCommand } from "./local-commands";
import { recognizeVoiceIntent } from "./voice-intents-core";

describe("manually activated voice shortcuts", () => {
  it.each([
    ["Космора, пожалуйста, поставь таймер на пять минут!", 300],
    ["таймер на минуту", 60],
    ["таймер на 1 час и 20 минут", 4800],
    ["Космора, заведи таймер на двадцать две минуты тридцать секунд", 1350],
    ["Таймер на полчаса", 1800],
    ["таймер на 24 часа", 86400],
    ["таймер на 1сек", 1],
    ["таймер на час и пять минут", 3900]
  ])("parses %s", (phrase, seconds) =>
    expect(localCommand(phrase)).toEqual({ kind: "start", seconds })
  );
  it.each([
    "0 секунд",
    "25 часов",
    "-1 минуту",
    "пять минут и открой настройки",
    "10 минут 10 минут",
    "1 час и",
    "пять",
    "две недели"
  ])("rejects %s", (input) => {
    const cmd = localCommand("таймер на " + input);
    expect(cmd).toEqual({ kind: "invalid" });
    expect(answerLocal(cmd!, 100, 500).deadline).toBe(500);
  });
  it("keeps ordinary questions in chat", () => {
    expect(localCommand("Сколько осталось?")).toBeNull();
    expect(localCommand("Который час в Нью-Йорке?")).toBeNull();
    expect(localCommand("Расскажи про таймер")).toBeNull();
  });
  it("reads client time without changing the timer", () => {
    const t = new Date(2026, 5, 20, 12, 34, 56).getTime();
    expect(answerLocal(localCommand("Космора, который час?")!, t, null).answer).toContain(
      "12:34:56"
    );
    expect(answerLocal(localCommand("Какое сегодня число?")!, t, t + 1000).answer).toContain(
      "2026"
    );
  });
  it("uses elapsed time, preserves an active timer and allows cancellation and restart", () => {
    const cmd = localCommand("таймер на 2 секунды")!;
    const { deadline } = answerLocal(cmd, 1000, null);
    expect(deadline).toBe(3000);
    expect(answerLocal(cmd, 1100, deadline).deadline).toBe(deadline);
    const left = localCommand("Сколько осталось на таймере?")!;
    expect(answerLocal(left, 2999, deadline).answer).toContain("1 сек");
    expect(answerLocal(left, 3001, deadline).answer).toBe("Время вышло.");
    expect(answerLocal(cmd, 3001, deadline).deadline).toBe(5001);
    expect(answerLocal(localCommand("Отмени таймер")!, 1500, deadline).deadline).toBeNull();
  });
  it("retains approvals and limits navigation", () => {
    expect(recognizeVoiceIntent("Космора, создай задачу: проверить отчёт")).toMatchObject({
      intent: { requires_confirmation: true }
    });
    expect(recognizeVoiceIntent("Космора, открой терминал")).toMatchObject({
      intent: { kind: "clarify" }
    });
    expect(recognizeVoiceIntent("Космора, открой Коскод")).toMatchObject({
      intent: { kind: "navigate", payload: { target: "koscode" } }
    });
  });
});

it("uses spoken Russian units and a single final period", () => {
  expect(answerLocal({ kind: "remaining" }, 0, 3721000).answer).toBe(
    "На таймере 1 час 2 минуты 1 секунда."
  );
  expect(answerLocal({ kind: "remaining" }, 0, 300000).answer).toBe("На таймере 5 минут.");
  expect(answerLocal({ kind: "date" }, 0, null).answer).not.toContain("..");
});
