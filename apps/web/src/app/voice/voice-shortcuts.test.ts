import { describe, expect, it } from "vitest";
import { computerGoal, quickAnswer, spokenText } from "./voice-shortcuts";
const day = new Date(2026, 11, 31, 16);
const ask = (text: string) => quickAnswer(text, "Луна", day);
describe("local voice tools", () => {
  it.each([
    ["Луна, сколько будет двадцать один плюс девять?", "30"],
    ["вычисли пять минус восемь", "-3"],
    ["посчитай 2,5 умножить на 4", "10"],
    ["сколько получится двести сорок разделить на восемь", "30"],
    ["сколько будет пятнадцать процентов от двухсот", "30"],
    ["сколько будет 15 процентов от 200", "30"],
    ["вычисли семь разделить на ноль", "ноль"],
    ["сколько будет два плюс пять и открой чат", null],
    ["посчитай 2 + 2 * 2", null],
    ["сколько будет сто пятьдесят один минус сорок", "111"],
    ["какой день недели послезавтра", "2 января 2027"],
    ["какое число через тридцать один день", "31 января 2027"],
    ["какое число через 1,2 дня", null],
    ["Космора, посчитай 1 + 1", null]
  ])("handles %s", (text, answer) => {
    if (answer === null) expect(ask(text)).toBeNull();
    else expect(ask(text)).toContain(answer);
  });
  it("extracts only explicit PC requests, keeping file name case", () => {
    expect(computerGoal("Луна, на компьютере открой Test.docx", "Луна")).toBe("открой Test.docx");
    expect(computerGoal("Задача для ПК: Проверить папку", "Луна")).toBe("Проверить папку");
    expect(computerGoal("На компьютере нет звука", "Луна")).toBeNull();
    expect(computerGoal("Что значит на компьютере открой файл", "Луна")).toBeNull();
    expect(computerGoal("Надиктуй на ПК открой почту", "Луна")).toBeNull();
  });
  it("does not read fenced code or link targets aloud", () => {
    const voice = spokenText(
      "## **Итог**\n[Документация](https://example.org/path)\n```js\nconsole.log(1)\n```\n- Проверено"
    );
    expect(voice).toContain("Документация");
    expect(voice).not.toMatch(/example|console|#|\*/);
    expect(spokenText("Ответ\n```unfinished")).not.toContain("unfinished");
  });
});
