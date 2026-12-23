import { describe, it, expect } from "vitest";
import { checksFor } from "../src/skill-insights.js";
describe("objective checks for personally authored tools", () => {
  it.each([
    ["Ответь таблицей.", "| Отдел | Расходы |\n|---|---:|\n| A | 45 |", true],
    ["Ответь таблицей.", "Отдел | Расходы\n---|---:\nA | 45", true],
    ["Ответь таблицей.", "Отдел | Расходы\n---|---:", false],
    ["Ответь таблицей.", "|".repeat(20000), false],
    ["Без списков.", "- Пункт", false],
    ["Формат: нумерованный список", "1. Пункт", true],
    ["Не используй «срочно»", "Это срочно", false],
    ["Не более 5 символов", "🍎1234", true],
    ["Сохрани дословно «12 500»", "Цена 12500", false]
  ] as const)("checks %s on input %#", (instr, answer, ok) => {
    expect(checksFor(instr, answer).map((c) => c.ok)).toEqual([ok]);
  });
  it("does not score ambiguous or conflicting instructions", () => {
    expect(checksFor("Ответь списком.\nБез списков.", "- одно")).toEqual([]);
    expect(checksFor("Напиши красивый текст.", "Готово")).toEqual([]);
  });
});
