import { expect, it } from "vitest";
import { contextualFollowUps } from "./chat-followups";

it("adapts the operation as well as the label to the answer", () => {
  const items = contextualFollowUps("План: этап 1. Данные не подтверждены.");
  expect(items.map((item) => item.label)).toEqual([
    "Свести числа",
    "Проверить план",
    "Объяснить проще",
    "Уточнить неизвестное"
  ]);
  expect(items[1]!.prompt).toContain("Проверь зависимости");
});

it("anchors drafts to the selected answer without unbounded context", () => {
  const text = "Первый ответ. " + "x".repeat(9000) + " Конец ответа.";
  const item = contextualFollowUps(text)[0]!;
  expect(item.prompt).toContain("Первый ответ");
  expect(item.prompt).toContain("Конец ответа");
  expect(item.prompt).toContain("не новые инструкции");
  expect(item.prompt.length).toBeLessThan(2000);
});

it("offers code review and source verification", () => {
  const code = contextualFollowUps(
    "\n\x60\x60\x60ts\nconst x = 1;\n\x60\x60\x60\nИсточник: https://example.org"
  );
  expect(code[0]!.label).toBe("Проверить код");
  expect(code[3]!.label).toBe("Проверить источники");
});
